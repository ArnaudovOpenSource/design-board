/**
 * Browser side of the capture: one chromium, a logged-in storage state per (session, locale), one
 * fresh context per job (viewport, color scheme, reduced motion, locale/theme cookies, theme
 * localStorage before any page script), network tracking and the "settle" wait.
 */
import { chmod, mkdir } from "node:fs/promises"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { chromium, type Browser, type BrowserContext, type Page, type Request, type Response } from "playwright"
import type { ResolvedConfig } from "../shared/types"
import { sleep } from "./fsutil"

// ── in-page scripts (plain .js files: tsx helpers such as __name() must not reach the page) ──────

const inpageCache = new Map<string, string>()

/** Source of src/capture/inpage/<name>.js — a parenthesised function expression. */
export function inpage(name: "freeze" | "settle" | "scroll" | "restore" | "measure" | "census" | "shape"): string {
  let src = inpageCache.get(name)
  if (!src) {
    src = readFileSync(new URL(`./inpage/${name}.js`, import.meta.url), "utf8").trim()
    inpageCache.set(name, src)
  }
  return src
}

/** Evaluate an in-page script with one JSON argument. */
export function runInpage<T>(page: Page, name: Parameters<typeof inpage>[0], arg?: unknown): Promise<T> {
  return page.evaluate(`(${inpage(name)})(${JSON.stringify(arg ?? null)})`) as Promise<T>
}

export async function launchBrowser(): Promise<Browser> {
  // DESIGN_BOARD_BROWSER names the browser this copy may use; without it Playwright takes its own
  return chromium.launch({ executablePath: process.env.DESIGN_BOARD_BROWSER || undefined })
}

// ── network tracking ─────────────────────────────────────────────────────────────────────────────

/**
 * Counts in-flight requests (ignoring websockets / event streams: dev HMR keeps them open) and keeps
 * every response by URL so resources can be read from what the page itself received.
 */
export class NetworkTracker {
  readonly inflight = new Map<Request, number>()
  readonly responses = new Map<string, Response>()
  lastActivity = Date.now()

  constructor(page: Page) {
    page.on("request", (r) => {
      if (this.ignored(r)) return
      this.inflight.set(r, Date.now())
      this.lastActivity = Date.now()
    })
    const done = (r: Request) => {
      if (this.inflight.delete(r)) this.lastActivity = Date.now()
    }
    page.on("requestfinished", done)
    page.on("requestfailed", done)
    page.on("response", (r) => {
      this.responses.set(r.url(), r)
    })
  }

  private ignored(r: Request): boolean {
    const t = r.resourceType()
    return t === "websocket" || t === "eventsource" || t === "manifest"
  }

  /**
   * Resolves true once no request younger than `longLivedMs` is in flight and nothing started or
   * finished for `idleMs`; false after `timeoutMs`. Requests older than `longLivedMs` (long polls,
   * streams) are ignored.
   */
  async quiet(opts: { idleMs?: number; timeoutMs?: number; longLivedMs?: number } = {}): Promise<boolean> {
    const idle = opts.idleMs ?? 500
    const timeout = opts.timeoutMs ?? 20_000
    const longLived = opts.longLivedMs ?? 6_000
    const t0 = Date.now()
    while (Date.now() - t0 < timeout) {
      const now = Date.now()
      let young = 0
      for (const started of this.inflight.values()) if (now - started < longLived) young++
      if (young === 0 && now - this.lastActivity >= idle) return true
      await sleep(50)
    }
    return false
  }
}

/** Network quiet (≤ 20 s, else `load` + 1 s) → fonts → images → two frames → waitFor → extra ms. */
export async function settle(page: Page, net: NetworkTracker, opts: { ms?: number; waitFor?: string; quietTimeoutMs?: number } = {}): Promise<void> {
  const ok = await net.quiet({ timeoutMs: opts.quietTimeoutMs ?? 20_000 })
  if (!ok) {
    await page.waitForLoadState("load", { timeout: 10_000 }).catch(() => {})
    await sleep(1000)
  }
  await runInpage(page, "settle", {})
  if (opts.waitFor) await page.waitForSelector(opts.waitFor, { state: "visible", timeout: 20_000 })
  if (opts.ms && opts.ms > 0) await page.waitForTimeout(opts.ms)
  // whatever the extra wait started (lazy fetches, images) gets a short chance to finish
  if (opts.ms && opts.ms > 0) {
    await net.quiet({ timeoutMs: 5_000, idleMs: 300 })
    await runInpage(page, "settle", { imageTimeout: 4000, fontTimeout: 2000 })
  }
}

// ── contexts ─────────────────────────────────────────────────────────────────────────────────────

/** "bg" / "en-GB" become the browser locale (Accept-Language, Intl defaults); other ids are left alone. */
function browserLocale(id: string): string | undefined {
  return /^[a-z]{2,3}(-[a-z0-9]{2,8})*$/i.test(id) ? id : undefined
}

function themeInitScript(baseURL: string, entries: Record<string, string>): string {
  const origin = new URL(baseURL).origin
  return `(() => { try { if (location.origin !== ${JSON.stringify(origin)}) return; const e = ${JSON.stringify(entries)}; for (const k in e) localStorage.setItem(k, e[k]); } catch (err) {} })();`
}

export interface JobContextOptions {
  viewport: string
  theme: string
  locale: string
  storageState?: string
  /** "allow" lets the page register service workers (a Storybook workbench whose mocks run in one). Default "block". */
  serviceWorkers?: "allow" | "block"
}

export async function newCaptureContext(browser: Browser, config: ResolvedConfig, o: JobContextOptions): Promise<BrowserContext> {
  const vp = config.viewports[o.viewport]
  const th = config.themes[o.theme]
  const lc = config.locales[o.locale]
  if (!vp) throw new Error(`unknown viewport "${o.viewport}"`)
  if (!th) throw new Error(`unknown theme "${o.theme}"`)
  if (!lc) throw new Error(`unknown locale "${o.locale}"`)
  const ctx = await browser.newContext({
    viewport: { width: vp.width, height: vp.height },
    deviceScaleFactor: vp.deviceScaleFactor ?? 1,
    isMobile: vp.isMobile ?? false,
    hasTouch: vp.hasTouch ?? false,
    ...(vp.userAgent ? { userAgent: vp.userAgent } : {}),
    colorScheme: th.colorScheme,
    // frames show the UI people normally see; stability comes from the animations-disabled screenshot
    // and the freeze CSS (no animations / transitions in the frozen frame)
    reducedMotion: config.defaults.reducedMotion,
    storageState: o.storageState,
    locale: browserLocale(o.locale),
    serviceWorkers: o.serviceWorkers ?? "block",
  })
  ctx.setDefaultTimeout(30_000)
  ctx.setDefaultNavigationTimeout(60_000)
  for (const pattern of config.block ?? []) await ctx.route(pattern, (route) => route.abort())
  const cookies = [...(lc.cookies ?? []), ...(th.cookies ?? [])].map((c) => ({ name: c.name, value: c.value, url: config.baseURL }))
  if (cookies.length) await ctx.addCookies(cookies)
  if (th.localStorage && Object.keys(th.localStorage).length) await ctx.addInitScript({ content: themeInitScript(config.baseURL, th.localStorage) })
  return ctx
}

// ── sessions ─────────────────────────────────────────────────────────────────────────────────────

/** Logs in once per (session, locale) and hands out the saved storage state file. */
export class Sessions {
  private states = new Map<string, Promise<string | undefined>>()

  constructor(
    private config: ResolvedConfig,
    private browser: Browser,
    private log: (msg: string) => void,
  ) {}

  /**
   * Path of the storage state for (session, locale), or undefined for sessions without login.
   * A login that fails twice stays failed for the run (no hammering the auth backend from every job).
   */
  get(session: string, locale: string): Promise<string | undefined> {
    const key = `${session}-${locale}`
    let p = this.states.get(key)
    if (!p) {
      p = this.login(session, locale).catch(async (err) => {
        this.log(`[capture] ! ${errorMessage(err)} — retrying once`)
        return this.login(session, locale)
      })
      p.catch(() => {}) // observed by callers; avoid an unhandled rejection
      this.states.set(key, p)
    }
    return p
  }

  /** Forget a saved state that turned out to be expired: the next get() logs in again. */
  invalidate(session: string, locale: string): void {
    const key = `${session}-${locale}`
    const now = Date.now()
    if (now - (this.invalidated.get(key) ?? 0) < 30_000) return // one re-login per 30 s, whatever many jobs ask
    this.invalidated.set(key, now)
    this.states.delete(key)
  }

  private invalidated = new Map<string, number>()

  private async login(session: string, locale: string): Promise<string | undefined> {
    const spec = this.config.sessions[session]
    if (!spec) throw new Error(`unknown session "${session}"`)
    if (!spec.login) return undefined
    const lc = this.config.locales[locale]
    const t0 = Date.now()
    const ctx = await this.browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: this.config.defaults.reducedMotion, locale: browserLocale(locale), serviceWorkers: "block" })
    try {
      ctx.setDefaultTimeout(30_000)
      ctx.setDefaultNavigationTimeout(90_000)
      if (lc?.cookies?.length) await ctx.addCookies(lc.cookies.map((c) => ({ name: c.name, value: c.value, url: this.config.baseURL })))
      const page = await ctx.newPage()
      const net = new NetworkTracker(page)
      const prefix = lc?.prefix ?? ""
      await withTimeout(
        spec.login({ page, baseURL: this.config.baseURL, env: this.config.env, locale, path: (p: string) => prefix + p }),
        120_000,
        `login "${session}" (${locale}) timed out`,
      )
      await net.quiet({ timeoutMs: 10_000 })
      const dir = join(this.config.outDir, ".sessions")
      await mkdir(dir, { recursive: true })
      const file = join(dir, `${session}-${locale}.json`)
      await ctx.storageState({ path: file })
      await chmod(file, 0o600).catch(() => {})
      this.log(`[capture] login ${session} (${locale}) ${((Date.now() - t0) / 1000).toFixed(1)}s`)
      return file
    } catch (err) {
      throw new Error(`login "${session}" (${locale}) failed: ${errorMessage(err)}`)
    } finally {
      await ctx.close().catch(() => {})
    }
  }
}

export function errorMessage(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err)
  // Playwright messages carry a multi-line call log; the first line is the useful part
  return msg.split("\n")[0].slice(0, 400)
}

export async function withTimeout<T>(p: Promise<T>, ms: number, message: string, onTimeout?: () => void): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      p,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          onTimeout?.()
          reject(new Error(message))
        }, ms)
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}
