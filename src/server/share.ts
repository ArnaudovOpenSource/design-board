/**
 * Runtime sharing for `design-board serve`. The server always listens on loopback; turning a share on also
 * listens on that network's IPv4 address(es) on the same port — "wifi": the Mac's private LAN
 * addresses, "tailscale": its 100.64.0.0/10 address — with the same request and upgrade handlers.
 * Turning it off closes those listeners and every connection (HTTP and WebSocket) that came in on them.
 *
 * The Host allowlist (DNS rebinding) follows the active shares: loopback names always, the shared
 * IPs, the MagicDNS name (Tailscale) and the Bonjour name (Wi-Fi) while they are on.
 *
 * Only this Mac may change sharing: a request whose peer is this machine and that no proxy forwarded
 * (a tunnel terminates on loopback and adds X-Forwarded-*), plus the usual write guard (same-origin
 * Origin, JSON content type).
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http"
import type { Socket } from "node:net"
import type { Duplex } from "node:stream"
import type { NetworkVia, ShareChannel, ShareConnection, ShareKind, ShareRequest, ShareStatus, ShareUrl } from "../shared/types"
import { SHARE_KINDS } from "../shared/types"
import type { CollabHub } from "./hub"
import { HttpError, guardWrite, isTrusted, networkOf, readJsonBody, sendJson } from "./http"
import { bonjourName, currentLanNetwork, isTailscaleIp, sameLanNetwork, tailscaleInfo, wifiAddresses, type LanNetwork, type TailscaleInfo } from "./lan"

export interface ShareOptions {
  port: number
  /** the loopback URL the server is reachable at */
  local: string
  /** bound to every interface already (--host 0.0.0.0): nothing to open or close */
  everywhere: boolean
  /** a password protects the board */
  auth: boolean
  onRequest: (req: IncomingMessage, res: ServerResponse) => void
  onUpgrade: (req: IncomingMessage, socket: Duplex, head: Buffer) => void
  hub: () => CollabHub | null
  /** re-check the addresses of active shares (Wi-Fi changed, Tailscale restarted); default 15 s */
  resyncEvery?: number
}

export interface ShareManager {
  /** The current status (re-discovers addresses and re-syncs the listeners of active shares). */
  status(req?: IncomingMessage): Promise<ShareStatus>
  /** Turn networks on / off. Resolves with the new status; a listen failure shows as `error`. */
  set(req: ShareRequest): Promise<ShareStatus>
  /** The Host check for `setHostPolicy`: names and IPs of the active shares. */
  hostAllowed(host: string): boolean
  /** Answers GET / POST SHARE_API. */
  handle(req: IncomingMessage, res: ServerResponse): Promise<void>
  close(): Promise<void>
}

interface Listener {
  kind: ShareKind
  ip: string
  server: Server
  sockets: Set<Socket>
}

interface Target {
  ip: string
  iface: string
}

const listenOn = (server: Server, port: number, ip: string) =>
  new Promise<void>((resolveListen, reject) => {
    const onError = (err: Error) => {
      server.off("listening", onListening)
      reject(err)
    }
    const onListening = () => {
      server.off("error", onError)
      resolveListen()
    }
    server.once("error", onError)
    server.once("listening", onListening)
    server.listen(port, ip)
  })

function listenError(err: unknown, ip: string, port: number): string {
  const code = (err as NodeJS.ErrnoException)?.code
  if (code === "EADDRINUSE") return `${ip}:${port} is in use by another program`
  if (code === "EADDRNOTAVAIL") return `${ip} is no longer an address of this Mac`
  if (code === "EACCES") return `not allowed to listen on ${ip}:${port}`
  return `could not listen on ${ip}:${port}`
}

export function createShareManager(opts: ShareOptions): ShareManager {
  const enabled: Record<ShareKind, boolean> = { wifi: opts.everywhere, tailscale: opts.everywhere }
  const errors: Record<ShareKind, string | undefined> = { wifi: undefined, tailscale: undefined }
  const listeners = new Map<string, Listener>()
  /** names allowed in Host besides the IPs (MagicDNS, Bonjour), per share */
  const names: Record<ShareKind, string[]> = { wifi: [], tailscale: [] }
  let queue: Promise<unknown> = Promise.resolve()
  let closed = false
  /** the Wi-Fi / LAN network the Wi-Fi share was turned on for: the share never follows the laptop
   *  onto another network (a café, a hotel) — it stops instead (stopped.wifi says why) */
  let wifiNet: LanNetwork | null = null
  const stopped: Record<ShareKind, string | undefined> = { wifi: undefined, tailscale: undefined }
  let netCache: { at: number; net: Promise<LanNetwork | null> } | null = null
  const lanNetwork = (addrs: ReturnType<typeof wifiAddresses>) => {
    const key = addrs.map((a) => a.ip).join(",")
    if (!netCache || Date.now() - netCache.at > 3_000 || (netCache as { key?: string }).key !== key) {
      netCache = Object.assign({ at: Date.now(), net: currentLanNetwork(addrs).catch(() => null) }, { key })
    }
    return netCache.net
  }

  /** one sync at a time: toggles and re-syncs never interleave */
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = queue.then(fn, fn)
    queue = run.catch(() => {})
    return run
  }

  async function discover(): Promise<{ wifi: Target[]; tailscale: Target[]; ts: TailscaleInfo; net: LanNetwork | null }> {
    const wifi = wifiAddresses()
    const [ts, net] = await Promise.all([tailscaleInfo(), lanNetwork(wifi)])
    return { wifi, tailscale: ts.running && ts.ip ? [{ ip: ts.ip, iface: "tailscale" }] : [], ts, net }
  }

  async function open(kind: ShareKind, ip: string): Promise<void> {
    const sockets = new Set<Socket>()
    const server = createServer(opts.onRequest)
    server.keepAliveTimeout = 5_000
    server.on("upgrade", opts.onUpgrade)
    server.on("connection", (s) => {
      sockets.add(s)
      s.on("close", () => sockets.delete(s))
    })
    server.on("clientError", (_e, s) => s.destroy())
    await listenOn(server, opts.port, ip)
    listeners.set(ip, { kind, ip, server, sockets })
  }

  async function shut(l: Listener): Promise<void> {
    listeners.delete(l.ip)
    await new Promise<void>((done) => {
      l.server.close(() => done())
      // HTTP keep-alive and upgraded WebSocket sockets alike: the network is no longer shared
      for (const s of l.sockets) s.destroy()
      l.server.closeAllConnections()
    })
  }

  /** Make the listeners match `enabled` and the current addresses. */
  async function sync(): Promise<Awaited<ReturnType<typeof discover>>> {
    const found = await discover()
    names.wifi = []
    names.tailscale = []
    const bonjour = bonjourName()
    if (bonjour) names.wifi.push(bonjour.toLowerCase())
    if (found.ts.dnsName) names.tailscale.push(found.ts.dnsName, found.ts.dnsName.split(".")[0])
    if (opts.everywhere || closed) return found
    if (enabled.wifi && found.net) {
      if (!wifiNet || (sameLanNetwork(wifiNet, found.net) && !wifiNet.router && found.net.router)) wifiNet = found.net
      else if (!sameLanNetwork(wifiNet, found.net)) {
        enabled.wifi = false
        wifiNet = null
        stopped.wifi = `Sharing stopped — this Mac joined another network (${found.net.label}). Turn it on again to share there.`
        console.log(`[serve] Wi-Fi sharing stopped: this Mac is on another network now (${found.net.label})`)
      }
    }
    for (const kind of SHARE_KINDS) {
      const want = enabled[kind] ? new Set(found[kind].map((t) => t.ip)) : new Set<string>()
      for (const l of [...listeners.values()]) if (l.kind === kind && !want.has(l.ip)) await shut(l)
      const failures: string[] = []
      for (const ip of want) {
        if (listeners.has(ip)) continue
        try {
          await open(kind, ip)
        } catch (err) {
          failures.push(listenError(err, ip, opts.port))
        }
      }
      errors[kind] = failures.length ? failures.join("; ") : undefined
      // nothing could be opened: report it off rather than pretending it is shared
      if (enabled[kind] && want.size && failures.length === want.size) enabled[kind] = false
    }
    return found
  }

  /** `owner`: the asking browser is on this Mac. Others only learn the addresses of shared networks
   *  (a visitor on café Wi-Fi does not need the Mac's tailnet name or address). */
  function channel(kind: ShareKind, found: Awaited<ReturnType<typeof discover>>, owner: boolean): ShareChannel {
    const port = opts.port
    const urls: ShareUrl[] = []
    let note: string | undefined
    if (kind === "wifi") {
      for (const t of found.wifi) urls.push({ url: `http://${t.ip}:${port}/`, label: t.iface })
      const bonjour = bonjourName()
      if (bonjour && found.wifi.length) urls.push({ url: `http://${bonjour}:${port}/`, label: "Bonjour" })
      if (!found.wifi.length) note = "This Mac has no Wi-Fi or LAN address right now"
    } else {
      // the short name resolves on tailnet devices (MagicDNS search domain); the full one is copied
      if (found.ts.dnsName) urls.push({ url: `http://${found.ts.dnsName}:${port}/`, label: "MagicDNS", display: `${found.ts.dnsName.split(".")[0]}:${port}` })
      if (found.ts.ip && found.ts.running) urls.push({ url: `http://${found.ts.ip}:${port}/`, label: "IP" })
      note = found.ts.note
    }
    const available = kind === "wifi" ? found.wifi.length > 0 : found.ts.running && !!found.ts.ip
    const on = opts.everywhere ? available : enabled[kind] && [...listeners.values()].some((l) => l.kind === kind)
    const ch: ShareChannel = { kind, enabled: on, available, urls: owner || on ? urls : [], note: available ? undefined : note, error: errors[kind] }
    if (kind === "wifi" && found.net) ch.network = (on && wifiNet ? wifiNet : found.net).label
    if (stopped[kind] && !on) ch.stopped = stopped[kind]
    return ch
  }

  function viaOf(local: string): NetworkVia {
    const ip = local.replace(/^::ffff:/, "")
    if (!ip || ip === "::1" || ip.startsWith("127.")) return "local"
    const l = listeners.get(ip)
    if (l) return l.kind
    if (isTailscaleIp(ip)) return "tailscale"
    if (/^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(ip)) return "wifi"
    return "other"
  }

  function connections(): ShareConnection[] {
    const hub = opts.hub()
    if (!hub) return []
    return hub.connections().map(({ peer, local }) => ({
      id: peer.id,
      personId: peer.personId,
      name: peer.name,
      color: peer.color,
      kind: peer.kind,
      via: viaOf(local),
      idle: !!peer.state?.idle,
    }))
  }

  const canManage = (req?: IncomingMessage) => !!req && isTrusted(req)

  /** `req` absent = the server itself (the console, `serve --share`): the full picture. */
  async function status(req?: IncomingMessage): Promise<ShareStatus> {
    const found = await serial(sync)
    const owner = !req || canManage(req)
    return {
      local: opts.local,
      canManage: owner && !!req && !opts.everywhere,
      viewer: req ? networkOf(req) : "local",
      everywhere: opts.everywhere,
      auth: opts.auth,
      wifi: channel("wifi", found, owner),
      tailscale: channel("tailscale", found, owner),
      connections: connections(),
    }
  }

  async function set(r: ShareRequest): Promise<ShareStatus> {
    for (const kind of SHARE_KINDS) {
      const v = r[kind]
      if (typeof v === "boolean") {
        enabled[kind] = v
        errors[kind] = undefined
        stopped[kind] = undefined
        // turned on: the network it is on now is the one shared (recorded by the sync below)
        if (kind === "wifi") wifiNet = null
      }
    }
    return status()
  }

  // addresses move (a new Wi-Fi network, Tailscale restarted): keep active shares on the right IPs
  const timer = setInterval(() => {
    if (!closed && !opts.everywhere && (enabled.wifi || enabled.tailscale)) void serial(sync).catch(() => {})
  }, opts.resyncEvery ?? 15_000)
  timer.unref?.()
  // fill the name lists (and the Tailscale cache) right away
  void serial(sync).catch(() => {})

  return {
    status,
    set,

    hostAllowed(host) {
      const h = host.toLowerCase()
      if (listeners.has(h)) return true
      for (const kind of SHARE_KINDS) if ((enabled[kind] || opts.everywhere) && names[kind].includes(h)) return true
      return false
    },

    async handle(req, res) {
      const method = (req.method ?? "GET").toUpperCase()
      try {
        if (method === "GET" || method === "HEAD") {
          sendJson(res, 200, await status(req))
          return
        }
        if (method !== "POST") throw new HttpError(405, "use GET or POST")
        guardWrite(req, "json")
        if (!canManage(req)) throw new HttpError(403, "only this Mac can turn sharing on or off")
        if (opts.everywhere) throw new HttpError(409, "the board listens on every interface (--host): sharing is always on")
        const body = await readJsonBody<unknown>(req, 4096)
        if (!body || typeof body !== "object" || Array.isArray(body)) throw new HttpError(400, "send { wifi?: boolean, tailscale?: boolean }")
        const b = body as Record<string, unknown>
        const r: ShareRequest = {}
        for (const kind of SHARE_KINDS) {
          if (b[kind] === undefined) continue
          if (typeof b[kind] !== "boolean") throw new HttpError(400, `${kind} must be true or false`)
          r[kind] = b[kind] as boolean
        }
        await set(r)
        const s = await status(req)
        for (const kind of SHARE_KINDS) if (r[kind] !== undefined) console.log(`[serve] ${kind === "wifi" ? "Wi-Fi" : "Tailscale"} sharing ${s[kind].enabled ? `on — ${s[kind].urls.map((u) => u.url).join("  ")}${kind === "wifi" && s.wifi.network ? ` (network ${s.wifi.network})` : ""}` : "off"}`)
        sendJson(res, 200, s)
      } catch (err) {
        const status = err instanceof HttpError ? err.status : 500
        sendJson(res, status, { error: err instanceof HttpError ? err.message : "internal error" })
      }
    },

    async close() {
      closed = true
      clearInterval(timer)
      await serial(async () => {
        for (const l of [...listeners.values()]) await shut(l)
      })
    },
  }
}
