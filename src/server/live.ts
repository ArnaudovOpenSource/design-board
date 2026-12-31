/**
 * Live components (ARCHITECTURE.md, "Live components"): the project's component workbench (a Storybook
 * dev server, config `live.storybook`) served by the board server under its own origin, so live frames
 * are same-origin with the board (the inspector reads their DOM) and teammates on a shared network reach
 * the components through the board's share — the workbench itself stays on loopback.
 *
 *  - HTTP proxy, GET/HEAD only: /__loupe/live/<path> → <storybook>/<path> (the story documents), and the
 *    workbench's root-absolute module URLs (/@vite/client, /node_modules/…, /design-system/…) — known
 *    Storybook / Vite namespaces, or any path requested from a live document (Referer). Design Board's own routes
 *    always win. /@fs/ outside the project, .env files and the dev-only helpers are refused.
 *  - WebSocket relays: Vite's HMR socket ("vite-hmr" on /) and Storybook's server channel
 *    (/storybook-server-channel). Client → server messages are filtered: the HMR socket passes pings and
 *    `vite:*` custom events only; the server channel passes heartbeats only — its other events (save a
 *    story, create a story file, …) write files and never reach the workbench through the board.
 *  - The story index (/index.json + the workbench's /stories.manifest.json when it has one).
 *  - Thumbnails for zoomed-out live frames: a headless Chromium keeps one story document per page and
 *    switches stories through Storybook's channel; renders are cached under <outDir>/live/thumbs by
 *    (code version, story, viewport, theme, locale, alternatives, args). The code version changes when a
 *    file under `live.watch` changes (hot reload): open boards are told (`{ t: "live" }`) and re-request.
 */
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, watch, type FSWatcher } from "node:fs"
import { readFile, readdir, stat, unlink, writeFile } from "node:fs/promises"
import { request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http"
import { join, resolve, sep } from "node:path"
import type { Duplex } from "node:stream"
import { chromium, type Browser, type BrowserContext, type Page } from "playwright"
import sharp from "sharp"
import { WebSocket, WebSocketServer, type RawData } from "ws"
import type {
  LiveArgValue,
  LiveIndex,
  LiveServerInfo,
  LiveSize,
  LiveStory,
  LiveThumbRequest,
  LiveThumbResult,
  LiveThumbsResponse,
  ResolvedConfig,
} from "../shared/types"
import { API_URL, DATA_URL, LIVE_URL } from "../shared/types"
import { LIVE_MAX_H, LIVE_MIN, liveGlobalsParam, liveSizeKey, measureStory, stableRecord } from "../shared/live"
import type { CollabHub } from "./hub"
import { HttpError, errorText, guardWrite, readJsonBody, sendError, sendJson, writeFileAtomic } from "./http"

const RENDER_VERSION = "lv1"
const LIVE_API = `${API_URL}live/`
const MAX_ITEMS = 120
const MAX_QUEUE = 400
const RENDER_TIMEOUT = 60_000
const MAX_THUMB_FILES = 6000

/** Storybook / Vite URL namespaces that never collide with the board's own (/, /assets/, /__loupe/). */
const SB_SEGMENTS = new Set([
  "@vite",
  "@id",
  "@fs",
  "@react-refresh",
  "@vite-plugin-checker-runtime",
  "node_modules",
  "sb-preview",
  "sb-addons",
  "sb-common-assets",
  "sb-manager",
  "vite-inject-mocker-entry.js",
  "index.json",
  "stories.manifest.json",
  "mockServiceWorker.js",
])
/** Dev-only helpers of the workbench that are not needed to render (and open editors / list addresses). */
const BLOCKED_PATHS = /^\/(?:__open-in-editor|__share\.json|__storybook|storybook-server-channel)(?:[/?]|$)/

export interface LiveRuntime {
  info: LiveServerInfo
  /** Answers live routes; false = not a live URL. `appFile` says whether the board app has this path. */
  handle(req: IncomingMessage, res: ServerResponse, appFile: (pathname: string) => boolean): Promise<boolean>
  /** True when this upgrade is a live socket (the caller authenticates it, then calls upgrade). */
  wantsUpgrade(req: IncomingMessage): boolean
  upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void
  close(): Promise<void>
}

export interface LiveOptions {
  hub: () => CollabHub | null
}

// ── setup ────────────────────────────────────────────────────────────────────────────────────────

function liveInfo(config: ResolvedConfig): LiveServerInfo {
  const live = config.live!
  const firstComponents = config.pages.find((p) => p.kind === "components")?.id
  const themes = Object.fromEntries(Object.keys(config.themes).map((t) => [t, live.themes?.[t] ?? t]))
  const locales = Object.fromEntries(Object.keys(config.locales).map((l) => [l, live.locales?.[l] ?? l]))
  const viewports = live.viewports ?? Object.fromEntries(Object.entries(config.viewports).map(([k, v]) => [k, { width: v.width, height: v.height }]))
  return {
    page: {
      id: live.page?.id ?? "live",
      title: live.page?.title ?? "Components (live)",
      kind: "live",
      description: live.page?.description ?? "The workbench's components and screens, live: pick a part to switch its variants.",
    },
    after: live.page?.after ?? firstComponents,
    base: LIVE_URL,
    themes,
    locales,
    viewports,
  }
}

export function createLive(config: ResolvedConfig, opts: LiveOptions): LiveRuntime | null {
  if (!config.live?.storybook) return null
  const sb = new URL(config.live.storybook)
  const sbOrigin = sb.origin
  const info = liveInfo(config)
  const projectRoot = resolve(config.projectRoot)
  const liveDir = join(config.outDir, "live")
  const thumbsDir = join(liveDir, "thumbs")
  mkdirSync(thumbsDir, { recursive: true })
  /** segments of root-absolute workbench URLs seen so far (a module imported from a live document) */
  const learned = new Set<string>()

  // ── code version (thumbnail cache) ─────────────────────────────────────────────────────────────
  const watchDirs = (config.live.watch ?? ["design-system", ".storybook", "messages", "lib"]).map((d) => resolve(projectRoot, d)).filter((d) => existsSync(d))
  const ignored = (rel: string) => /(^|[/\\])(node_modules|\.[^/\\]+)([/\\]|$)/.test(rel)
  let version = initialVersion()
  function initialVersion(): string {
    const h = createHash("sha1")
    let newest = 0
    let count = 0
    const walk = (dir: string, depth: number) => {
      if (depth > 12) return
      let entries: import("node:fs").Dirent[]
      try {
        entries = readdirSync(dir, { withFileTypes: true })
      } catch {
        return
      }
      for (const e of entries) {
        if (e.name === "node_modules" || e.name.startsWith(".")) continue
        const p = join(dir, e.name)
        if (e.isDirectory()) walk(p, depth + 1)
        else if (e.isFile()) {
          try {
            newest = Math.max(newest, statSync(p).mtimeMs)
            count++
          } catch {
            // vanished
          }
        }
      }
    }
    for (const d of watchDirs) walk(d, 0)
    h.update(`${newest}:${count}:${config.live?.storybook}`)
    return h.digest("hex").slice(0, 12)
  }
  let bumpTimer: ReturnType<typeof setTimeout> | null = null
  let bumps = 0
  const bump = () => {
    if (bumpTimer) clearTimeout(bumpTimer)
    bumpTimer = setTimeout(() => {
      bumpTimer = null
      bumps++
      version = createHash("sha1").update(`${version}:${bumps}:${Date.now()}`).digest("hex").slice(0, 12)
      indexCache = null
      opts.hub()?.broadcast({ t: "live", version })
    }, 500)
  }
  const watchers: FSWatcher[] = []
  for (const d of watchDirs) {
    try {
      const w = watch(d, { recursive: true }, (_e, file) => {
        if (file && ignored(String(file))) return
        bump()
      })
      w.on("error", () => {})
      watchers.push(w)
    } catch {
      // recursive watch unsupported: thumbnails refresh on restart only
    }
  }

  // ── measured sizes ─────────────────────────────────────────────────────────────────────────────
  const sizesFile = join(liveDir, "sizes.json")
  let sizes: Record<string, LiveSize> = {}
  try {
    sizes = JSON.parse(readFileSync(sizesFile, "utf8")) as Record<string, LiveSize>
  } catch {
    sizes = {}
  }
  let sizesTimer: ReturnType<typeof setTimeout> | null = null
  const saveSizes = () => {
    if (sizesTimer) return
    sizesTimer = setTimeout(() => {
      sizesTimer = null
      void writeFileAtomic(sizesFile, JSON.stringify(sizes)).catch(() => {})
    }, 1500)
  }

  // ── story index ────────────────────────────────────────────────────────────────────────────────
  let indexCache: { at: number; stories: LiveStory[]; error?: string } | null = null
  const fetchJson = async <T>(path: string): Promise<T | null> => {
    const ctl = new AbortController()
    const t = setTimeout(() => ctl.abort(), 8000)
    try {
      const res = await fetch(sbOrigin + path, { signal: ctl.signal })
      if (!res.ok) return null
      return (await res.json()) as T
    } catch {
      return null
    } finally {
      clearTimeout(t)
    }
  }
  async function stories(): Promise<{ stories: LiveStory[]; error?: string }> {
    if (indexCache && Date.now() - indexCache.at < 20_000) return indexCache
    type Entry = { id: string; title: string; name: string; type?: string; importPath?: string; tags?: string[] }
    const [idx, manifest] = await Promise.all([
      fetchJson<{ entries: Record<string, Entry> }>("/index.json"),
      fetchJson<{ stories?: { id: string; viewport?: string | null; layout?: string | null }[] }>("/stories.manifest.json"),
    ])
    if (!idx) {
      const prev = indexCache?.stories ?? []
      indexCache = { at: Date.now(), stories: prev, error: `The workbench at ${sbOrigin} is not answering — start it (pnpm storybook) and reload.` }
      return indexCache
    }
    const meta = new Map((manifest?.stories ?? []).map((s) => [s.id, s]))
    const list: LiveStory[] = []
    for (const e of Object.values(idx.entries)) {
      if (e.type && e.type !== "story") continue
      const m = meta.get(e.id)
      list.push({ id: e.id, title: e.title, name: e.name, importPath: e.importPath, viewport: m?.viewport ?? null, layout: m?.layout ?? null })
    }
    indexCache = { at: Date.now(), stories: list }
    return indexCache
  }

  // ── thumbnails ─────────────────────────────────────────────────────────────────────────────────
  interface Job {
    hash: string
    req: LiveThumbRequest
    waiters: number
  }
  const queue: Job[] = []
  const running = new Map<string, Job>()
  const failed = new Map<string, { at: number; message: string }>()
  const concurrency = Math.max(1, Math.min(6, config.live.concurrency ?? 2))

  const thumbHash = (r: LiveThumbRequest) =>
    createHash("sha1")
      .update(JSON.stringify([RENDER_VERSION, version, r.story, r.viewport, r.theme, r.locale, stableRecord(r.alts), stableRecord(r.args)]))
      .digest("hex")
      .slice(0, 24)
  const metaFile = (hash: string) => join(thumbsDir, `${hash}.json`)

  async function readThumb(hash: string): Promise<LiveThumbResult | null> {
    try {
      const meta = JSON.parse(await readFile(metaFile(hash), "utf8")) as { size: LiveSize; scale: number }
      return { state: "ready", url: `${DATA_URL}live/thumbs/${hash}.png`, small: `${DATA_URL}live/thumbs/${hash}.small.webp`, size: meta.size, scale: meta.scale }
    } catch {
      return null
    }
  }

  function enqueue(hash: string, req: LiveThumbRequest): void {
    if (running.has(hash)) return
    const i = queue.findIndex((j) => j.hash === hash)
    // newest requests first: what the person looks at right now
    if (i >= 0) {
      const [j] = queue.splice(i, 1)
      queue.unshift(j!)
    } else {
      queue.unshift({ hash, req, waiters: 1 })
      if (queue.length > MAX_QUEUE) queue.length = MAX_QUEUE
    }
    pump()
  }

  function pump(): void {
    while (running.size < concurrency && queue.length) {
      const job = queue.shift()!
      running.set(job.hash, job)
      void renderJob(job)
        .catch((err: unknown) => {
          failed.set(job.hash, { at: Date.now(), message: errorText(err).slice(0, 300) })
          console.warn(`[live] ${job.req.story} (${job.req.viewport}/${job.req.theme}/${job.req.locale}): ${errorText(err).split("\n")[0]}`)
        })
        .finally(() => {
          running.delete(job.hash)
          pump()
        })
    }
  }

  // ── the render browser ─────────────────────────────────────────────────────────────────────────
  let browserP: Promise<Browser> | null = null
  const contexts = new Map<number, Promise<BrowserContext>>()
  interface Slot {
    page: Page
    dsf: number
    story: string | null
    globals: string
    busy: boolean
  }
  const slots: Slot[] = []

  // __name: tsx (esbuild keepNames) wraps named functions in __name(); functions serialized into the
  // page (measureStory) need it to exist there
  const INIT = `(() => {
    window.__name = window.__name || ((f) => f)
    window.__loupeLive = { last: null, n: 0 }
    const hook = () => {
      const ch = window.__STORYBOOK_ADDONS_CHANNEL__
      if (!ch) return setTimeout(hook, 10)
      ch.on("storyRenderPhaseChanged", (e) => {
        if (["completed", "finished", "errored", "aborted"].includes(e && e.newPhase)) window.__loupeLive.last = { story: e.storyId, phase: e.newPhase, n: ++window.__loupeLive.n }
      })
      for (const ev of ["storyErrored", "storyThrewException", "storyMissing"]) ch.on(ev, () => { window.__loupeLive.error = ev })
    }
    hook()
  })()`

  async function context(dsf: number): Promise<BrowserContext> {
    let c = contexts.get(dsf)
    if (!c) {
      c = (async () => {
        browserP ??= chromium.launch({ executablePath: process.env.DESIGN_BOARD_BROWSER || undefined })
        const b = await browserP
        const ctx = await b.newContext({ deviceScaleFactor: dsf, reducedMotion: "reduce" })
        await ctx.addInitScript(INIT)
        // the workbench only: never another host (fonts are self-hosted; MSW answers /api/*)
        await ctx.route("**/*", (route) => {
          let origin = ""
          try {
            origin = new URL(route.request().url()).origin
          } catch {
            // unparsable
          }
          return origin === sbOrigin ? route.continue() : route.abort("blockedbyclient")
        })
        return ctx
      })()
      contexts.set(dsf, c)
    }
    return c
  }

  async function acquire(dsf: number): Promise<Slot> {
    const free = slots.find((s) => !s.busy && s.dsf === dsf)
    if (free) {
      free.busy = true
      return free
    }
    // over the pool: drop an idle page of the other scale
    const idle = slots.findIndex((s) => !s.busy)
    if (slots.length >= concurrency && idle >= 0) {
      const [old] = slots.splice(idle, 1)
      await old!.page.close().catch(() => {})
    }
    const ctx = await context(dsf)
    const page = await ctx.newPage()
    const slot: Slot = { page, dsf, story: null, globals: "", busy: true }
    slots.push(slot)
    return slot
  }
  function release(slot: Slot, broken: boolean): void {
    slot.busy = false
    if (broken) {
      const i = slots.indexOf(slot)
      if (i >= 0) slots.splice(i, 1)
      void slot.page.close().catch(() => {})
    }
  }

  const vpOf = (vp: string) => info.viewports[vp] ?? info.viewports.desktop ?? Object.values(info.viewports)[0] ?? { width: 1440, height: 900 }

  async function renderJob(job: Job): Promise<void> {
    const r = job.req
    const vp = vpOf(r.viewport)
    const dsf = vp.width <= 800 ? 2 : 1
    const slot = await acquire(dsf)
    let broken = false
    try {
      const deadline = Date.now() + RENDER_TIMEOUT
      const { page } = slot
      await page.setViewportSize({ width: vp.width, height: vp.height })
      const globals = { theme: info.themes[r.theme] ?? r.theme, locale: info.locales[r.locale] ?? r.locale, motion: "off" as const, alts: r.alts ?? {} }
      const gkey = JSON.stringify(globals)
      const before = await page.evaluate(() => (window as unknown as { __loupeLive?: { n: number } }).__loupeLive?.n ?? 0).catch(() => -1)
      if (!slot.story || before < 0) {
        const url = `${sbOrigin}/iframe.html?id=${encodeURIComponent(r.story)}&viewMode=story&globals=${liveGlobalsParam(globals)}`
        await page.goto(url, { waitUntil: "load", timeout: RENDER_TIMEOUT })
      } else {
        await page.evaluate(
          ({ story, g, same, sameGlobals }) => {
            const w = window as unknown as { __STORYBOOK_ADDONS_CHANNEL__: { emit(e: string, a: unknown): void }; __loupeLive: { last: unknown; error?: string } }
            w.__loupeLive.last = null
            w.__loupeLive.error = undefined
            delete document.documentElement.dataset.storyReady
            const ch = w.__STORYBOOK_ADDONS_CHANNEL__
            if (!sameGlobals) ch.emit("updateGlobals", { globals: g })
            if (same) ch.emit("forceRemount", { storyId: story })
            else ch.emit("setCurrentStory", { storyId: story, viewMode: "story" })
          },
          { story: r.story, g: globals, same: slot.story === r.story, sameGlobals: slot.globals === gkey },
        )
      }
      slot.story = r.story
      slot.globals = gkey
      // the story rendered (or failed) …
      await page.waitForFunction(
        (story) => {
          const l = (window as unknown as { __loupeLive?: { last?: { story: string } | null; error?: string } }).__loupeLive
          return (!!l?.last && l.last.story === story) || !!l?.error || document.body.classList.contains("sb-show-errordisplay")
        },
        r.story,
        { timeout: Math.max(1000, deadline - Date.now()), polling: 50 },
      )
      const err = await page.evaluate(() => (document.body.classList.contains("sb-show-errordisplay") ? (document.querySelector("#error-message")?.textContent ?? "error") : null))
      if (err) throw new Error(`the story failed to render: ${err.slice(0, 200)}`)
      if (r.args && Object.keys(r.args).length) {
        await page.evaluate(({ story, args }) => {
          const w = window as unknown as { __STORYBOOK_ADDONS_CHANNEL__: { emit(e: string, a: unknown): void } }
          w.__STORYBOOK_ADDONS_CHANNEL__.emit("updateStoryArgs", { storyId: story, updatedArgs: args })
        }, { story: r.story, args: r.args })
        await page.waitForTimeout(500)
      }
      // … and settled (the workbench's ready signal: play done, fonts, DOM quiet); a story without the
      // signal still gets rendered after the wait
      await page.waitForFunction(() => document.documentElement.dataset.storyReady === "1", null, { timeout: Math.min(20_000, Math.max(500, deadline - Date.now())), polling: 100 }).catch(() => {})
      let m = await page.evaluate(measureStory, null)
      if (m.fit === "f") {
        const h = Math.min(LIVE_MAX_H, Math.max(vp.height, m.h))
        if (h !== vp.height) {
          await page.setViewportSize({ width: vp.width, height: h })
          await settle(page)
          const again = await page.evaluate(measureStory, null)
          const h2 = Math.min(LIVE_MAX_H, Math.max(h, again.h))
          if (h2 > h) {
            await page.setViewportSize({ width: vp.width, height: h2 })
            await settle(page)
          }
          m = { ...again, h: h2, vh: h2 }
        }
        m = { ...m, x: 0, y: 0, w: vp.width, h: m.vh, vw: vp.width }
      } else if (m.fit === "c") {
        // the box must sit inside the viewport (a tall component in a centered layout re-centres)
        for (let i = 0; i < 3 && m.y + m.h > m.vh; i++) {
          await page.setViewportSize({ width: vp.width, height: Math.min(LIVE_MAX_H, m.y + m.h + 32) })
          await settle(page)
          m = await page.evaluate(measureStory, null)
        }
        if (m.w < 1 || m.h < 1) m = { ...m, x: 0, y: 0, w: LIVE_MIN.w, h: LIVE_MIN.h }
      }
      const size: LiveSize = { w: Math.max(1, Math.round(m.w)), h: Math.max(1, Math.round(m.h)), x: Math.round(m.x), y: Math.round(m.y), vw: m.vw, vh: m.vh, fit: m.fit }
      const png = await page.screenshot({ clip: { x: size.x, y: size.y, width: size.w, height: size.h }, type: "png", timeout: Math.max(5000, deadline - Date.now()) })
      const small = await sharp(png).resize({ width: Math.min(480, size.w), withoutEnlargement: true }).webp({ quality: 78 }).toBuffer()
      await writeFileAtomic(join(thumbsDir, `${job.hash}.png`), png)
      await writeFileAtomic(join(thumbsDir, `${job.hash}.small.webp`), small)
      await writeFileAtomic(metaFile(job.hash), JSON.stringify({ size, scale: dsf, story: r.story }))
      if (!r.args && !r.alts) {
        sizes[liveSizeKey(r.story, r.viewport, r.locale)] = size
        saveSizes()
      }
      failed.delete(job.hash)
    } catch (err) {
      broken = true
      throw err
    } finally {
      release(slot, broken)
    }
  }

  async function settle(page: Page): Promise<void> {
    await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 250)))))
  }

  async function pruneThumbs(): Promise<void> {
    try {
      const names = (await readdir(thumbsDir)).filter((n) => n.endsWith(".json"))
      if (names.length <= MAX_THUMB_FILES) return
      const withTime = await Promise.all(names.map(async (n) => ({ n, t: (await stat(join(thumbsDir, n)).catch(() => null))?.mtimeMs ?? 0 })))
      withTime.sort((a, b) => a.t - b.t)
      for (const { n } of withTime.slice(0, names.length - Math.floor(MAX_THUMB_FILES * 0.7))) {
        const base = n.slice(0, -5)
        for (const f of [`${base}.json`, `${base}.png`, `${base}.small.webp`]) await unlink(join(thumbsDir, f)).catch(() => {})
      }
    } catch {
      // best effort
    }
  }
  void pruneThumbs()

  function cleanReq(v: unknown): LiveThumbRequest | null {
    if (!v || typeof v !== "object") return null
    const o = v as Record<string, unknown>
    const id = /^[A-Za-z0-9_.:~-]{1,200}$/
    if (typeof o.story !== "string" || !id.test(o.story)) return null
    if (typeof o.viewport !== "string" || !(o.viewport in info.viewports)) return null
    if (typeof o.theme !== "string" || !(o.theme in info.themes)) return null
    if (typeof o.locale !== "string" || !(o.locale in info.locales)) return null
    const out: LiveThumbRequest = { story: o.story, viewport: o.viewport, theme: o.theme, locale: o.locale }
    if (o.alts && typeof o.alts === "object") {
      const alts: Record<string, string> = {}
      for (const [k, x] of Object.entries(o.alts as Record<string, unknown>)) if (/^[A-Za-z0-9_-]{1,80}$/.test(k) && typeof x === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(x) && x !== "current") alts[k] = x
      if (Object.keys(alts).length) out.alts = alts
    }
    if (o.args && typeof o.args === "object") {
      const args: Record<string, LiveArgValue> = {}
      for (const [k, x] of Object.entries(o.args as Record<string, unknown>)) {
        if (!/^[A-Za-z0-9_$-]{1,80}$/.test(k)) continue
        if (x === null || typeof x === "boolean" || (typeof x === "number" && Number.isFinite(x))) args[k] = x as LiveArgValue
        else if (typeof x === "string") args[k] = x.slice(0, 2000)
      }
      if (Object.keys(args).length) out.args = args
    }
    return out
  }

  // ── HTTP proxy ─────────────────────────────────────────────────────────────────────────────────

  /** The workbench path for a request, or null when it is not one. */
  function upstreamPath(req: IncomingMessage, appFile: (p: string) => boolean): string | null {
    const raw = req.url ?? "/"
    if (raw.startsWith(LIVE_URL)) return "/" + raw.slice(LIVE_URL.length)
    if (raw === LIVE_URL.slice(0, -1)) return "/"
    const pathname = raw.split("?")[0]!
    if (pathname === "/" || pathname.startsWith("/__loupe/") || pathname === "/__loupe" || appFile(pathname)) return null
    const seg = decodeSafe(pathname.split("/")[1] ?? "")
    if (SB_SEGMENTS.has(seg) || learned.has(seg)) return raw
    // anything a live document (or a module it loaded) asks for
    const ref = req.headers.referer
    if (ref) {
      try {
        const u = new URL(ref)
        if (u.host === req.headers.host) {
          const rseg = decodeSafe(u.pathname.split("/")[1] ?? "")
          if (u.pathname.startsWith(LIVE_URL) || SB_SEGMENTS.has(rseg) || learned.has(rseg)) {
            if (seg) learned.add(seg)
            return raw
          }
        }
      } catch {
        // bad referer
      }
    }
    return null
  }

  function refused(path: string): string | null {
    const pathname = decodeSafe(path.split("?")[0]!)
    if (BLOCKED_PATHS.test(pathname)) return "not available through the board"
    if (/(^|\/)\.env/.test(pathname) || /(^|\/)\.git(\/|$)/.test(pathname)) return "not served"
    if (pathname.startsWith("/@fs/")) {
      const abs = resolve(pathname.slice("/@fs".length))
      if (!(abs + sep).startsWith(projectRoot + sep)) return "outside the project"
    }
    if (pathname.includes("\0")) return "bad path"
    return null
  }

  async function proxy(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
    const method = (req.method ?? "GET").toUpperCase()
    if (method !== "GET" && method !== "HEAD") return sendError(res, 405, "the workbench is read-only through the board")
    const why = refused(path)
    if (why) return sendError(res, 403, `live: ${why}`)
    const headers: Record<string, string> = {}
    for (const [k, v] of Object.entries(req.headers)) {
      if (v === undefined) continue
      const key = k.toLowerCase()
      // never hand the board's cookies / auth to the workbench
      if (["host", "cookie", "authorization", "origin", "referer", "connection", "upgrade", "x-loupe-password", "x-loupe-internal", "x-loupe-client"].includes(key)) continue
      headers[key] = Array.isArray(v) ? v.join(", ") : v
    }
    headers.host = sb.host
    // Vite's client pins the HMR socket to the workbench's own port: point it back at this origin
    const rewriteClient = path.split("?")[0] === "/@vite/client"
    if (rewriteClient) delete headers["accept-encoding"]
    await new Promise<void>((done) => {
      const up = httpRequest({ protocol: sb.protocol, hostname: sb.hostname, port: sb.port || 80, method, path, headers, timeout: 60_000 }, (ur) => {
        const out: Record<string, string | string[]> = {}
        for (const [k, v] of Object.entries(ur.headers)) {
          if (v === undefined) continue
          const key = k.toLowerCase()
          if (key === "set-cookie" || key === "connection" || key === "keep-alive" || key === "transfer-encoding") continue
          out[key] = v
        }
        if (rewriteClient && (ur.statusCode ?? 0) === 200) {
          const chunks: Buffer[] = []
          ur.on("data", (c: Buffer) => chunks.push(c))
          ur.on("end", () => {
            const text = Buffer.concat(chunks)
              .toString("utf8")
              .replace(/const hmrPort = [^;]+;/, "const hmrPort = null;")
              .replace(/const directSocketHost = [^;]+;/, 'const directSocketHost = importMetaUrl.host + "/";')
            for (const k of ["content-length", "etag", "last-modified", "content-encoding"]) delete out[k]
            out["cache-control"] = "no-cache"
            res.writeHead(200, { ...out, "content-length": Buffer.byteLength(text) })
            res.end(method === "HEAD" ? undefined : text)
            done()
          })
          ur.on("error", () => {
            res.destroy()
            done()
          })
          return
        }
        // the service worker (MSW) lives under /__loupe/live/ and controls only the live documents
        res.writeHead(ur.statusCode ?? 502, out)
        ur.pipe(res)
        ur.on("end", done)
        ur.on("error", () => {
          res.destroy()
          done()
        })
      })
      up.on("timeout", () => up.destroy(new Error("timeout")))
      up.on("error", (err) => {
        if (!res.headersSent) sendError(res, 502, `live: the workbench at ${sbOrigin} is not answering (${errorText(err)})`)
        else res.destroy()
        done()
      })
      req.on("close", () => {
        if (!res.writableEnded) up.destroy()
      })
      up.end()
    })
  }

  // ── WebSocket relays ───────────────────────────────────────────────────────────────────────────

  const wss = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 4 * 1024 * 1024, handleProtocols: (protocols) => [...protocols][0] ?? false })
  const sockets = new Set<WebSocket>()

  const isHmr = (req: IncomingMessage) => /\bvite-(hmr|ping)\b/.test(String(req.headers["sec-websocket-protocol"] ?? ""))
  const isChannel = (req: IncomingMessage) => (req.url ?? "").split("?")[0] === "/storybook-server-channel"

  /** Client → workbench messages that may pass. */
  function allowUp(kind: "hmr" | "channel", data: RawData): boolean {
    let msg: { type?: unknown; event?: unknown } | null = null
    try {
      msg = JSON.parse(data.toString()) as { type?: unknown; event?: unknown }
    } catch {
      return false
    }
    if (!msg || typeof msg !== "object") return false
    if (kind === "channel") return msg.type === "pong" || msg.type === "ping"
    if (msg.type === "ping") return true
    return msg.type === "custom" && typeof msg.event === "string" && msg.event.startsWith("vite:")
  }

  function relay(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    const kind: "hmr" | "channel" = isChannel(req) ? "channel" : "hmr"
    const raw = req.url ?? "/"
    const path = raw.startsWith(LIVE_URL) ? "/" + raw.slice(LIVE_URL.length) : raw
    const protocols = String(req.headers["sec-websocket-protocol"] ?? "")
      .split(",")
      .map((p) => p.trim())
      .filter(Boolean)
    const target = `${sb.protocol === "https:" ? "wss" : "ws"}://${sb.host}${path}`
    const up = new WebSocket(target, protocols, { headers: { origin: sbOrigin }, perMessageDeflate: false })
    let client: WebSocket | null = null
    const pending: { data: RawData; binary: boolean }[] = []
    up.on("open", () => {
      wss.handleUpgrade(req, socket, head, (ws) => {
        client = ws
        sockets.add(ws)
        ws.on("message", (data, binary) => {
          if (allowUp(kind, data) && up.readyState === WebSocket.OPEN) up.send(data, { binary })
        })
        ws.on("close", () => {
          sockets.delete(ws)
          up.close()
        })
        ws.on("error", () => up.close())
        for (const p of pending.splice(0)) ws.send(p.data, { binary: p.binary })
      })
    })
    up.on("message", (data, binary) => {
      if (client?.readyState === WebSocket.OPEN) client.send(data, { binary })
      else pending.push({ data, binary })
    })
    up.on("close", () => {
      if (client && client.readyState === WebSocket.OPEN) client.close()
      else if (!client) socket.destroy()
    })
    up.on("error", () => {
      if (client) client.close()
      else {
        if (socket.writable) socket.write("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\nContent-Length: 0\r\n\r\n")
        socket.destroy()
      }
    })
  }

  // ── routes ─────────────────────────────────────────────────────────────────────────────────────

  return {
    info,

    async handle(req, res, appFile) {
      const raw = req.url ?? "/"
      if (raw.startsWith(LIVE_API)) {
        try {
          const route = raw.slice(LIVE_API.length).split("?")[0]!.replace(/\/+$/, "")
          const method = (req.method ?? "GET").toUpperCase()
          if (route === "index") {
            if (method !== "GET") throw new HttpError(405, "use GET")
            const st = await stories()
            const body: LiveIndex = { version, stories: st.stories, sizes, ...(st.error ? { error: st.error } : {}) }
            sendJson(res, 200, body, { "Cache-Control": "no-store" })
            return true
          }
          if (route === "thumbs") {
            if (method !== "POST") throw new HttpError(405, "use POST")
            guardWrite(req, "json")
            const body = await readJsonBody<{ items?: unknown[] }>(req, 256 * 1024)
            const items = Array.isArray(body?.items) ? body.items.slice(0, MAX_ITEMS) : []
            const results: LiveThumbResult[] = []
            for (const it of items) {
              const r = cleanReq(it)
              if (!r) {
                results.push({ state: "error", message: "bad request" })
                continue
              }
              const hash = thumbHash(r)
              const ready = await readThumb(hash)
              if (ready) {
                results.push(ready)
                continue
              }
              const f = failed.get(hash)
              if (f && Date.now() - f.at < 60_000) {
                results.push({ state: "error", message: f.message })
                continue
              }
              enqueue(hash, r)
              results.push({ state: "pending" })
            }
            const out: LiveThumbsResponse = { version, results }
            sendJson(res, 200, out, { "Cache-Control": "no-store" })
            return true
          }
          throw new HttpError(404, "not found")
        } catch (err) {
          if (err instanceof HttpError) sendError(res, err.status, err.message)
          else sendError(res, 500, errorText(err))
          return true
        }
      }
      const path = upstreamPath(req, appFile)
      if (path === null) return false
      await proxy(req, res, path)
      return true
    },

    wantsUpgrade(req) {
      const raw = req.url ?? "/"
      if (raw.startsWith("/__loupe/") && !raw.startsWith(LIVE_URL)) return false
      return isHmr(req) || isChannel(req) || raw.startsWith(LIVE_URL)
    },

    upgrade(req, socket, head) {
      socket.on("error", () => socket.destroy())
      relay(req, socket, head)
    },

    async close() {
      for (const w of watchers) w.close()
      if (bumpTimer) clearTimeout(bumpTimer)
      for (const s of sockets) s.terminate()
      wss.close()
      queue.length = 0
      const b = browserP
      browserP = null
      contexts.clear()
      if (b) await (await b).close().catch(() => {})
      if (sizesTimer) {
        clearTimeout(sizesTimer)
        await writeFile(sizesFile, JSON.stringify(sizes)).catch(() => {})
      }
    },
  }
}

function decodeSafe(s: string): string {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}
