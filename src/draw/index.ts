/**
 * Frames made on the board, without a page of a running app behind them:
 *  - a drawing: HTML and CSS an agent wrote, one document shown at one or more widths. The document is an
 *    editable proposal (the panel, undo, autosave and conflicts of proposals apply as they are); every width
 *    keeps the frame it began as in extras.json, which gives it a size, a thumbnail and measurements.
 *  - a reference: any page frozen by its address, through the same pipeline as a captured screen.
 */
import { mkdir, readFile, unlink } from "node:fs/promises"
import { existsSync } from "node:fs"
import { join } from "node:path"
import type { Browser, Page } from "playwright"
import { launchBrowser, NetworkTracker } from "../capture/browser"
import { writeAtomic } from "../capture/fsutil"
import { freezeAddress } from "../capture/index"
import { renderPass } from "../capture/render"
import { AssetStore, type FetchContext } from "../capture/resources"
import { startStaticServer } from "../capture/static-server"
import { newId, slug } from "../shared/ids"
import type { DrawnSize, FrameMeta, FrameOrigin, ResolvedConfig, ViewportSpec } from "../shared/types"
import { sanitizeProposalHtml } from "../server/proposal-store"
import { mutateExtras, readExtras } from "../versions/extras"

export const PHONE_BELOW = 768
export const DEFAULT_WIDTHS = [1440, 390]
/** the target of every drawn frame (no config target can be called so) */
export const DRAWN_TARGET = "~drawn"

/** The viewport of the config nearest to a width: how the frame is emulated and what it is called. */
export function viewportFor(config: Pick<ResolvedConfig, "viewports">, width: number): string {
  const all = Object.entries(config.viewports)
  const phone = width < PHONE_BELOW
  const same = all.filter(([, v]) => v.width < PHONE_BELOW === phone)
  const [id] = (same.length ? same : all).sort((a, b) => Math.abs(a[1].width - width) - Math.abs(b[1].width - width))[0]
  return id
}

export function cleanWidths(raw: unknown): number[] {
  const list = (Array.isArray(raw) ? raw : DEFAULT_WIDTHS).map((w) => Math.round(Number(w))).filter((w) => w >= 120 && w <= 3840)
  if (!list.length) throw new Error("widths are numbers from 120 to 3840, for example 1440,390")
  return [...new Set(list)].slice(0, 6).sort((a, b) => b - a)
}

// ── drawings ─────────────────────────────────────────────────────────────────

/** `vh` in a frame as tall as its page would grow with it: it is a share of the screen the width stands for. */
export function pinHeights(css: string): string {
  return css.replace(/(-?\d*\.?\d+)[dsl]?vh\b/gi, (_, n: string) => `calc(${n} * var(--screen-vh, 9px))`)
}

const VH = `<style data-loupe-vh="">:root{--screen-vh:9px}@media (max-width:${PHONE_BELOW - 1}px){:root{--screen-vh:8.44px}}</style>`

/** The language of a piece that does not say it: Bulgarian when most of its letters are Cyrillic. */
export function languageOf(html: string): "bg" | "en" {
  const text = html.replace(/<(style|script|svg)\b[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]*>/g, " ")
  return (text.match(/[а-яѝ]/gi)?.length ?? 0) > (text.match(/[a-z]/gi)?.length ?? 0) ? "bg" : "en"
}

/** Names used as var(--name) that no rule gives a value and that have no value to fall back on. */
export function withoutValue(html: string): string[] {
  const given = new Set([...html.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]))
  const asked = [...html.matchAll(/var\(\s*(--[\w-]+)\s*\)/g)].map((m) => m[1])
  return [...new Set(asked)].filter((n) => !given.has(n))
}

/** A complete document out of a fragment or a page, the brand's values first and the extra CSS last. */
export function wholeDocument(html: string, opts: { css?: string; brand?: string; title: string }): string {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;")
  const style = (attr: string, css: string) => `<style ${attr}>${css.replace(/<\/(style)/gi, "<\\/$1")}</style>`
  const first = VH + (opts.brand ? style('data-brand=""', opts.brand) : "")
  const last = opts.css ? style('data-css=""', opts.css) : ""
  let doc = html.trim()
  if (!/<html[\s>]/i.test(doc)) {
    // a fragment: <style> and <link> before the first element of the page belong to its head anyway
    const body = /<body[\s>]/i.test(doc) ? doc : `<body>${doc}</body>`
    doc = `<!DOCTYPE html><html lang="${languageOf(doc)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(opts.title)}</title><style>*,::before,::after{box-sizing:border-box}body{margin:0}</style></head>${body}</html>`
  }
  if (!/<head[\s>]/i.test(doc)) doc = doc.replace(/<html[^>]*>/i, (m) => `${m}<head></head>`)
  return doc.replace(/<head[^>]*>/i, (m) => m + first).replace(/<\/head>/i, (m) => last + m)
}

/** In the page: scripts out, the sheets it links in, every address absolute, every element numbered. */
const SETTLE = `(async (sheets) => {
  const abs = (u, base) => { try { return new URL(u, base).href } catch { return u } }
  document.querySelectorAll("script,noscript,base,meta[http-equiv],iframe,object,embed").forEach((n) => n.remove())
  for (const l of [...document.querySelectorAll('link')]) {
    const css = sheets[l.href]
    if (/stylesheet/i.test(l.rel) && css) { const s = document.createElement("style"); s.setAttribute("data-from", l.href); s.textContent = css; l.replaceWith(s) } else l.remove()
  }
  for (const s of document.querySelectorAll("style")) {
    // rules added by script are not in the text
    if (s.sheet && !s.textContent.trim() && s.sheet.cssRules.length) s.textContent = [...s.sheet.cssRules].map((r) => r.cssText).join("\\n")
  }
  for (const el of document.querySelectorAll("*")) for (const a of [...el.attributes]) {
    if (/^on/i.test(a.name) || (/^(href|src|action|formaction|xlink:href)$/i.test(a.name) && /^\\s*javascript:/i.test(a.value))) el.removeAttribute(a.name)
  }
  document.querySelectorAll("[src],[poster]").forEach((el) => { for (const k of ["src", "poster"]) { const v = el.getAttribute(k); if (v && !/^(data:|blob:|\\/__loupe\\/)/.test(v)) el.setAttribute(k, abs(v, document.baseURI)) } })
  let n = 0
  for (const el of [document.body, ...document.body.querySelectorAll("*")]) if (el.localName !== "style" && el.localName !== "template") el.setAttribute("data-loupe-id", (n++).toString(36))
  return "<!DOCTYPE html>\\n" + document.documentElement.outerHTML
})`

const REMOTE = /https?:\/\/[^\s"'()<>\\]+/g

/** Pictures and fonts of the web become files of the board; what cannot be read keeps its address. */
async function bringIn(html: string, assets: AssetStore, fx: FetchContext): Promise<string> {
  const want = new Set<string>()
  const inCss = (css: string) => {
    for (const m of css.matchAll(/url\(\s*(["']?)(https?:[^"')]+)\1\s*\)/gi)) want.add(m[2])
  }
  for (const m of html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)) inCss(m[1])
  for (const m of html.matchAll(/\sstyle="([^"]*)"/gi)) inCss(m[1].replace(/&quot;/g, '"').replace(/&amp;/g, "&"))
  for (const m of html.matchAll(/\s(?:src|poster)="(https?:[^"]+)"/gi)) want.add(m[1].replace(/&amp;/g, "&"))
  for (const m of html.matchAll(/\ssrcset="([^"]+)"/gi)) for (const u of m[1].match(REMOTE) ?? []) want.add(u.replace(/&amp;/g, "&").replace(/,$/, ""))
  let out = html
  for (const url of [...want].sort((a, b) => b.length - a.length)) {
    const got = await assets.binary(url, fx)
    if ("url" in got) out = out.split(url).join(got.url).split(url.replace(/&/g, "&amp;")).join(got.url)
    else fx.warn(got.error)
  }
  return out
}

/** The height a document needs at a width (a card is as tall as the card, a page as tall as the page). */
async function heightAt(page: Page): Promise<number> {
  const h = (await page.evaluate(`(() => { const b = document.body, s = getComputedStyle(b); return Math.max(document.documentElement.scrollHeight, Math.ceil(b.getBoundingClientRect().bottom + parseFloat(s.marginBottom || "0"))) })()`)) as number
  return Math.max(40, Math.ceil(h))
}

export interface DrawInput {
  title: string
  html: string
  css?: string
  brand?: { name: string; css: string }
  widths?: number[]
}

export interface Drawn {
  /** the document, carrying the id of the widest frame */
  html: string
  sizes: DrawnSize[]
  frames: FrameMeta[]
  warnings: string[]
}

/** The document as the frame with this id. */
export const framed = (html: string, id: string) => html.replace(/<html([^>]*)>/i, (_, a: string) => `<html${a.replace(/\sdata-loupe-frame="[^"]*"/i, "")} data-loupe-frame="${id}">`)

const sizesOf = (frames: readonly FrameMeta[]): DrawnSize[] => frames.map((f) => ({ w: f.width, h: f.height, frame: f.id }))

/** Every width of a finished document: its height, its picture, its measurements. */
async function pictures(config: ResolvedConfig, browser: Browser, dataBaseURL: string, d: { title: string; html: string; widths: number[]; proposal: string; warn: (m: string) => void }): Promise<FrameMeta[]> {
  const out = config.outDir
  const theme = Object.keys(config.themes)[0]
  const locale = Object.keys(config.locales)[0]
  const colorScheme = config.themes[theme].colorScheme
  const base = `drawn-${slug(d.title).slice(0, 40).replace(/-+$/, "") || "frame"}-${newId().slice(-5)}`
  const now = new Date().toISOString()
  const one = async (width: number): Promise<FrameMeta> => {
    const id = `${base}--w${width}`
    const vpId = viewportFor(config, width)
    const vp: ViewportSpec = { ...config.viewports[vpId], width }
    await writeAtomic(join(out, "frames", `${id}.html`), sanitizeProposalHtml(framed(d.html, id)))
    const full = await measure(browser, `${dataBaseURL}frames/${id}.html`, vp, colorScheme)
    const height = Math.min(full, config.defaults.maxFrameHeight)
    const rr = await renderPass({ browser, dataBaseURL, outDir: out, frameId: id, width, height, viewportHeight: vp.height, viewport: vp, colorScheme, reducedMotion: "reduce", instances: [] })
    const notes = [...rr.warnings]
    if (full > height) notes.push(`at ${width} wide the frame is cut at ${height} of ${full} px (defaults.maxFrameHeight)`)
    for (const w of notes) d.warn(w)
    const origin: FrameOrigin = { kind: "draft", proposal: d.proposal }
    return {
      id,
      target: DRAWN_TARGET,
      state: "default",
      viewport: vpId,
      theme,
      locale,
      title: d.title,
      url: "",
      width,
      height,
      viewportHeight: vp.height,
      fullPage: true,
      html: `frames/${id}.html`,
      thumb: `thumbs/${id}.png`,
      thumbSmall: `thumbs/${id}.small.webp`,
      census: `census/${id}.json`,
      instances: `instances/${id}.json`,
      instanceCount: 0,
      capturedAt: now,
      ...(rr.thumbScale !== 1 ? { thumbScale: rr.thumbScale } : {}),
      ...(notes.length ? { warnings: notes } : {}),
      origin,
    }
  }
  const made = await Promise.allSettled(d.widths.map(one))
  const failed = made.find((r) => r.status === "rejected")
  if (failed) {
    for (const width of d.widths) await removeFrameFiles(out, `${base}--w${width}`)
    throw failed.reason
  }
  return made.map((r) => (r as PromiseFulfilledResult<FrameMeta>).value)
}

/** The pictures of a document that stands on the board already: it was changed by hand since it was drawn. */
export async function redraw(config: ResolvedConfig, input: { title: string; html: string; widths: number[] }, proposal: string): Promise<Drawn> {
  const warnings: string[] = []
  const browser = await launchBrowser()
  const server = await startStaticServer(config.outDir)
  try {
    const frames = await pictures(config, browser, server.dataBaseURL, { ...input, proposal, warn: (m) => void (warnings.includes(m) || warnings.push(m)) })
    return { html: framed(input.html, frames[0].id), sizes: sizesOf(frames), frames, warnings }
  } finally {
    await server.close().catch(() => {})
    await browser.close().catch(() => {})
  }
}

/** Turn HTML into the frames of a drawing (written to the data folder, not on the board yet). */
export async function draw(config: ResolvedConfig, input: DrawInput, proposal: string): Promise<Drawn> {
  const widths = cleanWidths(input.widths)
  const out = config.outDir
  for (const d of ["frames", "thumbs", "census", "instances", "assets"]) await mkdir(join(out, d), { recursive: true })
  const { colorScheme } = Object.values(config.themes)[0]
  const warnings: string[] = []
  const warn = (m: string) => void (warnings.includes(m) || warnings.push(m))
  const browser = await launchBrowser()
  const server = await startStaticServer(out)
  try {
    // 1. the document as the browser reads it, once, at the widest width
    const ctx = await browser.newContext({ viewport: { width: widths[0], height: 900 }, colorScheme, reducedMotion: "reduce", serviceWorkers: "block" })
    let html: string
    try {
      const page = await ctx.newPage()
      const net = new NetworkTracker(page)
      const whole = wholeDocument(input.html, { css: input.css, brand: input.brand?.css, title: input.title })
      await page.setContent(whole, { waitUntil: "load", timeout: 30_000 }).catch((err) => warn(`not everything loaded: ${err instanceof Error ? err.message.split("\n")[0] : String(err)}`))
      await net.quiet({ timeoutMs: 8000 })
      const sheets: Record<string, string> = {}
      for (const href of (await page.evaluate(`[...document.querySelectorAll('link[rel~="stylesheet"]')].map((l) => l.href)`)) as string[]) {
        try {
          const res = net.responses.get(href)
          const css = res ? await res.text() : await (await ctx.request.get(href)).text()
          sheets[href] = css.replace(/url\(\s*(["']?)(?!data:|https?:|#)([^"')]+)\1\s*\)/gi, (m, _q, u: string) => {
            try {
              return `url("${new URL(u, href).href}")`
            } catch {
              return m
            }
          })
        } catch {
          warn(`a style sheet could not be read: ${href}`)
        }
      }
      const raw = (await page.evaluate(`(${SETTLE})(${JSON.stringify(sheets)})`)) as string
      const pinned = raw
        .replace(/(<style(?![^>]*data-loupe-vh)[^>]*>)([\s\S]*?)(<\/style>)/gi, (_, a: string, css: string, z: string) => a + pinHeights(css) + z)
        .replace(/(\sstyle=")([^"]*)(")/gi, (_, a: string, css: string, z: string) => a + pinHeights(css) + z)
      const none = withoutValue(pinned)
      if (none.length) warn(`no value for ${none.slice(0, 6).join(", ")}${none.length > 6 ? ` and ${none.length - 6} more` : ""}: give the brand's file with --brand`)
      html = await bringIn(pinned, new AssetStore(out), { responses: net.responses, request: ctx.request, warn })
    } finally {
      await ctx.close().catch(() => {})
    }
    const frames = await pictures(config, browser, server.dataBaseURL, { title: input.title, html, widths, proposal, warn })
    return { html: sanitizeProposalHtml(framed(html, frames[0].id)), sizes: sizesOf(frames), frames, warnings }
  } finally {
    await server.close().catch(() => {})
    await browser.close().catch(() => {})
  }
}

async function measure(browser: Browser, url: string, vp: ViewportSpec, colorScheme: "light" | "dark"): Promise<number> {
  const ctx = await browser.newContext({ viewport: { width: vp.width, height: 40 }, colorScheme, isMobile: vp.isMobile ?? false, hasTouch: vp.hasTouch ?? false, reducedMotion: "reduce", serviceWorkers: "block" })
  try {
    const page = await ctx.newPage()
    await page.goto(url, { waitUntil: "load", timeout: 30_000 })
    await page.evaluate("document.fonts.ready.then(() => 1)")
    return await heightAt(page)
  } finally {
    await ctx.close().catch(() => {})
  }
}

// ── references ───────────────────────────────────────────────────────────────

export interface ReferenceInput {
  url: string
  widths?: number[]
  title?: string
  /** target id of his own screen it stands beside */
  beside?: string
}

/** Freeze a page of the web by its address and put it on the board. */
export async function addReference(config: ResolvedConfig, input: ReferenceInput, log: (m: string) => void = () => {}): Promise<{ group: string; frames: FrameMeta[] }> {
  let url: URL
  try {
    url = new URL(/^https?:\/\//i.test(input.url) ? input.url : `https://${input.url}`)
  } catch {
    throw new Error(`not an address: ${input.url}`)
  }
  if (url.username || url.password) throw new Error("an address with a name and a password in it is not stored on the board")
  const widths = cleanWidths(input.widths)
  const host = url.hostname.replace(/^www\./, "")
  const group = `ref-${slug(host + url.pathname).slice(0, 40).replace(/-+$/, "")}-${newId().slice(-5)}`
  const frames = await freezeAddress(config, { id: group, url: url.href, widths: widths.map((w) => ({ width: w, viewport: viewportFor(config, w) })), title: input.title?.trim() || host, log })
  const title = input.title?.trim() || frames[0]?.documentTitle || host
  const origin: FrameOrigin = { kind: "reference", group, url: url.href, ...(input.beside ? { beside: input.beside } : {}) }
  const kept = frames.map((f) => ({ ...f, title, target: "~reference", origin }))
  await mutateExtras(config.outDir, (x) => {
    x.frames = [...x.frames, ...kept]
  })
  return { group, frames: kept }
}

async function removeFrameFiles(outDir: string, id: string): Promise<void> {
  for (const rel of [`frames/${id}.html`, `thumbs/${id}.png`, `thumbs/${id}.small.webp`, `census/${id}.json`, `instances/${id}.json`]) await unlink(join(outDir, rel)).catch(() => {})
}

/** Frames that were made and never came on the board. */
export async function dropFrames(config: ResolvedConfig, frames: readonly FrameMeta[]): Promise<void> {
  for (const f of frames) await removeFrameFiles(config.outDir, f.id)
}

/** Take frames off extras.json and their files with them. */
export async function removeExtras(outDir: string, gone: (f: FrameMeta) => boolean): Promise<string[]> {
  const list = readExtras(outDir).frames.filter(gone)
  if (!list.length) return []
  await mutateExtras(outDir, (x) => {
    x.frames = x.frames.filter((f) => !gone(f))
  })
  for (const f of list) for (const rel of [f.html, f.thumb, f.thumbSmall, f.census, f.instances, f.original]) if (rel) await unlink(join(outDir, rel)).catch(() => {})
  return list.map((f) => f.id)
}

export async function frameHtml(outDir: string, f: FrameMeta): Promise<string> {
  const file = join(outDir, f.html)
  if (!existsSync(file)) throw new Error(`the file of ${f.id} is missing`)
  return readFile(file, "utf8")
}

