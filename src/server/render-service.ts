/**
 * Server-side re-render of a frame or proposal with extra CSS (token overrides) → PNG, cached by
 * content hash in outDir/renders/<sha1>.png.
 *
 * One headless chromium, launched on first use and shared by every request; at most two renders run
 * at once (a page pool of 2, one browser context per mobile/desktop emulation kind). A page loads the
 * frame from the serving Design Board server itself (same URL shape as the board, so assets resolve), sized
 * to the frame (width × height, like the capture render pass), restores the recorded scroll offsets,
 * injects the CSS as <style id="loupe-token-overrides">, waits for fonts and images and screenshots
 * the viewport; sharp scales it to the requested width.
 */
import { createHash } from "node:crypto"
import { existsSync, readFileSync, statSync } from "node:fs"
import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises"
import { join, resolve, sep } from "node:path"
import { chromium, type Browser, type BrowserContext, type Page } from "playwright"
import sharp from "sharp"
import type { BoardDoc, FrameMeta, Manifest, Rect, RenderRequest, ResolvedConfig, ViewportSpec } from "../shared/types"
import { DATA_URL, PROPOSALS_URL } from "../shared/types"
import { allFrames, readExtras } from "../versions/extras"
import { runInpage } from "../capture/browser"

/** Bump when the render procedure changes so stale cache entries are not reused. */
const RENDER_VERSION = "r1"
const MAX_CONCURRENT = 2
/** renders waiting for a page beyond this are refused (429) */
const MAX_QUEUE = 24
const MAX_CSS = 512 * 1024
const MAX_CACHE_FILES = 800

let browserP: Promise<Browser> | null = null
const contexts = new Map<string, Promise<BrowserContext>>()
const idle = new Map<string, Page[]>()
const inflight = new Map<string, Promise<Buffer>>()
let running = 0
const queue: (() => void)[] = []
let writes = 0

// ── sign-in for the render browser (collab, server agent) ────────────────────────────────────────
// Behind a password the frames are gated like everything else: the render browser sends the server's
// internal token (X-Loupe-Internal). Only to the serving Design Board server's own origin — a frozen frame may
// still reference a third-party asset URL, which must never see the token.

let accessHeaders: Record<string, string> = {}
const ownOrigins = new Set<string>()

/** Headers that authenticate the render browser with this server ({} = no password, nothing to send). */
export function setRenderAccess(headers: Record<string, string>): void {
  const next = { ...headers }
  if (JSON.stringify(next) === JSON.stringify(accessHeaders)) return
  accessHeaders = next
  // contexts made before carry the old routing: start over with fresh ones
  const old = [...contexts.values()]
  contexts.clear()
  idle.clear()
  for (const c of old) void c.then((ctx) => ctx.close()).catch(() => {})
}

/**
 * The render browser runs on the owner's Mac and renders documents anyone on a shared network may
 * write (proposals, token CSS): it fetches from the serving Design Board server only. Every other origin —
 * loopback services, the LAN, the internet — is aborted, so a `url()` or `<img>` can never make this
 * Mac request it (SSRF) or paint its answer into the PNG. data:/blob: URLs never reach the router.
 */
async function routeAccess(ctx: BrowserContext): Promise<void> {
  const auth = Object.keys(accessHeaders).length > 0
  await ctx.route("**/*", (route) => {
    let origin = ""
    try {
      origin = new URL(route.request().url()).origin
    } catch {
      // unparsable: not ours
    }
    if (!ownOrigins.has(origin)) return route.abort("blockedbyclient")
    return auth ? route.continue({ headers: { ...route.request().headers(), ...accessHeaders } }) : route.continue()
  })
}

// ── small caches (manifest / board doc by mtime) ─────────────────────────────────────────────────

const jsonCache = new Map<string, { mtimeMs: number; data: unknown }>()
function readJsonCached<T>(file: string): T | null {
  if (!existsSync(file)) return null
  const st = statSync(file)
  const hit = jsonCache.get(file)
  if (hit && hit.mtimeMs === st.mtimeMs) return hit.data as T
  const data = JSON.parse(readFileSync(file, "utf8")) as T
  jsonCache.set(file, { mtimeMs: st.mtimeMs, data })
  return data
}

function insideDir(dir: string, file: string): boolean {
  const d = resolve(dir) + sep
  return resolve(file).startsWith(d)
}

interface Target {
  file: string
  url: string
  frame: FrameMeta
  manifest: Manifest
  isProposal: boolean
  /** layout width and emulation (another width of a drawing than its source frame's) */
  width: number
  vp: ViewportSpec | undefined
}

function locate(config: ResolvedConfig, req: RenderRequest, origin: string): Target {
  if (!!req.frame === !!req.proposal) throw new RenderError(400, "render: pass exactly one of frame / proposal")
  const captured = readJsonCached<Manifest>(join(config.outDir, "manifest.json"))
  const manifest = captured && { ...captured, frames: allFrames(captured, readExtras(config.outDir)) }
  if (!manifest) throw new RenderError(404, "render: no manifest.json — run design-board capture first")
  const base = origin.replace(/\/$/, "")
  if (req.frame) {
    const frame = manifest.frames.find((f) => f.id === req.frame)
    if (!frame) throw new RenderError(404, `render: unknown frame ${req.frame}`)
    const file = join(config.outDir, frame.html)
    if (!insideDir(config.outDir, file) || !existsSync(file)) throw new RenderError(404, `render: frame file missing for ${frame.id}`)
    return { file, url: base + DATA_URL + frame.html.split("/").map(encodeURIComponent).join("/"), frame, manifest, isProposal: false, width: frame.width, vp: manifest.viewports[frame.viewport] }
  }
  const id = req.proposal!
  if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new RenderError(400, "render: bad proposal id")
  const board = readJsonCached<BoardDoc>(config.boardFile)
  const entry = board?.proposals?.find((p) => p.id === id)
  const fileName = entry?.file && /^[A-Za-z0-9_.-]+$/.test(entry.file) ? entry.file : `${id}.html`
  const file = join(config.proposalsDir, fileName)
  if (!insideDir(config.proposalsDir, file) || !existsSync(file)) throw new RenderError(404, `render: proposal file missing for ${id}`)
  let source = entry?.source
  if (!source) {
    const head = readFileSync(file, "utf8").slice(0, 4000)
    source = /data-loupe-frame="([^"]+)"/.exec(head)?.[1]
  }
  const frame = manifest.frames.find((f) => f.id === source)
  if (!frame) throw new RenderError(404, `render: source frame of proposal ${id} not found`)
  const at = typeof req.at === "number" && req.at >= 120 && req.at <= 3840 ? Math.round(req.at) : frame.width
  const sized = at === frame.width ? undefined : manifest.frames.find((f) => f.id === entry?.sizes?.find((s) => s.w === at)?.frame)
  const own = sized ?? frame
  return { file, url: base + PROPOSALS_URL + encodeURIComponent(fileName), frame: own, manifest, isProposal: true, width: at, vp: manifest.viewports[own.viewport] }
}

export class RenderError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

// ── browser / page pool ──────────────────────────────────────────────────────────────────────────

async function getBrowser(): Promise<Browser> {
  if (!browserP) {
    browserP = chromium.launch({ executablePath: process.env.DESIGN_BOARD_BROWSER || undefined }).catch((err) => {
      browserP = null
      throw err
    })
    const b = await browserP
    b.on("disconnected", () => {
      browserP = null
      contexts.clear()
      idle.clear()
    })
  }
  return browserP
}

function contextKey(vp: { isMobile?: boolean; hasTouch?: boolean } | undefined): string {
  return `${vp?.isMobile ? "m" : "d"}${vp?.hasTouch ? "t" : ""}`
}

async function getPage(kind: string, vp: { isMobile?: boolean; hasTouch?: boolean } | undefined): Promise<Page> {
  const pool = idle.get(kind)
  while (pool?.length) {
    const p = pool.pop()!
    if (!p.isClosed()) return p
  }
  let ctxP = contexts.get(kind)
  if (!ctxP) {
    ctxP = getBrowser().then(async (b) => {
      const ctx = await b.newContext({
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor: 1,
        isMobile: vp?.isMobile ?? false,
        hasTouch: vp?.hasTouch ?? false,
        reducedMotion: "reduce",
        serviceWorkers: "block",
      })
      await routeAccess(ctx)
      return ctx
    })
    contexts.set(kind, ctxP)
    ctxP.catch(() => contexts.delete(kind))
  }
  const ctx = await ctxP
  const page = await ctx.newPage()
  page.setDefaultTimeout(30_000)
  return page
}

function releasePage(kind: string, page: Page, healthy: boolean): void {
  if (!healthy || page.isClosed()) {
    page.close().catch(() => {})
    return
  }
  const pool = idle.get(kind) ?? []
  if (pool.length >= MAX_CONCURRENT) page.close().catch(() => {})
  else {
    pool.push(page)
    idle.set(kind, pool)
  }
}

async function acquire(): Promise<void> {
  if (running < MAX_CONCURRENT) {
    running++
    return
  }
  await new Promise<void>((r) => queue.push(r))
  running++
}

function release(): void {
  running--
  queue.shift()?.()
}

// ── render ───────────────────────────────────────────────────────────────────────────────────────

const INJECT = `(function (css) {
  var s = document.getElementById("loupe-token-overrides");
  if (!s) { s = document.createElement("style"); s.id = "loupe-token-overrides"; (document.head || document.documentElement).appendChild(s); }
  s.textContent = css;
  return true;
})`

interface RestoreResult {
  fontsOk: boolean
  imagesOk: boolean
  scrollHeight: number
}

export async function renderFrame(config: ResolvedConfig, req: RenderRequest, serverOrigin: string, opts: { gone?: () => boolean } = {}): Promise<Buffer> {
  try {
    ownOrigins.add(new URL(serverOrigin).origin)
  } catch {
    // locate() reports a bad origin below
  }
  const t = locate(config, req, serverOrigin)
  const css = typeof req.css === "string" ? req.css : ""
  if (css.length > MAX_CSS) throw new RenderError(413, "render: css too large")
  const width = t.width
  // never upscale: a 1x screenshot only gets blurrier and bigger
  const outWidth = Math.max(16, Math.min(width, Math.round(req.width && req.width > 0 ? req.width : width)))
  const st = await stat(t.file)
  // comments (a set's name, say) change nothing visible: they must not invalidate the cache
  const cssKey = css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\s+/g, " ").trim()
  const key = createHash("sha1")
    .update([RENDER_VERSION, t.file, String(st.mtimeMs), String(st.size), String(outWidth), cssKey, String(width)].join("\u0000"))
    .digest("hex")
  const dir = join(config.outDir, "renders")
  const cached = join(dir, `${key}.png`)
  if (existsSync(cached)) return readFile(cached)
  const pending = inflight.get(key)
  if (pending) return pending
  // renders wait for one of two pages: a long line only delays everybody's previews
  if (queue.length >= MAX_QUEUE) throw new RenderError(429, "render: busy — too many renders waiting, try again shortly")

  const job = (async () => {
    await acquire()
    try {
      // the board that asked moved on (a newer token value aborted this request): skip the work
      if (opts.gone?.()) throw new RenderError(499, "render: the request was cancelled")
      const png = await renderOnce(t, css, config.defaults.maxFrameHeight)
      const out = outWidth === width ? png : await sharp(png).resize({ width: outWidth }).png().toBuffer()
      await mkdir(dir, { recursive: true })
      const tmp = `${cached}.${process.pid}.${Date.now()}.tmp`
      await writeFile(tmp, out)
      await rename(tmp, cached)
      if (++writes % 40 === 0) void pruneCache(dir)
      return out
    } finally {
      release()
    }
  })()
  inflight.set(key, job)
  try {
    return await job
  } finally {
    inflight.delete(key)
  }
}

async function renderOnce(t: Target, css: string, maxHeight: number): Promise<Buffer> {
  const vp = t.vp
  const kind = contextKey(vp)
  const page = await getPage(kind, vp)
  let healthy = false
  try {
    const width = t.width
    let height = Math.max(1, Math.min(t.frame.height, maxHeight))
    await page.setViewportSize({ width, height })
    await page.emulateMedia({ colorScheme: t.manifest.themes[t.frame.theme]?.colorScheme ?? "light", reducedMotion: "reduce" })
    await page.goto(t.url, { waitUntil: "load", timeout: 45_000 })
    if (css) await page.evaluate(`(${INJECT})(${JSON.stringify(css)})`)
    let rs = await runInpage<RestoreResult>(page, "restore", { fontTimeout: 6000, imageTimeout: 8000 })
    // an edited full-page proposal may have grown or shrunk
    if (t.isProposal && t.frame.fullPage && rs.scrollHeight && Math.abs(rs.scrollHeight - height) > 1) {
      height = Math.max(t.frame.viewportHeight, Math.min(rs.scrollHeight, maxHeight))
      await page.setViewportSize({ width, height })
      rs = await runInpage<RestoreResult>(page, "restore", { fontTimeout: 2000, imageTimeout: 4000 })
    }
    const png = await page.screenshot({ animations: "disabled", caret: "hide", scale: "css", timeout: 30_000 })
    healthy = true
    return png
  } finally {
    // leave the page blank so a heavy frame does not keep running timers/memory between renders
    if (healthy) await page.goto("about:blank").catch(() => (healthy = false))
    releasePage(kind, page, healthy)
  }
}

// ── one element, read ────────────────────────────────────────────────────────

export interface Inspected {
  rect: Rect
  tag?: string
  text?: string
  html?: string
  component?: string
  styles?: Record<string, string>
  png?: Buffer
}

const STYLE_NAMES = [
  "display", "position", "top", "right", "bottom", "left", "z-index", "flex-direction", "flex-wrap", "flex-grow", "flex-shrink", "flex-basis", "justify-content", "align-items", "align-self", "gap", "grid-template-columns", "grid-template-rows", "grid-column", "grid-row",
  "width", "height", "min-width", "max-width", "min-height", "max-height", "aspect-ratio", "margin", "padding", "box-sizing", "overflow",
  "color", "background-color", "background-image", "background-size", "background-position", "border", "border-top", "border-right", "border-bottom", "border-left", "border-radius", "outline", "box-shadow", "opacity", "filter", "backdrop-filter", "mix-blend-mode",
  "font-family", "font-size", "font-weight", "font-style", "line-height", "letter-spacing", "text-align", "text-transform", "text-decoration-line", "white-space", "font-feature-settings", "font-variant-numeric",
  "transform", "transition", "animation-name", "object-fit", "fill", "stroke", "stroke-width", "cursor",
]

const READ = `(({ el, names, html }) => {
  const n = el ? document.querySelector('[data-loupe-id="' + CSS.escape(el) + '"]') : document.body
  if (!n) return null
  const cs = getComputedStyle(n)
  // what a plain element of the same kind has says nothing about this one
  const plain = document.createElementNS(n.namespaceURI, n.localName)
  document.body.appendChild(plain)
  const ps = getComputedStyle(plain)
  const styles = {}
  const keep = new Set(["display", "width", "height", "color", "font-family", "font-size", "font-weight", "line-height"])
  for (const k of names) {
    const v = cs.getPropertyValue(k)
    if (v && (keep.has(k) || v !== ps.getPropertyValue(k))) styles[k] = v
  }
  plain.remove()
  if (styles.border) for (const s of ["top", "right", "bottom", "left"]) delete styles["border-" + s]
  const r = n.getBoundingClientRect()
  const host = n.closest("[data-loupe-inst],[data-slot]")
  let out = ""
  if (html) {
    const c = n.cloneNode(true)
    for (const x of [c, ...c.querySelectorAll("*")]) for (const a of [...x.attributes]) if (a.name.startsWith("data-loupe")) x.removeAttribute(a.name)
    c.querySelectorAll("#loupe-token-overrides").forEach((x) => x.remove())
    out = c.outerHTML
  }
  return { rect: { x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height }, tag: n.localName, text: (n.innerText || n.textContent || "").trim().slice(0, 2000), html: out, component: (host && (host.getAttribute("data-slot") || "")) || "", styles }
})`

/** An element (or a whole frame) of a captured frame or of a proposal as it is saved now: its place, HTML
 *  and computed styles, or its picture. */
export async function inspectFrame(config: ResolvedConfig, req: { frame?: string; proposal?: string; at?: number; el?: string; rect?: Rect }, serverOrigin: string, opts: { picture?: boolean }): Promise<Inspected> {
  ownOrigins.add(new URL(serverOrigin).origin)
  const t = locate(config, req, serverOrigin)
  const kind = contextKey(t.vp)
  await acquire()
  try {
    const page = await getPage(kind, t.vp)
    let healthy = false
    try {
      await page.setViewportSize({ width: t.width, height: Math.max(1, Math.min(t.frame.height, config.defaults.maxFrameHeight)) })
      await page.emulateMedia({ colorScheme: t.manifest.themes[t.frame.theme]?.colorScheme ?? "light", reducedMotion: "reduce" })
      await page.goto(t.url, { waitUntil: "load", timeout: 45_000 })
      await runInpage<RestoreResult>(page, "restore", { fontTimeout: 6000, imageTimeout: 8000 })
      const got = (await page.evaluate(`(${READ})(${JSON.stringify({ el: req.el ?? null, names: STYLE_NAMES, html: !opts.picture })})`)) as Inspected | null
      if (!got) throw new RenderError(404, "the element is not in the frame any more")
      if (!req.el) got.rect = req.rect ?? { x: 0, y: 0, w: t.width, h: Math.max(t.frame.height, got.rect.h) }
      if (opts.picture) {
        const r = got.rect
        const x = Math.max(0, Math.floor(r.x))
        const y = Math.max(0, Math.floor(r.y))
        const clip = { x, y, width: Math.max(1, Math.min(Math.ceil(r.x + r.w), t.width) - x), height: Math.max(1, Math.min(Math.ceil(r.h), 8000)) }
        got.png = await page.screenshot({ animations: "disabled", caret: "hide", scale: "css", clip, fullPage: true, timeout: 30_000 })
      }
      if (!got.component) delete got.component
      healthy = true
      return got
    } finally {
      if (healthy) await page.goto("about:blank").catch(() => (healthy = false))
      releasePage(kind, page, healthy)
    }
  } finally {
    release()
  }
}

async function pruneCache(dir: string): Promise<void> {
  try {
    const names = (await readdir(dir)).filter((n) => n.endsWith(".png"))
    if (names.length <= MAX_CACHE_FILES) return
    const withTime = await Promise.all(
      names.map(async (n) => {
        try {
          return { n, t: (await stat(join(dir, n))).mtimeMs }
        } catch {
          return { n, t: 0 }
        }
      }),
    )
    withTime.sort((a, b) => a.t - b.t)
    for (const { n } of withTime.slice(0, names.length - MAX_CACHE_FILES)) await unlink(join(dir, n)).catch(() => {})
  } catch {
    // best effort
  }
}

export async function closeRenderer(): Promise<void> {
  const b = browserP
  browserP = null
  contexts.clear()
  idle.clear()
  if (b) await (await b.catch(() => null))?.close().catch(() => {})
}
