// sign-in gate, WebSocket upgrades, the
// collaboration runtime, the URL list. Sharing: open access by default, runtime
// shares per network (share.ts), the Host allowlist following them.
/**
 * `design-board serve`: serves the built board app (dist/), the data root, proposals and the API, plus the
 * push channel at /__loupe/ws. Open access by default; with a password all of it is behind a session
 * (docs/COLLAB.md §1). It listens on loopback; a share also listens on the Wi-Fi / Tailscale address.
 */
import { spawn } from "node:child_process"
import { existsSync } from "node:fs"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import type { Duplex } from "node:stream"
import { dirname, extname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import type { ResolvedConfig, ShareKind } from "../shared/types"
import { SHARE_API } from "../shared/types"
import { createLoupeHandler } from "./api"
import { createCollab, type CollabRuntime } from "./collab"
import { hostAllowed, originAllowed, safeJoin, sendError, serveFile, setHostPolicy } from "./http"
import type { HubTiming } from "./hub"
import { lanAddresses, type LanAddress } from "./lan"
import { closeRenderer, setRenderAccess } from "./render-service"
import { createShareManager, type ShareManager } from "./share"
import { createLive, type LiveRuntime } from "./live"

/** The Design Board package root (…/loupe), from src/server/index.ts. */
const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..")
export const DIST_DIR = resolve(PACKAGE_ROOT, "dist")

function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] ?? c)
}

function notBuiltPage(): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Design Board — build the board first</title>
<style>
  :root { color-scheme: dark; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #1e1e1e; color: #e6e6e6;
         font: 13px/1.5 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; }
  main { max-width: 440px; padding: 32px; border: 1px solid #383838; border-radius: 12px; background: #2c2c2c; }
  h1 { font-size: 15px; margin: 0 0 8px; font-weight: 600; }
  p { margin: 0 0 12px; color: #a8a8a8; }
  code { display: block; padding: 10px 12px; border-radius: 8px; background: #1e1e1e; border: 1px solid #383838;
         font: 12px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace; color: #e6e6e6; }
</style></head>
<body><main>
  <h1>The board app is not built yet</h1>
  <p>The data and API are being served, but <b>dist/</b> is missing. Build the board once:</p>
  <code>cd ${escapeHtml(PACKAGE_ROOT)} &amp;&amp; pnpm build</code>
</main></body></html>`
}

/** A file of the built board app (dist/) — those paths always belong to the board, never to the live proxy. */
function isAppFile(pathname: string): boolean {
  if (pathname === "/" || pathname === "/index.html" || pathname.startsWith("/assets/")) return true
  const file = safeJoin(DIST_DIR, pathname.slice(1))
  return !!file && existsSync(file)
}

/** Serves dist/ with an SPA fallback to index.html. */
async function serveApp(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const method = (req.method ?? "GET").toUpperCase()
  if (method !== "GET" && method !== "HEAD") {
    sendError(res, 405, `${method} not allowed`)
    return
  }
  const index = resolve(DIST_DIR, "index.html")
  if (!existsSync(index)) {
    const html = notBuiltPage()
    res.writeHead(503, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Content-Length": Buffer.byteLength(html) })
    res.end(method === "HEAD" ? undefined : html)
    return
  }
  const pathname = new URL(req.url ?? "/", "http://loupe.local").pathname
  if (pathname !== "/") {
    const file = safeJoin(DIST_DIR, pathname.slice(1))
    if (file) {
      // Vite's hashed bundles never change; everything else revalidates.
      const cache = pathname.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache"
      if (await serveFile(req, res, file, { cache })) return
    }
    // A missing file with an extension is a real 404; anything else is a client route.
    if (extname(pathname)) {
      sendError(res, 404, `not found: ${pathname}`)
      return
    }
  }
  await serveFile(req, res, index, { cache: "no-cache" })
}

function openBrowser(url: string): void {
  const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open"
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url]
  try {
    const child = spawn(cmd, args, { stdio: "ignore", detached: true })
    child.on("error", () => {})
    child.unref()
  } catch {
    // opening a browser is a convenience only
  }
}

export interface StartServerOptions {
  port: number
  host?: string
  open?: boolean
  /** collab (docs/COLLAB.md §1): with a password every route — app, data, proposals, API, WebSocket —
   *  needs a session, on any host. Without one the board is open to whoever can reach it. */
  password?: string
  /** networks to share on from the start (`--share wifi,tailscale`); toggled at runtime from the toolbar */
  share?: ShareKind[]
  /** shorter push-channel timings (tests) */
  timing?: Partial<HubTiming>
}

export interface StartedServer {
  /** the local URL ("http://localhost:4400/" on every interface, else the bound address) */
  url: string
  /** every URL a teammate can open: the local one first, then LAN / Tailscale / mDNS when bound beyond loopback */
  urls: LanAddress[]
  /** a password protects this server */
  auth: boolean
  /** runtime sharing (Wi-Fi / Tailscale listeners) */
  share: ShareManager
  close(): Promise<void>
}

const WILDCARD = new Set(["0.0.0.0", "::", "[::]"])

export async function startServer(config: ResolvedConfig, opts: StartServerOptions): Promise<StartedServer> {
  const host = opts.host ?? "127.0.0.1"
  const password = opts.password || undefined

  let collab: CollabRuntime | null = null
  let share: ShareManager | null = null
  // live components (config.live): the workbench proxied under this origin
  const live: LiveRuntime | null = createLive(config, { hub: () => collab?.hub ?? null })
  const handler = createLoupeHandler(async () => config, { collab: () => collab, live: () => live?.info ?? null })
  const onRequest = (req: IncomingMessage, res: ServerResponse) => {
    void (async () => {
      if (!collab || !share) {
        sendError(res, 503, "starting")
        return
      }
      // DNS rebinding: only this machine's names and the active shares' names / IPs (every route —
      // the app shell too). With a password a rebinding host meets the login wall instead.
      if (!collab.auth.enabled && !hostAllowed(req)) {
        sendError(res, 403, `host not allowed: ${req.headers.host ?? ""} (set LOUPE_ALLOWED_HOSTS to add one)`)
        return
      }
      // sign-in first: every route needs a session when a password is set
      if (await collab.gate(req, res)) return
      if ((req.url ?? "").split("?")[0] === SHARE_API) {
        await share.handle(req, res)
        return
      }
      if (live && (await live.handle(req, res, isAppFile))) return
      if (await handler(req, res)) return
      await serveApp(req, res)
    })().catch((err: unknown) => {
      console.error(`[serve] ${req.method} ${req.url}: ${err instanceof Error ? err.message : String(err)}`)
      if (!res.headersSent) sendError(res, 500, "internal error")
      else res.end()
    })
  }
  const onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    if (!collab) return void socket.destroy()
    if (live?.wantsUpgrade(req)) {
      // the same checks as the push channel: host, Origin, session
      socket.on("error", () => socket.destroy())
      const c = collab
      void (async () => {
        const deny = (status: number, reason: string) => {
          if (socket.writable) socket.write(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
          socket.destroy()
        }
        if (!c.auth.enabled && !hostAllowed(req)) return deny(403, "Forbidden")
        if (!originAllowed(req)) return deny(403, "Forbidden")
        const r = await c.auth.check(req)
        if (!r.ok) return deny(r.status === 429 ? 429 : 401, r.status === 429 ? "Too Many Requests" : "Unauthorized")
        live.upgrade(req, socket, head)
      })().catch(() => socket.destroy())
      return
    }
    collab.upgrade(req, socket, head)
  }
  const server = createServer(onRequest)
  server.keepAliveTimeout = 5_000
  server.on("upgrade", onUpgrade)

  await new Promise<void>((resolveListen, reject) => {
    const onError = (err: NodeJS.ErrnoException) => {
      server.off("listening", onListening)
      if (err.code === "EADDRINUSE") reject(new Error(`port ${opts.port} is already in use (try --port ${opts.port + 1})`))
      else reject(err)
    }
    const onListening = () => {
      server.off("error", onError)
      resolveListen()
    }
    server.once("error", onError)
    server.once("listening", onListening)
    server.listen(opts.port, host)
  })

  const port = (server.address() as AddressInfo).port
  collab = createCollab(config, { password, port, scope: "all", timing: opts.timing })
  // the render browser loads frames from this server: it signs in with the internal token
  setRenderAccess(collab.auth.internalHeaders())

  // Advertise the address actually bound: "localhost" may resolve to ::1 first (macOS) and reach a
  // different process listening on the IPv6 loopback with the same port.
  const wildcard = WILDCARD.has(host)
  const shownHost = wildcard ? "localhost" : host.includes(":") ? `[${host}]` : host
  const url = `http://${shownHost}:${port}/`
  const urls: LanAddress[] = [{ url, label: "local" }]
  if (wildcard) urls.push(...lanAddresses(port))

  const mgr = createShareManager({ port, local: url, everywhere: wildcard, auth: collab.auth.enabled, onRequest, onUpgrade, hub: () => collab?.hub ?? null })
  share = mgr
  // the Host allowlist follows the shares (bound to every interface: every name of this machine)
  const bound = shownHost.replace(/^\[|\]$/g, "").toLowerCase()
  if (!wildcard) setHostPolicy((h) => h === bound || mgr.hostAllowed(h))
  if (opts.share?.length) await mgr.set(Object.fromEntries(opts.share.map((k) => [k, true])))
  if (opts.open) openBrowser(url)

  let closed = false
  return {
    url,
    urls,
    auth: collab.auth.enabled,
    share: mgr,
    async close() {
      if (closed) return
      closed = true
      await mgr.close()
      if (!wildcard) setHostPolicy(null)
      await collab?.close()
      await new Promise<void>((done) => {
        server.close(() => done())
        server.closeAllConnections()
      })
      await closeRenderer()
      await live?.close()
    },
  }
}
