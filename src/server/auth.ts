/**
 * Sign-in for `design-board serve --password` (docs/COLLAB.md §1): the login page and form, signed session
 * cookies (`loupe_sid_<port>`), the CLI's `X-Loupe-Password` header, the render browser's internal
 * token, brute-force throttling. With no password the gate is open (loopback-only binding is
 * enforced by `design-board serve`).
 *
 * Cookie: `v1.<issuedAt s, base36>.<nonce, 16 B base64url>.<sig>`, sig = HMAC-SHA256(key, the rest);
 * key = HMAC-SHA256(secret, "loupe-session-v1\0" + password), the secret being 32 random bytes in the
 * key file (0600). Sessions survive restarts, die when the password changes, and a leaked cookie
 * cannot be brute-forced offline. Stateless: "Sign out" clears this browser's cookie only.
 *
 * Throttling (per client key — the socket address, or the first X-Forwarded-For entry from a tunnel
 * on this machine): 5 free failures, then each attempt waits min(300, 2^(n-5)) s after the previous
 * failure; forgotten 15 min after the last failure or on success. Globally, more than 50 failures in
 * 10 min allow one password check per 2 s. Every failed check answers after 400 ms. The login form and
 * the X-Loupe-Password header share all of it.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto"
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import type { IncomingMessage, ServerResponse } from "node:http"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import type { SessionInfo } from "../shared/types"
import { API_URL, DATA_URL, HEADERS, LOGIN_URL, LOGOUT_URL, PROPOSALS_URL, WS_URL } from "../shared/types"
import { clientKey, isForwarded, isHttps, isLocalPeer, originAllowed, readBody, serveFile, sleep } from "./http"
import { LOGIN_CSP, loginPage } from "./login-page"

export interface AuthOptions {
  /** null/empty = no password: everything is open */
  password?: string | null
  /** the listening port (cookie name `loupe_sid_<port>`) */
  port: number
  /** where the session HMAC secret lives (default `<outDir>/.sessions/serve-session.key`, or LOUPE_SESSION_KEY_FILE) */
  keyFile: string
  /** shown on the login page */
  project: string
  agent: { name: string; color: string }
}

export type AuthVia = SessionInfo["via"]

export interface AuthResult {
  ok: boolean
  via?: AuthVia
  /** for a refusal: 401 (no / wrong credentials) or 429 (throttled) */
  status?: 401 | 429
  /** 429: seconds until the next attempt is accepted */
  retryAfter?: number
  error?: string
}

export interface Auth {
  /** a password is configured */
  readonly enabled: boolean
  readonly cookieName: string
  /** Credentials of a request: session cookie, X-Loupe-Password, or X-Loupe-Internal (loopback only). */
  check(req: IncomingMessage): Promise<AuthResult>
  /** Answers /__loupe/login (GET page, POST form), /__loupe/logout and /__loupe/auth/inter.woff2.
   *  Returns false for any other URL. */
  handle(req: IncomingMessage, res: ServerResponse): Promise<boolean>
  /** A request without a session: 303 to the login page for HTML navigations, else 401 JSON
   *  `{ error, login }` (429 + Retry-After when `result` says throttled). */
  deny(req: IncomingMessage, res: ServerResponse, result?: AuthResult): void
  /** Headers the server's own render browser sends (X-Loupe-Internal). Never sent to clients. */
  internalHeaders(): Record<string, string>
  session(req: IncomingMessage, via: AuthVia): SessionInfo
}

export const INTER_URL = "/__loupe/auth/inter.woff2"
const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..")
const INTER_FILE = resolve(PACKAGE_ROOT, "node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2")

/** Random per process: the render browser sends it to load frames from this server. Never leaves the process. */
const INTERNAL_TOKEN = randomBytes(24).toString("base64url")

const SESSION_MAX_AGE_S = 30 * 24 * 3600
const CLOCK_SKEW_MS = 5 * 60_000
const FAIL_DELAY_MS = 400
const FREE_FAILURES = 5
const MAX_WAIT_S = 300
const FORGET_AFTER_MS = 15 * 60_000
const GLOBAL_WINDOW_MS = 10 * 60_000
const GLOBAL_MAX_FAILURES = 50
const GLOBAL_GAP_MS = 2_000
const MAX_KEYS = 10_000

// ── throttle ─────────────────────────────────────────────────────────────────

interface Strikes {
  failures: number
  last: number
}

/** Exported for tests; one per Auth. */
export class Throttle {
  private keys = new Map<string, Strikes>()
  private failures: number[] = []
  private lastCheck = 0

  /** null = check the password now; a number = seconds to wait (the password is not checked). */
  gate(key: string, now = Date.now()): number | null {
    const s = this.keys.get(key)
    if (s && now - s.last > FORGET_AFTER_MS) this.keys.delete(key)
    else if (s && s.failures >= FREE_FAILURES) {
      const wait = Math.min(MAX_WAIT_S, 2 ** (s.failures - FREE_FAILURES)) * 1000
      if (now < s.last + wait) return Math.max(1, Math.ceil((s.last + wait - now) / 1000))
    }
    while (this.failures.length && now - this.failures[0] > GLOBAL_WINDOW_MS) this.failures.shift()
    if (this.failures.length > GLOBAL_MAX_FAILURES && now - this.lastCheck < GLOBAL_GAP_MS) return Math.max(1, Math.ceil((this.lastCheck + GLOBAL_GAP_MS - now) / 1000))
    this.lastCheck = now
    return null
  }

  fail(key: string, now = Date.now()): void {
    const s = this.keys.get(key) ?? { failures: 0, last: now }
    s.failures++
    s.last = now
    // re-insert: the map stays ordered by the last failure, oldest first
    this.keys.delete(key)
    this.keys.set(key, s)
    this.failures.push(now)
    if (this.keys.size > MAX_KEYS) {
      for (const [k, v] of this.keys) {
        if (this.keys.size <= MAX_KEYS && now - v.last <= FORGET_AFTER_MS) break
        this.keys.delete(k)
      }
    }
  }

  succeed(key: string): void {
    this.keys.delete(key)
  }
}

// ── session key + cookies ────────────────────────────────────────────────────

const sha256 = (s: string | Buffer) => createHash("sha256").update(s).digest()

/** 32 random bytes from the key file (hex), created with mode 0600 on first use; in memory when it cannot be written. */
function loadSecret(file: string): Buffer {
  try {
    const text = readFileSync(file, "utf8").trim()
    if (/^[0-9a-f]{64}$/i.test(text)) {
      try {
        chmodSync(file, 0o600)
      } catch {
        // best effort: the file is ours
      }
      return Buffer.from(text, "hex")
    }
    console.warn(`[serve] the session key file is not valid — making a new one (everyone signs in again)`)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") console.warn(`[serve] cannot read the session key file (${(err as Error).message}) — making a new one`)
  }
  const secret = randomBytes(32)
  try {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    const tmp = `${file}.tmp-${process.pid}-${randomBytes(4).toString("hex")}`
    writeFileSync(tmp, secret.toString("hex") + "\n", { mode: 0o600 })
    renameSync(tmp, file)
    chmodSync(file, 0o600)
  } catch (err) {
    console.warn(`[serve] cannot write the session key file (${(err as Error).message}): sessions end when the server stops`)
  }
  return secret
}

function parseCookies(header: string | undefined, name: string): string[] {
  if (!header) return []
  const out: string[] = []
  for (const part of header.split(";")) {
    const eq = part.indexOf("=")
    if (eq < 0) continue
    if (part.slice(0, eq).trim() === name) out.push(part.slice(eq + 1).trim().replace(/^"(.*)"$/, "$1"))
  }
  return out
}

/** "/…" only: no scheme-relative "//", no backslash, no control characters, never the login page. */
export function safeNext(v: unknown): string {
  if (typeof v !== "string" || v.length > 4000 || !v.startsWith("/") || v.startsWith("//") || v.includes("\\") || /[\u0000-\u001f\u007f]/.test(v)) return "/"
  if (v === LOGIN_URL || v.startsWith(LOGIN_URL + "?") || v.startsWith(LOGIN_URL + "#") || v.startsWith(LOGOUT_URL)) return "/"
  return v
}

/** A Location header value: characters outside printable ASCII percent-encoded (Cyrillic page ids …). */
const headerSafe = (v: string) => v.replace(/[^\x21-\x7e]/gu, (c) => encodeURIComponent(c))

const pathOf = (url: string | undefined) => {
  const raw = url ?? "/"
  const q = raw.indexOf("?")
  return q < 0 ? raw : raw.slice(0, q)
}

const header = (req: IncomingMessage, name: string): string | undefined => {
  const v = req.headers[name]
  return Array.isArray(v) ? v[0] : v
}

/** A browser navigating to a page (gets the login page), not a fetch / iframe / asset. */
function isHtmlNavigation(req: IncomingMessage): boolean {
  const method = (req.method ?? "GET").toUpperCase()
  if (method !== "GET" && method !== "HEAD") return false
  if (!String(req.headers.accept ?? "").includes("text/html")) return false
  const path = pathOf(req.url)
  return !(path.startsWith(API_URL) || path.startsWith(DATA_URL) || path.startsWith(PROPOSALS_URL) || path === WS_URL)
}

function htmlResponse(res: ServerResponse, status: number, html: string, extra: Record<string, string | number> = {}): void {
  res.writeHead(status, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Length": Buffer.byteLength(html),
    "Cache-Control": "no-store",
    "Content-Security-Policy": LOGIN_CSP,
    "X-Frame-Options": "DENY",
    "X-Content-Type-Options": "nosniff",
    // not "no-referrer": with it a browser sends `Origin: null` on the form post, which is refused
    "Referrer-Policy": "same-origin",
    ...extra,
  })
  res.end(html)
}

// ── auth ─────────────────────────────────────────────────────────────────────

export function createAuth(opts: AuthOptions): Auth {
  const password = opts.password ? opts.password : null
  const enabled = !!password
  const cookieName = `loupe_sid_${opts.port}`
  const throttle = new Throttle()
  // the key file is only touched when a password is set
  const key = enabled ? createHmac("sha256", loadSecret(opts.keyFile)).update("loupe-session-v1\0" + password).digest() : Buffer.alloc(32)
  const passwordHash = enabled ? sha256(password) : Buffer.alloc(32)

  const sign = (payload: string) => createHmac("sha256", key).update(payload).digest("base64url")

  const mintCookie = (): string => {
    const payload = `v1.${Math.floor(Date.now() / 1000).toString(36)}.${randomBytes(16).toString("base64url")}`
    return `${payload}.${sign(payload)}`
  }

  const validCookie = (value: string): boolean => {
    const m = /^v1\.([0-9a-z]{1,12})\.([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/.exec(value)
    if (!m) return false
    const expected = Buffer.from(sign(`v1.${m[1]}.${m[2]}`))
    const got = Buffer.from(m[3])
    if (got.length !== expected.length || !timingSafeEqual(got, expected)) return false
    const issued = parseInt(m[1], 36) * 1000
    const now = Date.now()
    return issued <= now + CLOCK_SKEW_MS && now - issued < SESSION_MAX_AGE_S * 1000
  }

  const hasSession = (req: IncomingMessage) => parseCookies(req.headers.cookie, cookieName).some(validCookie)

  /** Constant-time; a header carrying UTF-8 bytes (curl, a CLI) arrives latin1-decoded — both forms count. */
  const passwordMatches = (attempt: string): boolean => {
    const a = timingSafeEqual(sha256(attempt), passwordHash)
    const b = timingSafeEqual(sha256(Buffer.from(attempt, "latin1").toString("utf8")), passwordHash)
    return a || b
  }

  /** One throttled password check (login form or X-Loupe-Password). */
  const tryPassword = async (req: IncomingMessage, attempt: string): Promise<AuthResult> => {
    const who = clientKey(req)
    const wait = throttle.gate(who)
    if (wait !== null) return { ok: false, status: 429, retryAfter: wait, error: `too many attempts — try again in ${wait} s` }
    if (passwordMatches(attempt)) {
      throttle.succeed(who)
      return { ok: true, via: "password" }
    }
    throttle.fail(who)
    await sleep(FAIL_DELAY_MS)
    return { ok: false, status: 401, error: "wrong password" }
  }

  const setCookie = (req: IncomingMessage, value: string, maxAge: number) =>
    `${cookieName}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${isHttps(req) ? "; Secure" : ""}`

  const page = (res: ServerResponse, status: number, next: string, error?: string, retryAfter?: number) =>
    htmlResponse(res, status, loginPage({ project: opts.project, next, error, retryAfter }), retryAfter ? { "Retry-After": retryAfter } : {})

  const redirect = (res: ServerResponse, location: string, cookie?: string) => {
    const headers: Record<string, string | number> = { Location: headerSafe(location), "Cache-Control": "no-store", "Content-Length": 0 }
    if (cookie) headers["Set-Cookie"] = cookie
    res.writeHead(303, headers)
    res.end()
  }

  async function postLogin(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!originAllowed(req)) {
      res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" })
      res.end("cross-origin sign-in refused")
      return
    }
    if (!/^application\/x-www-form-urlencoded\b/i.test(String(req.headers["content-type"] ?? ""))) {
      res.writeHead(415, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" })
      res.end("send the sign-in form (application/x-www-form-urlencoded)")
      return
    }
    let form: URLSearchParams
    try {
      form = new URLSearchParams((await readBody(req, 8 * 1024)).toString("utf8"))
    } catch {
      res.writeHead(413, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" })
      res.end("sign-in form too large")
      return
    }
    const next = safeNext(form.get("next"))
    if (!enabled) return redirect(res, next)
    const attempt = form.get("password") ?? ""
    if (!attempt) return page(res, 400, next, "Enter the board password")
    const r = await tryPassword(req, attempt)
    if (r.ok) return redirect(res, next, setCookie(req, mintCookie(), SESSION_MAX_AGE_S))
    if (r.status === 429) return page(res, 429, next, `Too many attempts — try again in ${r.retryAfter} s`, r.retryAfter)
    page(res, 401, next, "Wrong password")
  }

  return {
    enabled,
    cookieName,

    async check(req) {
      if (!enabled) return { ok: true, via: "open" }
      // the render browser: this machine only, never through a proxy or tunnel
      const internal = header(req, HEADERS.internal)
      if (internal !== undefined) {
        const a = Buffer.from(internal)
        const b = Buffer.from(INTERNAL_TOKEN)
        if (a.length === b.length && timingSafeEqual(a, b) && isLocalPeer(req) && !isForwarded(req)) return { ok: true, via: "internal" }
        return { ok: false, status: 401, error: "sign in required" }
      }
      const pw = header(req, HEADERS.password)
      if (pw !== undefined) return tryPassword(req, pw)
      if (hasSession(req)) return { ok: true, via: "cookie" }
      return { ok: false, status: 401, error: "sign in required" }
    },

    async handle(req, res) {
      const path = pathOf(req.url)
      const method = (req.method ?? "GET").toUpperCase()
      if (path === LOGIN_URL) {
        if (method === "POST") {
          await postLogin(req, res)
          return true
        }
        if (method !== "GET" && method !== "HEAD") {
          res.writeHead(405, { Allow: "GET, POST", "Content-Length": 0 })
          res.end()
          return true
        }
        const next = safeNext(new URL(req.url ?? "/", "http://loupe.local").searchParams.get("next"))
        // nothing to sign into, or signed in already: straight on
        if (!enabled || hasSession(req)) redirect(res, next)
        else page(res, 200, next)
        return true
      }
      if (path === LOGOUT_URL) {
        if (method !== "POST") {
          res.writeHead(405, { Allow: "POST", "Content-Length": 0 })
          res.end()
          return true
        }
        if (!originAllowed(req)) {
          res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" })
          res.end("cross-origin sign-out refused")
          return true
        }
        req.resume()
        res.writeHead(204, { "Set-Cookie": setCookie(req, "", 0), "Cache-Control": "no-store" })
        res.end()
        return true
      }
      if (path === INTER_URL) {
        if (method !== "GET" && method !== "HEAD") return false
        if (!(await serveFile(req, res, INTER_FILE, { cache: "public, max-age=86400" }))) {
          res.writeHead(404, { "Content-Length": 0 })
          res.end()
        }
        return true
      }
      return false
    },

    deny(req, res, result) {
      if (res.headersSent) {
        res.end()
        return
      }
      if (result?.status === 429) {
        const wait = result.retryAfter ?? 1
        const text = JSON.stringify({ error: result.error ?? `too many attempts — try again in ${wait} s`, retryAfter: wait })
        res.writeHead(429, { "Content-Type": "application/json; charset=utf-8", "Content-Length": Buffer.byteLength(text), "Cache-Control": "no-store", "Retry-After": wait })
        res.end(text)
        return
      }
      if (isHtmlNavigation(req)) {
        const raw = req.url ?? "/"
        redirect(res, `${LOGIN_URL}?next=${encodeURIComponent(safeNext(raw))}`)
        return
      }
      const text = JSON.stringify({ error: result?.error ?? "sign in required", login: LOGIN_URL })
      res.writeHead(401, { "Content-Type": "application/json; charset=utf-8", "Content-Length": Buffer.byteLength(text), "Cache-Control": "no-store" })
      res.end(text)
    },

    internalHeaders: (): Record<string, string> => (enabled ? { [HEADERS.internal]: INTERNAL_TOKEN } : {}),

    session: (_req, via) => ({ auth: enabled, via, agent: opts.agent }),
  }
}
