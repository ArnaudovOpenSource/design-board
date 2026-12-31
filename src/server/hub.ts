/**
 * The push channel at /__loupe/ws (docs/COLLAB.md §3) on the `ws` package: hello/welcome handshake,
 * presence relay (join / leave with a 5 s grace / presence / identity / cursor), change events
 * (board / proposal / data), heartbeat (ping 20 s, drop after 45 s), per-socket limits (64 KiB,
 * 60 msg/s). Upgrades are authenticated by the caller (auth.check) before handleUpgrade runs; the hub
 * still checks Origin against Host.
 *
 * Peers are kept per connection id (the tab's clientId, "~2"… for a duplicated tab). A closed tab
 * stays listed for the grace period: when the same clientId says hello again inside it, the others get
 * a `presence` update instead of `leave` + `join`, so a reload never flickers an avatar. Presence state
 * is relayed as the partial patches peers send (validated, never trusted shapes); cursors are relayed
 * only to boards on the same page and dropped for slow sockets — never stored.
 */
import type { IncomingMessage } from "node:http"
import type { Duplex } from "node:stream"
import { WebSocket, WebSocketServer, type RawData } from "ws"
import type { EditingRef, Peer, PeerKind, Picked, PresenceState, ServerMsg } from "../shared/types"
import { COLLAB_PROTOCOL, EMPTY_PRESENCE } from "../shared/types"
import { cleanLine } from "../shared/text"
import { isTrusted, originAllowed } from "./http"

export interface HubTiming {
  /** ws ping frame interval (20 s) */
  pingEvery: number
  /** terminate a socket silent for this long — no pong, no message (45 s) */
  dropAfter: number
  /** keep a closed peer listed this long (5 s) */
  grace: number
  /** close a socket that has not said hello by then (10 s) */
  helloTimeout: number
}

export interface HubOptions {
  /** current board.json revision (welcome.rev) */
  getRev(): Promise<string>
  agent: { name: string; color: string }
  /** random per server process (welcome.instance, StateResponse.collab.instance) */
  instance: string
  /** shorter timings for tests */
  timing?: Partial<HubTiming>
}

export interface CollabHub {
  /** Take over an authenticated upgrade request for WS_URL. */
  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void
  /** Send to every open socket (except the connection id `except`). */
  broadcast(msg: ServerMsg, except?: string): void
  peers(): Peer[]
  /** Connected tabs with the local address their socket came in on (sharing: which network). */
  connections(): { peer: Peer; local: string }[]
  /** Merge a presence patch into every connected peer of `personId` (e.g. "agent:Claude" on ack) and broadcast it. */
  setPresenceFor(personId: string, patch: Partial<PresenceState>): void
  close(): Promise<void>
}

const DEFAULT_TIMING: HubTiming = { pingEvery: 20_000, dropAfter: 45_000, grace: 5_000, helloTimeout: 10_000 }
export const MAX_PAYLOAD = 64 * 1024
const MAX_PER_SECOND = 60
/** consecutive over-limit seconds before the socket is closed (4008) */
const MAX_STRIKES = 4
const MAX_SELECTION = 50
/** a socket this far behind loses cursor frames; this far behind it is cut */
const CURSOR_BACKLOG = 64 * 1024
const STUCK_BACKLOG = 8 * 1024 * 1024
const QUEUE_BEFORE_WELCOME = 50
/** open sockets per remote address (another device on a shared network) and in all */
const MAX_SOCKETS_PER_ADDRESS = 16
const MAX_SOCKETS = 200

// ── validation ───────────────────────────────────────────────────────────────

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v)
const fin = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v)
const shortStr = (v: unknown, max: number): v is string => typeof v === "string" && v.length <= max
const CLIENT_ID = /^[A-Za-z0-9_.:~-]{1,80}$/
const EDIT_KINDS = new Set<EditingRef["kind"]>(["proposal", "tokenSet", "note", "thread"])

export function cleanName(v: unknown): string | null {
  if (typeof v !== "string") return null
  const s = cleanLine(v).replace(/\s+/g, " ").trim().slice(0, 60)
  return s || null
}

export function cleanColor(v: unknown): string | null {
  if (typeof v !== "string") return null
  const s = v.trim()
  if (/^#[0-9a-fA-F]{3,8}$/.test(s)) return s
  if (/^(?:rgba?|hsla?|oklch|oklab|lab|lch)\([0-9a-z.,%\s/+-]{1,60}\)$/i.test(s)) return s
  return null
}

const strList = (v: unknown, maxItems: number, maxLen: number): string[] | null =>
  Array.isArray(v) ? v.filter((x): x is string => shortStr(x, maxLen)).slice(0, maxItems) : null

/** A presence patch with only valid fields (invalid ones are dropped, unknown ones ignored). */
const PICKED_KINDS = new Set(["element", "frame", "clip", "other"])

function pickedOf(p: unknown): Picked | null {
  if (!isObj(p) || !shortStr(p.node, 300) || !shortStr(p.label, 400) || !PICKED_KINDS.has(p.kind as string)) return null
  const out: Picked = { node: p.node, label: p.label, kind: p.kind as Picked["kind"] }
  if (shortStr(p.frame, 300)) out.frame = p.frame
  if (shortStr(p.proposal, 80)) out.proposal = p.proposal
  if (shortStr(p.el, 40)) out.el = p.el
  if (fin(p.at) && p.at > 0 && p.at < 10_000) out.at = p.at
  const r = p.rect
  if (isObj(r) && fin(r.x) && fin(r.y) && fin(r.w) && fin(r.h)) out.rect = { x: r.x, y: r.y, w: r.w, h: r.h }
  return out
}

export function sanitizePresence(raw: unknown): Partial<PresenceState> {
  if (!isObj(raw)) return {}
  const out: Partial<PresenceState> = {}
  if ("page" in raw && (raw.page === null || shortStr(raw.page, 200))) out.page = raw.page
  if (raw.view === "canvas" || raw.view === "compare") out.view = raw.view
  if ("camera" in raw) {
    const c = raw.camera
    if (c === null) out.camera = null
    else if (isObj(c) && fin(c.x) && fin(c.y) && fin(c.zoom) && c.zoom > 0) out.camera = { x: c.x, y: c.y, zoom: c.zoom }
  }
  if ("size" in raw) {
    const s = raw.size
    if (s === null) out.size = null
    else if (isObj(s) && fin(s.w) && fin(s.h) && s.w >= 0 && s.h >= 0 && s.w <= 100_000 && s.h <= 100_000) out.size = { w: s.w, h: s.h }
  }
  if ("filters" in raw) {
    const f = raw.filters
    if (f === null) out.filters = null
    else if (isObj(f) && shortStr(f.locale, 64)) {
      const themes = strList(f.themes, 32, 64)
      const viewports = strList(f.viewports, 32, 64)
      if (themes && viewports) out.filters = { themes, viewports, locale: f.locale }
    }
  }
  if ("selection" in raw) {
    const sel = strList(raw.selection, MAX_SELECTION, 300)
    if (sel) out.selection = sel
  }
  if (Array.isArray(raw.picked) && raw.picked.length <= 50) {
    const list = raw.picked.map(pickedOf)
    if (list.every((p) => p !== null)) out.picked = list as Picked[]
  }
  if ("entered" in raw && (raw.entered === null || shortStr(raw.entered, 300))) out.entered = raw.entered
  if ("activeSet" in raw && (raw.activeSet === null || shortStr(raw.activeSet, 120))) out.activeSet = raw.activeSet
  if ("compare" in raw) {
    const c = raw.compare
    if (c === null) out.compare = null
    else if (isObj(c) && Array.isArray(c.panes) && c.panes.length <= 3 && c.panes.every((p) => p === null || shortStr(p, 120))) out.compare = { panes: c.panes as (string | null)[] }
  }
  if ("editing" in raw) {
    const e = raw.editing
    if (e === null) out.editing = null
    else if (isObj(e) && EDIT_KINDS.has(e.kind as EditingRef["kind"]) && shortStr(e.id, 200)) out.editing = { kind: e.kind, id: e.id } as EditingRef
  }
  if ("following" in raw && (raw.following === null || shortStr(raw.following, 100))) out.following = raw.following
  if (typeof raw.presenting === "boolean") out.presenting = raw.presenting
  if (typeof raw.idle === "boolean") out.idle = raw.idle
  return out
}

// ── connections ──────────────────────────────────────────────────────────────

interface Conn {
  ws: WebSocket
  id: string
  /** the clientId the tab sent (without the server's "~n" suffix) */
  clientId: string
  personId: string
  name: string
  color: string
  kind: PeerKind
  state: PresenceState
  since: string
  active: string
}

interface SocketMeta {
  conn: Conn | null
  /** from this Mac, no proxy (http.ts isTrusted): may connect as the agent */
  trusted: boolean
  /** the peer's address (connection caps) */
  remote: string
  /** the per-page-load nonce of its hello (a reconnect of the same page takes over a stale socket) */
  nonce: string | null
  /** hello received, waiting for the board rev */
  joining: boolean
  queue: Obj[]
  lastSeen: number
  windowStart: number
  count: number
  over: boolean
  strikes: number
  helloTimer: NodeJS.Timeout | null
}

const peerOf = (c: Conn): Peer => ({ id: c.id, personId: c.personId, name: c.name, color: c.color, kind: c.kind, state: c.state, since: c.since, active: c.active })

function reject(socket: Duplex, status: number, text: string): void {
  if (socket.writable) socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Type: text/plain\r\nContent-Length: ${Buffer.byteLength(text)}\r\n\r\n${text}`)
  socket.destroy()
}

export function createHub(opts: HubOptions): CollabHub {
  const timing: HubTiming = { ...DEFAULT_TIMING, ...opts.timing }
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD, perMessageDeflate: false, clientTracking: false })
  const metas = new Map<WebSocket, SocketMeta>()
  const live = new Map<string, Conn>()
  const grace = new Map<string, { conn: Conn; timer: NodeJS.Timeout }>()
  let closing = false

  const now = () => Date.now()
  const iso = () => new Date().toISOString()

  const sendText = (ws: WebSocket, text: string) => {
    if (ws.readyState !== WebSocket.OPEN) return
    if (ws.bufferedAmount > STUCK_BACKLOG) {
      ws.terminate()
      return
    }
    ws.send(text)
  }
  const send = (ws: WebSocket, msg: ServerMsg) => sendText(ws, JSON.stringify(msg))

  const broadcast = (msg: ServerMsg, except?: string) => {
    const text = JSON.stringify(msg)
    for (const c of live.values()) if (c.id !== except) sendText(c.ws, text)
  }

  const allConns = (): Conn[] => [...live.values(), ...[...grace.values()].map((g) => g.conn)]

  /** a visitor cannot take the agent's name (it reads as the agent acting) */
  const guestName = (name: string) => (name.toLowerCase() === opts.agent.name.toLowerCase() ? `${name} (guest)` : name)

  const fail = (ws: WebSocket, code: number, message: string, errorCode = "protocol") => {
    send(ws, { t: "error", code: errorCode, message })
    ws.close(code, message.slice(0, 120))
  }

  /**
   * The same page reconnecting while its old socket is still live here — a laptop that slept or
   * changed networks reconnects before the server notices the old TCP connection is dead (it would
   * take dropAfter): the page proves it is the same by its hello nonce, or the old socket has been
   * silent for longer than a ping round. The old socket is cut without a `leave`, the id carries over.
   */
  const takeOver = (clientId: string, personId: string, nonce: string | null): Conn | null => {
    const t = now()
    for (const c of live.values()) {
      if (c.clientId !== clientId || c.personId !== personId) continue
      const m = metas.get(c.ws)
      const sameLoad = !!nonce && m?.nonce === nonce
      const stale = !m || t - m.lastSeen > timing.pingEvery + 5_000
      if (!sameLoad && !stale) continue
      live.delete(c.id)
      if (m) m.conn = null // its close must not start a grace period / leave
      c.ws.terminate()
      return c
    }
    return null
  }

  /** The same tab (clientId + person) reconnecting inside the grace period. */
  const takeGhost = (clientId: string, personId: string): Conn | null => {
    let found: string | null = null
    const exact = grace.get(clientId)
    if (exact && exact.conn.personId === personId && !live.has(clientId)) found = clientId
    else if (live.has(clientId)) {
      // a duplicated tab (same clientId, "~n" id) that reloaded
      for (const [id, g] of grace) {
        if (g.conn.clientId === clientId && g.conn.personId === personId) {
          found = id
          break
        }
      }
    }
    if (!found) return null
    const g = grace.get(found)!
    clearTimeout(g.timer)
    grace.delete(found)
    return g.conn
  }

  const freshId = (clientId: string): string => {
    if (!live.has(clientId) && !grace.has(clientId)) return clientId
    for (let n = 2; ; n++) {
      const id = `${clientId}~${n}`
      if (!live.has(id) && !grace.has(id)) return id
    }
  }

  async function hello(ws: WebSocket, meta: SocketMeta, msg: Obj): Promise<void> {
    if (msg.v !== COLLAB_PROTOCOL) return fail(ws, 4000, `unsupported protocol version ${String(msg.v)} (this server speaks ${COLLAB_PROTOCOL})`)
    if (typeof msg.clientId !== "string" || !CLIENT_ID.test(msg.clientId)) return fail(ws, 4000, "hello needs a clientId")
    const clientId = msg.clientId
    // only this Mac connects as the agent (its avatar and presence are how the owner sees what the
    // agent does); from a shared network a "kind: agent" hello is an ordinary board
    const kind: PeerKind = msg.kind === "agent" && meta.trusted ? "agent" : "board"
    let name = cleanName(msg.name) ?? (kind === "agent" ? opts.agent.name : "Guest")
    if (kind !== "agent" && !meta.trusted) name = guestName(name)
    meta.nonce = shortStr(msg.nonce, 64) && msg.nonce ? msg.nonce : null
    // "agent:<name>" belongs to agent connections (setPresenceFor on ack targets it)
    const personId = kind === "agent" ? `agent:${name}` : shortStr(msg.personId, 100) && msg.personId && !msg.personId.startsWith("agent:") ? msg.personId : `anon:${clientId}`
    const color = cleanColor(msg.color) ?? (kind === "agent" ? opts.agent.color : "#8a8a8a")
    const state: PresenceState = { ...EMPTY_PRESENCE, selection: [], ...sanitizePresence(msg.state) }
    meta.joining = true
    let rev = "0"
    try {
      rev = await opts.getRev()
    } catch {
      // the board file is unreadable right now: the client polls and finds out
    }
    if (ws.readyState !== WebSocket.OPEN || closing) return
    if (meta.helloTimer) clearTimeout(meta.helloTimer)
    meta.helloTimer = null

    const ghost = takeOver(clientId, personId, meta.nonce) ?? takeGhost(clientId, personId)
    const stamp = iso()
    let conn: Conn
    if (ghost) {
      const renamed = ghost.name !== name || ghost.color !== color
      conn = { ...ghost, ws, name, color, kind, state, active: stamp }
      live.set(conn.id, conn)
      meta.conn = conn
      meta.joining = false
      send(ws, { t: "welcome", v: COLLAB_PROTOCOL, you: conn.id, peers: allConns().filter((c) => c.id !== conn.id).map(peerOf), rev, instance: opts.instance, agent: opts.agent })
      broadcast({ t: "presence", id: conn.id, state }, conn.id)
      if (renamed) broadcast({ t: "identity", id: conn.id, name, color }, conn.id)
    } else {
      conn = { ws, id: freshId(clientId), clientId, personId, name, color, kind, state, since: stamp, active: stamp }
      live.set(conn.id, conn)
      meta.conn = conn
      meta.joining = false
      send(ws, { t: "welcome", v: COLLAB_PROTOCOL, you: conn.id, peers: allConns().filter((c) => c.id !== conn.id).map(peerOf), rev, instance: opts.instance, agent: opts.agent })
      broadcast({ t: "join", peer: peerOf(conn) }, conn.id)
    }
    const queued = meta.queue.splice(0)
    for (const m of queued) dispatch(conn, m)
  }

  function dispatch(conn: Conn, msg: Obj): void {
    switch (msg.t) {
      case "presence": {
        const patch = sanitizePresence(msg.state)
        const keys = Object.keys(patch)
        if (!keys.length) return
        conn.state = { ...conn.state, ...patch }
        // going idle is not activity
        if (!(keys.length === 1 && patch.idle === true)) conn.active = iso()
        broadcast({ t: "presence", id: conn.id, state: patch }, conn.id)
        return
      }
      case "cursor": {
        const page = msg.page === null || shortStr(msg.page, 200) ? (msg.page as string | null) : null
        const ok = fin(msg.x) && fin(msg.y) && Math.abs(msg.x) < 1e8 && Math.abs(msg.y) < 1e8
        const x = ok ? Math.round((msg.x as number) * 10) / 10 : null
        const y = ok ? Math.round((msg.y as number) * 10) / 10 : null
        const text = JSON.stringify({ t: "cursor", id: conn.id, page, x, y } satisfies ServerMsg)
        for (const c of live.values()) {
          if (c.id === conn.id || c.kind === "agent") continue
          // only boards on that page draw it
          if (page !== null && typeof c.state.page === "string" && c.state.page !== page) continue
          if (c.ws.bufferedAmount > CURSOR_BACKLOG) continue
          sendText(c.ws, text)
        }
        return
      }
      case "identity": {
        const raw = cleanName(msg.name)
        const name = raw && conn.kind !== "agent" && !metas.get(conn.ws)?.trusted ? guestName(raw) : raw
        const color = cleanColor(msg.color)
        if (!name && !color) return
        const next = { name: name ?? conn.name, color: color ?? conn.color }
        if (next.name === conn.name && next.color === conn.color) return
        conn.name = next.name
        conn.color = next.color
        conn.active = iso()
        broadcast({ t: "identity", id: conn.id, name: conn.name, color: conn.color }, conn.id)
        return
      }
      case "ping":
        send(conn.ws, { t: "pong", at: fin(msg.at) ? msg.at : now() })
        return
      case "hello":
        // one hello per connection: a second one is a client bug, ignored
        return
      default:
      // unknown message types are ignored (newer clients)
    }
  }

  function onMessage(ws: WebSocket, meta: SocketMeta, data: RawData, isBinary: boolean): void {
    const t = now()
    meta.lastSeen = t
    if (t - meta.windowStart >= 1000) {
      meta.strikes = meta.over && t - meta.windowStart < 2000 ? meta.strikes + 1 : 0
      meta.windowStart = t
      meta.count = 0
      meta.over = false
    }
    if (++meta.count > MAX_PER_SECOND) {
      if (!meta.over) {
        meta.over = true
        if (meta.strikes + 1 >= MAX_STRIKES) fail(ws, 4008, "too many messages", "rate")
      }
      return
    }
    if (isBinary) return fail(ws, 4000, "text frames only")
    let msg: unknown
    try {
      msg = JSON.parse(data.toString())
    } catch {
      msg = null
    }
    if (!isObj(msg) || typeof msg.t !== "string") {
      if (!meta.conn && !meta.joining) fail(ws, 4000, "hello expected")
      return
    }
    if (meta.conn) return dispatch(meta.conn, msg)
    if (meta.joining) {
      if (meta.queue.length < QUEUE_BEFORE_WELCOME) meta.queue.push(msg)
      return
    }
    if (msg.t !== "hello") return fail(ws, 4000, "hello expected")
    void hello(ws, meta, msg).catch(() => ws.terminate())
  }

  function onClose(ws: WebSocket, meta: SocketMeta): void {
    if (meta.helloTimer) clearTimeout(meta.helloTimer)
    metas.delete(ws)
    const conn = meta.conn
    if (!conn || live.get(conn.id) !== conn) return
    live.delete(conn.id)
    if (closing) return
    const timer = setTimeout(() => {
      if (grace.get(conn.id)?.conn !== conn) return
      grace.delete(conn.id)
      broadcast({ t: "leave", id: conn.id })
    }, timing.grace)
    timer.unref?.()
    grace.set(conn.id, { conn, timer })
  }

  const heartbeat = setInterval(() => {
    const t = now()
    for (const [ws, meta] of metas) {
      if (t - meta.lastSeen > timing.dropAfter) ws.terminate()
      else if (ws.readyState === WebSocket.OPEN) ws.ping()
    }
  }, timing.pingEvery)
  heartbeat.unref?.()

  const localOf = new WeakMap<WebSocket, string>()

  return {
    handleUpgrade(req, socket, head) {
      if (closing) return reject(socket, 503, "Service Unavailable")
      if (!originAllowed(req)) return reject(socket, 403, "Forbidden")
      const local = (req.socket.localAddress ?? "").replace(/^::ffff:/, "")
      const remote = (req.socket.remoteAddress ?? "").replace(/^::ffff:/, "")
      const trusted = isTrusted(req)
      // one device on a shared network cannot open hundreds of sockets (each one a joined avatar)
      if (metas.size >= MAX_SOCKETS) return reject(socket, 429, "Too Many Connections")
      if (!trusted) {
        let mine = 0
        for (const m of metas.values()) if (m.remote === remote && !m.trusted) mine++
        if (mine >= MAX_SOCKETS_PER_ADDRESS) return reject(socket, 429, "Too Many Connections")
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        localOf.set(ws, local)
        const t = now()
        const meta: SocketMeta = { conn: null, trusted, remote, nonce: null, joining: false, queue: [], lastSeen: t, windowStart: t, count: 0, over: false, strikes: 0, helloTimer: null }
        metas.set(ws, meta)
        meta.helloTimer = setTimeout(() => {
          if (!meta.conn) fail(ws, 4000, "hello expected")
        }, timing.helloTimeout)
        meta.helloTimer.unref?.()
        ws.on("message", (data, isBinary) => onMessage(ws, meta, data, isBinary))
        ws.on("pong", () => {
          meta.lastSeen = now()
        })
        ws.on("close", () => onClose(ws, meta))
        ws.on("error", () => {
          // closed below by the library; nothing to report
        })
      })
    },

    broadcast,

    peers: () => allConns().map(peerOf),

    connections: () => allConns().map((c) => ({ peer: peerOf(c), local: localOf.get(c.ws) ?? "" })),

    setPresenceFor(personId, patch) {
      const clean = sanitizePresence(patch)
      if (!Object.keys(clean).length) return
      for (const c of allConns()) {
        if (c.personId !== personId) continue
        c.state = { ...c.state, ...clean }
        c.active = iso()
        broadcast({ t: "presence", id: c.id, state: clean }, c.id)
      }
    },

    async close() {
      if (closing) return
      closing = true
      clearInterval(heartbeat)
      for (const g of grace.values()) clearTimeout(g.timer)
      grace.clear()
      const sockets = [...metas.keys()]
      for (const ws of sockets) ws.close(1001, "server shutting down")
      if (sockets.length) {
        await new Promise<void>((done) => {
          const t = setTimeout(done, 1000)
          t.unref?.()
          let open = sockets.length
          for (const ws of sockets) {
            if (ws.readyState === WebSocket.CLOSED) {
              if (--open === 0) {
                clearTimeout(t)
                done()
              }
              continue
            }
            ws.once("close", () => {
              if (--open === 0) {
                clearTimeout(t)
                done()
              }
            })
          }
        })
      }
      for (const ws of sockets) if (ws.readyState !== WebSocket.CLOSED) ws.terminate()
      live.clear()
      metas.clear()
      await new Promise<void>((done) => wss.close(() => done()))
    },
  }
}
