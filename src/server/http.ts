// Moved out of api.ts so auth, the hub, the board store and the agent
// routes share them without import cycles; api.ts re-exports the ones it exported before.
/**
 * Small HTTP helpers shared by the Design Board server modules: errors, bodies, static files with ETags,
 * atomic writes, and the request guards — the host check (DNS rebinding), same-origin writes (CSRF)
 * and peer addresses (a tunnel on this machine forwards its client in X-Forwarded-For).
 */
import { createReadStream, promises as fs, type Stats } from "node:fs"
import type { IncomingMessage, ServerResponse } from "node:http"
import { hostname, networkInterfaces } from "node:os"
import { dirname, extname, resolve, sep } from "node:path"
import { FRAME_CSP } from "../capture/static-server"
import type { NetworkVia } from "../shared/types"
import { isPrivateIp, isTailscaleIp } from "./lan"

/** Request bodies above these sizes are refused with 413. */
export const LIMITS = { json: 20 * 1024 * 1024, html: 30 * 1024 * 1024 }

export const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".png": "image/png",
  ".webp": "image/webp",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".avif": "image/avif",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** extra JSON fields for the error body (a 409 carries the current version) */
    readonly body?: Record<string, unknown>,
  ) {
    super(message)
  }
}

export function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

// ── responses ────────────────────────────────────────────────────────────────

export function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string | number> = {}): void {
  if (res.headersSent) {
    res.end()
    return
  }
  const text = JSON.stringify(body)
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(text),
    "Cache-Control": "no-store",
    ...headers,
  })
  res.end(text)
}

export function sendError(res: ServerResponse, status: number, message: string): void {
  sendJson(res, status, { error: message })
}

// ── bodies ───────────────────────────────────────────────────────────────────

/** Reads the request body; refuses (413) anything above `limit` bytes. */
export function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolveBody, reject) => {
    const declared = Number(req.headers["content-length"] ?? 0)
    if (declared > limit) {
      reject(new HttpError(413, `request body too large (${declared} bytes, limit ${limit})`))
      req.resume()
      return
    }
    const chunks: Buffer[] = []
    let size = 0
    let failed = false
    req.on("data", (chunk: Buffer) => {
      if (failed) return
      size += chunk.length
      if (size > limit) {
        failed = true
        reject(new HttpError(413, `request body too large (limit ${limit} bytes)`))
        req.resume()
        return
      }
      chunks.push(chunk)
    })
    req.on("end", () => {
      if (!failed) resolveBody(Buffer.concat(chunks))
    })
    req.on("error", (err) => {
      if (!failed) reject(err)
    })
  })
}

export async function readJsonBody<T>(req: IncomingMessage, limit = LIMITS.json): Promise<T> {
  const buf = await readBody(req, limit)
  try {
    return JSON.parse(buf.toString("utf8") || "null") as T
  } catch (err) {
    throw new HttpError(400, `invalid JSON body: ${errorText(err)}`)
  }
}

// ── files ────────────────────────────────────────────────────────────────────

/**
 * Resolves `rel` (URL-decoded, "/"-separated) inside `root`. Returns null for anything that would
 * escape the root, contains NUL bytes, or touches a dot-segment (".sessions" holds login cookies).
 */
export function safeJoin(root: string, rel: string): string | null {
  let decoded: string
  try {
    decoded = decodeURIComponent(rel)
  } catch {
    return null
  }
  if (decoded.includes("\0") || decoded.includes("\\")) return null
  const parts = decoded.split("/").filter((p) => p.length > 0)
  if (parts.some((p) => p.startsWith("."))) return null
  const base = resolve(root)
  const abs = resolve(base, ...parts)
  if (abs !== base && !abs.startsWith(base + sep)) return null
  return abs
}

export async function statFile(file: string): Promise<Stats | null> {
  try {
    const st = await fs.stat(file)
    return st.isFile() ? st : null
  } catch {
    return null
  }
}

export interface ServeOptions {
  /** Cache-Control for this file; default by extension (html/json no-cache, rest revalidated). */
  cache?: string
  /** Send the script-free Content-Security-Policy with HTML (frames and proposals). */
  frameCsp?: boolean
  /** A strong ETag (bare, unquoted) to send instead of the weak size/mtime one (proposals: content hash). */
  etag?: string
}

/** Streams a file with MIME type, ETag/304 support and HEAD. Returns false when it does not exist. */
export async function serveFile(req: IncomingMessage, res: ServerResponse, file: string, opts: ServeOptions = {}): Promise<boolean> {
  const st = await statFile(file)
  if (!st) return false
  const ext = extname(file).toLowerCase()
  const etag = opts.etag ? `"${opts.etag}"` : `W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`
  const headers: Record<string, string | number> = {
    "Content-Type": MIME[ext] ?? "application/octet-stream",
    "Cache-Control": opts.cache ?? "no-cache",
    ETag: etag,
    "Last-Modified": st.mtime.toUTCString(),
    "X-Content-Type-Options": "nosniff",
  }
  // frames and proposals never run scripts: not in the board's live iframes, not in the renderer
  if (opts.frameCsp && (ext === ".html" || ext === ".htm")) headers["Content-Security-Policy"] = FRAME_CSP
  const inm = req.headers["if-none-match"]
  if (inm && (inm === etag || inm.replace(/^W\//, "") === etag.replace(/^W\//, ""))) {
    res.writeHead(304, headers)
    res.end()
    return true
  }
  headers["Content-Length"] = st.size
  res.writeHead(200, headers)
  if (req.method === "HEAD") {
    res.end()
    return true
  }
  await new Promise<void>((done) => {
    const stream = createReadStream(file)
    stream.on("error", () => {
      res.destroy()
      done()
    })
    stream.on("end", () => done())
    res.on("close", () => {
      stream.destroy()
      done()
    })
    stream.pipe(res)
  })
  return true
}

/** Writes a file atomically (tmp file in the same directory + rename). */
export async function writeFileAtomic(file: string, data: string | Buffer): Promise<void> {
  await fs.mkdir(dirname(file), { recursive: true })
  const tmp = `${file}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`
  try {
    await fs.writeFile(tmp, data)
    await fs.rename(tmp, file)
  } catch (err) {
    await fs.rm(tmp, { force: true }).catch(() => {})
    throw err
  }
}

export async function readJsonFile<T>(file: string, what: string): Promise<T | null> {
  let text: string
  try {
    text = await fs.readFile(file, "utf8")
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null
    throw new HttpError(500, `cannot read ${what}: ${errorText(err)}`)
  }
  try {
    return JSON.parse(text) as T
  } catch (err) {
    throw new HttpError(500, `${what} is not valid JSON (${file}): ${errorText(err)}`)
  }
}

const jsonCache = new Map<string, { key: string; data: unknown }>()

/** readJsonFile cached by size + mtime (manifest, tokens, census for the agent routes). At most 24 files. */
export async function readJsonCached<T>(file: string, what: string): Promise<T | null> {
  const st = await statFile(file)
  if (!st) {
    jsonCache.delete(file)
    return null
  }
  const key = `${st.ino}:${st.size}:${st.mtimeMs}`
  const hit = jsonCache.get(file)
  if (hit && hit.key === key) {
    // least recently used goes first
    jsonCache.delete(file)
    jsonCache.set(file, hit)
    return hit.data as T
  }
  const data = await readJsonFile<T>(file, what)
  if (data === null) return null
  jsonCache.set(file, { key, data })
  while (jsonCache.size > 24) jsonCache.delete(jsonCache.keys().next().value as string)
  return data
}

// ── peers ────────────────────────────────────────────────────────────────────

const firstHeader = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v)

function normAddr(addr: string | undefined): string {
  return (addr ?? "").toLowerCase().replace(/^::ffff:/, "").replace(/%.*$/, "")
}

/** 127.0.0.0/8, ::1, localhost (and the IPv4-mapped forms). */
export function isLoopbackHost(host: string): boolean {
  const h = normAddr(host.trim().replace(/^\[|\]$/g, ""))
  return h === "localhost" || h === "::1" || /^127(?:\.\d{1,3}){3}$/.test(h)
}

/** The peer is this machine: a loopback address, or our own address (a request to the LAN IP from here). */
export function isLocalPeer(req: IncomingMessage): boolean {
  const remote = normAddr(req.socket.remoteAddress)
  if (!remote) return false
  return isLoopbackHost(remote) || remote === normAddr(req.socket.localAddress)
}

/** This Mac and no proxy in between: the board in a browser on the Mac, the CLI, the agent. Only such
 *  requests may act as the agent, acknowledge requests, or change sharing. */
export function isTrusted(req: IncomingMessage): boolean {
  return isLocalPeer(req) && !isForwarded(req)
}

/** The network a request came in on (stamped on comment messages and notes; see NetworkVia). */
export function networkOf(req: IncomingMessage): NetworkVia {
  if (isTrusted(req)) return "local"
  if (isLocalPeer(req)) return "other" // a tunnel or proxy on this Mac: someone else, somewhere
  const ip = normAddr(req.socket.localAddress)
  if (isTailscaleIp(ip)) return "tailscale"
  if (isPrivateIp(ip)) return "wifi"
  return "other"
}

/** Headers a reverse proxy / tunnel adds for the client it forwards. */
const FORWARD_HEADERS = ["x-forwarded-for", "forwarded", "x-real-ip", "cf-connecting-ip", "true-client-ip", "x-forwarded-host"]

/** A proxy or tunnel forwarded this request (it came in through one, whatever socket it arrived on). */
export function isForwarded(req: IncomingMessage): boolean {
  return FORWARD_HEADERS.some((h) => req.headers[h] !== undefined)
}

/**
 * Who is asking, for throttling: the socket's remote address; for a peer on this machine that sends
 * X-Forwarded-For (a tunnel: cloudflared, ngrok, tailscale serve), the first address in it.
 */
export function clientKey(req: IncomingMessage): string {
  const remote = normAddr(req.socket.remoteAddress) || "unknown"
  if (isLocalPeer(req)) {
    const fwd = firstHeader(req.headers["x-forwarded-for"])
    const first = fwd?.split(",")[0]?.trim()
    if (first && first.length <= 64) return `fwd:${normAddr(first)}`
  }
  return remote
}

/** The request came in over HTTPS (TLS socket, or a tunnel that says so). */
export function isHttps(req: IncomingMessage): boolean {
  if ((req.socket as { encrypted?: boolean }).encrypted) return true
  const proto = firstHeader(req.headers["x-forwarded-proto"])
  return !!proto && proto.split(",")[0].trim().toLowerCase() === "https"
}

// ── request guards ───────────────────────────────────────────────────────────
// DNS rebinding: a page on attacker.example that resolves to 127.0.0.1 reaches this server with
// "Host: attacker.example". Cross-site writes: a no-cors POST with a "simple" content type skips the
// CORS preflight. Without a password only local / own-interface hosts are served; writes need a
// same-origin Origin (when the client sends one) and a non-simple content type.

function hostOf(hostHeader: string): string {
  const v = hostHeader.trim().toLowerCase()
  if (v.startsWith("[")) {
    const end = v.indexOf("]")
    return end > 0 ? v.slice(1, end) : v
  }
  const colon = v.indexOf(":")
  return colon >= 0 && v.indexOf(":", colon + 1) < 0 ? v.slice(0, colon) : v
}

let hostCache: { at: number; hosts: Set<string> } | null = null
function knownHosts(): Set<string> {
  if (hostCache && Date.now() - hostCache.at < 30_000) return hostCache.hosts
  const hosts = new Set(["localhost", "127.0.0.1", "::1"])
  try {
    const h = hostname().toLowerCase()
    if (h) {
      hosts.add(h)
      hosts.add(h.endsWith(".local") ? h.slice(0, -6) : `${h}.local`)
    }
    for (const list of Object.values(networkInterfaces())) for (const ni of list ?? []) hosts.add(ni.address.toLowerCase().replace(/%.*$/, ""))
  } catch {
    // interfaces are a convenience for LAN access
  }
  for (const extra of (process.env.LOUPE_ALLOWED_HOSTS ?? "").split(",")) if (extra.trim()) hosts.add(extra.trim().toLowerCase())
  hostCache = { at: Date.now(), hosts }
  return hosts
}

/**
 * `design-board serve` installs a policy that follows the active shares (share.ts): the shared IPs, the
 * MagicDNS name, the Bonjour name. Without one (the Vite dev server, `--host` on every interface) every
 * address and name of this machine is allowed.
 */
let hostPolicy: ((host: string) => boolean) | null = null
export function setHostPolicy(policy: ((host: string) => boolean) | null): void {
  hostPolicy = policy
}

function envHosts(): string[] {
  return (process.env.LOUPE_ALLOWED_HOSTS ?? "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean)
}

export function hostAllowed(req: IncomingMessage): boolean {
  const header = req.headers.host
  if (!header) return true // HTTP/1.0 tools; browsers always send Host
  const host = hostOf(header)
  if (host === "localhost" || host.endsWith(".localhost") || /^127(?:\.\d{1,3}){3}$/.test(host) || host === "::1") return true
  if (hostPolicy) return hostPolicy(host) || envHosts().includes(host)
  const local = normAddr(req.socket.localAddress)
  if (host === local) return true
  return knownHosts().has(host)
}

/** "example.com:443" ≈ "example.com" (an Origin never names the default port). */
const dropDefaultPort = (h: string) => h.toLowerCase().replace(/:(?:80|443)$/, "")

/**
 * The request's Origin (when sent) is this server: it equals the Host — or, for a tunnel running on
 * this machine that rewrites Host, the X-Forwarded-Host it names. `Origin: null` never is.
 */
export function originAllowed(req: IncomingMessage): boolean {
  const origin = req.headers.origin
  if (origin === undefined) return true
  if (origin === "null") return false
  let host: string
  try {
    host = dropDefaultPort(new URL(origin).host)
  } catch {
    return false
  }
  if (host && host === dropDefaultPort(req.headers.host ?? "")) return true
  if (isLocalPeer(req)) {
    const fwd = firstHeader(req.headers["x-forwarded-host"])?.split(",")[0]?.trim()
    if (fwd && dropDefaultPort(fwd) === host) return true
  }
  return false
}

const SIMPLE_TYPES = /^(?:text\/plain|application\/x-www-form-urlencoded|multipart\/form-data)\b/i

/** Throws for a cross-site write: foreign Origin, or a content type a form/no-cors fetch could send. */
export function guardWrite(req: IncomingMessage, wants: "json" | "html" | "none"): void {
  if (!originAllowed(req)) throw new HttpError(403, "cross-origin write refused")
  if (wants === "none") return
  const type = String(req.headers["content-type"] ?? "")
  if (SIMPLE_TYPES.test(type)) throw new HttpError(415, `unsupported content type: ${type}`)
  if (wants === "json" && !/^application\/json\b/i.test(type)) throw new HttpError(415, "send Content-Type: application/json")
  if (wants === "html" && !/^text\/html\b/i.test(type)) throw new HttpError(415, "send Content-Type: text/html")
}

/** The X-Loupe-Client header (the writer's connection id), when it looks like one. */
export function writerId(req: IncomingMessage): string | null {
  const v = firstHeader(req.headers["x-loupe-client"])
  return v && /^[A-Za-z0-9_.:~-]{1,100}$/.test(v) ? v : null
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

/** The address this request reached the server on, for its own render browser. */
export function serverOrigin(req: IncomingMessage): string {
  const addr = req.socket.localAddress
  const port = req.socket.localPort
  if (!addr || !port) return `http://${req.headers.host ?? "127.0.0.1"}`
  let host = addr.startsWith("::ffff:") ? addr.slice(7) : addr
  if (host === "::" || host === "0.0.0.0") host = "127.0.0.1"
  if (host.includes(":")) host = `[${host}]`
  return `http://${host}:${port}`
}
