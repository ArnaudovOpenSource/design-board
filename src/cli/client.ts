/**
 * A small client for a running Design Board server, used by the agent commands (docs/COLLAB.md §7): base URL,
 * X-Loupe-Password / X-Loupe-Client headers, JSON in and out, typed errors (401 → exit 2,
 * unreachable → 3, 409 → 4, 404 → 5), and the WebSocket (`ws` package) for `inbox --watch`.
 *
 * Base URL: --server / --url, else LOUPE_SERVER / LOUPE_URL, else http://127.0.0.1:4400. "4443",
 * "localhost:4443" and a pasted board link ("http://host:4400/#page=app") all work: only the origin
 * is kept. The password (--password / LOUPE_PASSWORD) goes out as X-Loupe-Password and is never
 * printed — not in errors, not in debug output.
 */
import WebSocket from "ws"
import { HEADERS, WS_URL } from "../shared/types"

export const DEFAULT_SERVER = "http://127.0.0.1:4400"

export interface ClientOptions {
  /** "http://127.0.0.1:4400" */
  server: string
  password?: string
  /** sent as X-Loupe-Client (echoed as `by` in broadcasts) */
  clientId?: string
}

export class ClientError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly body?: unknown,
    /** process exit code for this error */
    readonly exitCode = status === 401 ? 2 : status === 0 ? 3 : status === 409 ? 4 : status === 404 ? 5 : 1,
  ) {
    super(message)
    this.name = "ClientError"
  }
}

export interface RequestOptions {
  method?: string
  /** a string is sent as is (contentType, default text/html); anything else as JSON */
  body?: unknown
  headers?: Record<string, string>
  contentType?: string
  /** statuses returned instead of thrown (e.g. [404] to probe) */
  allow?: number[]
  timeoutMs?: number
}

export interface RawResponse {
  status: number
  headers: Headers
  text: string
  bytes: Uint8Array
}

export interface LoupeClient {
  readonly server: string
  json<T>(method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", path: string, body?: unknown): Promise<T>
  /** text body (frame / proposal HTML) with the response ETag */
  text(path: string, init?: { method?: string; body?: string; headers?: Record<string, string> }): Promise<{ text: string; etag: string | null }>
  /** Any request; throws ClientError for a non-2xx status unless it is listed in `allow`. */
  request(path: string, init?: RequestOptions): Promise<RawResponse>
  /** absolute URL of a path or a board link ("/#page=app…") */
  url(path: string): string
  /** ws:// or wss:// URL of the push channel */
  wsUrl(): string
  /** Opens the push channel with the client's credentials (no Origin header: the CLI authenticates
   *  with the password header). */
  socket(): WebSocket
}

/** What people type for a server — "4443", "localhost:4443", "http://h:4400/#page=x" — as an origin. */
export function normalizeServer(raw: string): string {
  let v = raw.trim()
  if (!v) return DEFAULT_SERVER
  if (/^\d{2,5}$/.test(v)) v = `http://127.0.0.1:${v}`
  else if (/^:\d{2,5}$/.test(v)) v = `http://127.0.0.1${v}`
  else if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(v)) v = `http://${v}`
  let u: URL
  try {
    u = new URL(v)
  } catch {
    throw new ClientError(1, `not a server URL: ${raw}`)
  }
  if (u.protocol === "ws:") u.protocol = "http:"
  else if (u.protocol === "wss:") u.protocol = "https:"
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new ClientError(1, `not an http(s) server URL: ${raw}`)
  return u.origin
}

/** --server / --url, then LOUPE_SERVER / LOUPE_URL, then the default board port. */
export function resolveServer(flag?: string): string {
  return normalizeServer(flag ?? process.env.LOUPE_SERVER ?? process.env.LOUPE_URL ?? DEFAULT_SERVER)
}

/** The server's error text from a JSON `{ error }` body, else a short text body. */
function errorTextOf(status: number, text: string, body: unknown): string {
  const e = (body as { error?: unknown } | null | undefined)?.error
  if (typeof e === "string" && e.trim()) return e.trim()
  const t = text.trim()
  if (t && t.length < 300 && !t.startsWith("<")) return t
  return `HTTP ${status}`
}

function parseJson(text: string): unknown {
  if (!text) return undefined
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/** "connect ECONNREFUSED 127.0.0.1:4400" → why the server could not be reached. */
export function unreachable(server: string, err: unknown): ClientError {
  const cause = (err as { cause?: { code?: string; message?: string } } | null)?.cause
  const code = cause?.code ?? (err as { code?: string } | null)?.code
  const why =
    code === "ECONNREFUSED"
      ? "nothing is listening there — is `design-board serve` running on that port?"
      : code === "ENOTFOUND" || code === "EAI_AGAIN"
        ? "unknown host"
        : code === "ETIMEDOUT" || code === "UND_ERR_CONNECT_TIMEOUT" || (err as { name?: string } | null)?.name === "TimeoutError"
          ? "timed out"
          : (cause?.message ?? (err instanceof Error ? err.message : String(err)))
  return new ClientError(0, `cannot reach ${server}: ${why}`)
}

/** What opens a browser waits for its turn behind other drawings: giving up early would leave it running and ask for it twice. */
const SLOW = /\/api\/(drawings|references)\b/

export function createClient(opts: ClientOptions): LoupeClient {
  const server = normalizeServer(opts.server)
  const password = opts.password && opts.password.length ? opts.password : undefined

  const baseHeaders = (): Record<string, string> => {
    const h: Record<string, string> = {}
    if (password) h[HEADERS.password] = password
    if (opts.clientId) h[HEADERS.client] = opts.clientId
    return h
  }

  const url = (path: string): string => (/^https?:\/\//.test(path) ? path : server + (path.startsWith("/") ? path : `/${path}`))

  const request = async (path: string, init: RequestOptions = {}): Promise<RawResponse> => {
    const method = (init.method ?? (init.body === undefined ? "GET" : "POST")).toUpperCase()
    const headers: Record<string, string> = { Accept: "application/json, text/html;q=0.9, */*;q=0.5", ...baseHeaders(), ...(init.headers ?? {}) }
    let body: string | undefined
    if (init.body !== undefined) {
      if (typeof init.body === "string") {
        body = init.body
        headers["Content-Type"] = init.contentType ?? "text/html; charset=utf-8"
      } else {
        body = JSON.stringify(init.body)
        headers["Content-Type"] = "application/json"
      }
    }
    let res: Response
    try {
      res = await fetch(url(path), { method, headers, body, redirect: "manual", signal: AbortSignal.timeout(init.timeoutMs ?? (SLOW.test(path) ? 600_000 : 120_000)) })
    } catch (err) {
      throw unreachable(server, err)
    }
    const bytes = new Uint8Array(await res.arrayBuffer().catch(() => new ArrayBuffer(0)))
    const text = new TextDecoder().decode(bytes)
    const status = res.status
    if ((status >= 200 && status < 300) || init.allow?.includes(status)) return { status, headers: res.headers, text, bytes }
    const parsed = parseJson(text)
    // a login redirect (an HTML navigation without a session) means the same as a 401
    if (status === 401 || ((status === 302 || status === 303) && (res.headers.get("location") ?? "").includes("/__loupe/login"))) {
      throw new ClientError(
        401,
        password
          ? "unauthorized: the board refused the password (check LOUPE_PASSWORD / --password)"
          : "unauthorized: this board needs a password — set LOUPE_PASSWORD (or pass --password)",
        parsed,
      )
    }
    if (status === 429) {
      const after = res.headers.get("retry-after")
      throw new ClientError(429, `${errorTextOf(status, text, parsed)}${after ? ` (retry in ${after} s)` : ""}`, parsed)
    }
    if (status === 501) throw new ClientError(501, `this server does not support that yet (${errorTextOf(status, text, parsed)}) — update and restart \`design-board serve\``, parsed)
    throw new ClientError(status, errorTextOf(status, text, parsed), parsed)
  }

  const wsUrl = (): string => {
    const u = new URL(server)
    u.protocol = u.protocol === "https:" ? "wss:" : "ws:"
    u.pathname = WS_URL
    return u.toString()
  }

  return {
    server,
    url,
    request,
    async json<T>(method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", path: string, body?: unknown): Promise<T> {
      const res = await request(path, { method, body: body === undefined && method !== "GET" && method !== "DELETE" ? {} : body })
      const parsed = parseJson(res.text)
      if (parsed === undefined && res.text.trim()) throw new ClientError(1, `${server}${path} did not answer with JSON — is that a Design Board?`)
      return parsed as T
    },
    async text(path: string, init: { method?: string; body?: string; headers?: Record<string, string> } = {}): Promise<{ text: string; etag: string | null }> {
      const res = await request(path, { method: init.method, body: init.body, headers: init.headers })
      return { text: res.text, etag: res.headers.get("etag") }
    },
    wsUrl,
    socket(): WebSocket {
      return new WebSocket(wsUrl(), { headers: baseHeaders(), perMessageDeflate: false, maxPayload: 8 * 1024 * 1024, handshakeTimeout: 15_000 })
    },
  }
}

/** `"3f2a…"` / `W/"3f2a…"` → `3f2a…` (ETags are quoted in headers, bare in JSON). */
export function bareEtag(v: string | null | undefined): string | null {
  if (!v) return null
  const t = v.trim().replace(/^W\//, "").replace(/^"|"$/g, "")
  return t || null
}
