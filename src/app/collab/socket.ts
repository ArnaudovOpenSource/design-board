/**
 * The board's end of the push channel (docs/COLLAB.md §3): one WebSocket per tab at WS_URL, JSON text
 * frames, one object per frame. Sends `hello` on every (re)connect, pings every 25 s, and reconnects
 * with backoff (0.5 s × 2ⁿ up to 10 s, ±20 % jitter) — at once when the tab comes back online or
 * visible, or when the server answers HTTP again (a 2 s probe of /api/session while a retry is far
 * off: a restarted `design-board serve` is back in ~2 s, not 10). A `4000` close (protocol mismatch: this
 * tab runs an older board than the server) stops retrying; the person has to reload.
 * A socket the server stopped answering (no message, not even the pong of a ping, for SILENCE_MS — or
 * within 5 s of a ping sent when the tab wakes up or the network returns) is dropped and replaced: a
 * half-open connection after sleep would otherwise look connected while nothing arrives.
 * Leaf module: no store or React imports (session.ts wires it to the store).
 */
import { API_URL, type ClientMsg, type ServerMsg } from "../../shared/types"

const PING_MS = 25_000
/** nothing from the server (not even the pong of our ping) for this long: the socket is dead even if
 *  the browser still calls it open (a half-open TCP connection after sleep or a network change) */
const SILENCE_MS = 2 * PING_MS + 5_000
/** after sleep / coming back online: a ping must be answered this fast */
const PROBE_PONG_MS = 5_000
const RETRY_BASE_MS = 500
const RETRY_MAX_MS = 10_000
/** while a retry is far off, check every 2 s whether the server answers again */
const PROBE_MS = 2000

export type SocketStatus = "connecting" | "open" | "closed"

export interface SocketHandlers {
  /** the hello sent on every (re)connect (full presence state) */
  hello(): ClientMsg
  message(msg: ServerMsg): void
  /** "open" once the server answered the hello (welcome); "closed" with the close code */
  status(status: SocketStatus, info?: { code?: number; fatal?: boolean }): void
}

export interface CollabSocket {
  /** false when not connected (the message is dropped: presence is re-sent in full on reconnect) */
  send(msg: ClientMsg): boolean
  /** connected and welcomed */
  isOpen(): boolean
  close(): void
}

export function wsUrl(path: string): string {
  const proto = location.protocol === "https:" ? "wss:" : "ws:"
  return `${proto}//${location.host}${path}`
}

export function openSocket(path: string, h: SocketHandlers): CollabSocket {
  let ws: WebSocket | null = null
  let welcomed = false
  let attempt = 0
  let stopped = false
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  let probeTimer: ReturnType<typeof setTimeout> | undefined
  let pingTimer: ReturnType<typeof setInterval> | undefined
  let pongTimer: ReturnType<typeof setTimeout> | undefined
  /** when the server last said anything on the current socket */
  let lastHeard = 0

  const stopPing = () => {
    clearInterval(pingTimer)
    pingTimer = undefined
    clearTimeout(pongTimer)
    pongTimer = undefined
  }

  /** Give up on the current socket at once (it went silent) and connect a new one. */
  const drop = () => {
    const sock = ws
    if (!sock) return
    ws = null
    welcomed = false
    stopPing()
    try {
      sock.close(1000, "silent")
    } catch {
      // already closing
    }
    h.status("closed", {})
    attempt = 0
    connect()
  }

  /** Ping now and expect an answer soon (the tab woke up, or the network came back). */
  const checkAlive = () => {
    const sock = ws
    if (!sock || !welcomed || sock.readyState !== WebSocket.OPEN) return
    if (Date.now() - lastHeard < PING_MS) return
    try {
      sock.send(JSON.stringify({ t: "ping", at: Date.now() } satisfies ClientMsg))
    } catch {
      drop()
      return
    }
    const asked = Date.now()
    clearTimeout(pongTimer)
    pongTimer = setTimeout(() => {
      if (ws === sock && lastHeard < asked) drop()
    }, PROBE_PONG_MS)
  }

  const schedule = () => {
    if (stopped || retryTimer !== undefined) return
    const base = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** attempt)
    attempt = Math.min(attempt + 1, 10)
    const delay = base * (0.8 + Math.random() * 0.4)
    retryTimer = setTimeout(() => {
      retryTimer = undefined
      connect()
    }, delay)
    // a long wait (the server restarts): reconnect as soon as it answers HTTP again
    if (delay > PROBE_MS * 1.25) {
      clearTimeout(probeTimer)
      probeTimer = setTimeout(probe, PROBE_MS)
    }
  }

  const probe = async () => {
    probeTimer = undefined
    if (stopped || ws || retryTimer === undefined) return
    let back = false
    try {
      // 401 = up, but this tab's session ended: leave that to the HTTP layer (it goes to the sign-in page)
      back = (await fetch(`${API_URL}session`, { cache: "no-store" })).status !== 401
    } catch {
      // still down
    }
    if (stopped || ws || retryTimer === undefined) return
    if (back) retryNow()
    else probeTimer = setTimeout(probe, PROBE_MS)
  }

  const connect = () => {
    if (stopped || ws) return
    welcomed = false
    h.status("connecting")
    let sock: WebSocket
    try {
      sock = new WebSocket(wsUrl(path))
    } catch {
      h.status("closed", {})
      schedule()
      return
    }
    ws = sock
    sock.onopen = () => {
      if (ws !== sock) return
      try {
        sock.send(JSON.stringify(h.hello()))
      } catch {
        sock.close()
        return
      }
      stopPing()
      lastHeard = Date.now()
      pingTimer = setInterval(() => {
        if (ws !== sock) return
        if (welcomed && Date.now() - lastHeard > SILENCE_MS) {
          drop()
          return
        }
        if (sock.readyState === WebSocket.OPEN) sock.send(JSON.stringify({ t: "ping", at: Date.now() } satisfies ClientMsg))
      }, PING_MS)
    }
    sock.onmessage = (ev) => {
      if (ws !== sock || typeof ev.data !== "string") return
      lastHeard = Date.now()
      let msg: ServerMsg
      try {
        msg = JSON.parse(ev.data) as ServerMsg
      } catch {
        return
      }
      if (!msg || typeof msg !== "object" || typeof (msg as { t?: unknown }).t !== "string") return
      if (msg.t === "welcome") {
        welcomed = true
        attempt = 0
        h.status("open")
      }
      try {
        h.message(msg)
      } catch (err) {
        console.error("[design-board] collab message failed", msg.t, err)
      }
    }
    sock.onclose = (ev) => {
      if (ws !== sock) return
      ws = null
      welcomed = false
      stopPing()
      const fatal = ev.code === 4000
      if (fatal) {
        stopped = true
        console.warn("[design-board] the board server speaks another collab protocol — reload the page")
      }
      h.status("closed", { code: ev.code, fatal })
      schedule()
    }
    // an error is always followed by close
    sock.onerror = () => {}
  }

  const retryNow = () => {
    if (stopped || ws) return
    clearTimeout(retryTimer)
    clearTimeout(probeTimer)
    retryTimer = undefined
    probeTimer = undefined
    attempt = 0
    connect()
  }
  const onVisible = () => {
    if (document.visibilityState !== "visible") return
    if (ws) checkAlive()
    else retryNow()
  }
  const onOnline = () => {
    if (ws) checkAlive()
    else retryNow()
  }
  window.addEventListener("online", onOnline)
  document.addEventListener("visibilitychange", onVisible)

  connect()

  return {
    send(msg) {
      if (!ws || !welcomed || ws.readyState !== WebSocket.OPEN) return false
      try {
        ws.send(JSON.stringify(msg))
        return true
      } catch {
        return false
      }
    },
    isOpen: () => !!ws && welcomed && ws.readyState === WebSocket.OPEN,
    close() {
      stopped = true
      clearTimeout(retryTimer)
      clearTimeout(probeTimer)
      retryTimer = undefined
      probeTimer = undefined
      stopPing()
      window.removeEventListener("online", onOnline)
      document.removeEventListener("visibilitychange", onVisible)
      const sock = ws
      ws = null
      welcomed = false
      if (sock && (sock.readyState === WebSocket.OPEN || sock.readyState === WebSocket.CONNECTING)) sock.close(1000, "bye")
    },
  }
}
