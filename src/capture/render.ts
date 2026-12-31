/**
 * Render pass: load a frozen frame from the local static server exactly as the board will, then
 *   thumbs/<id>.png         full frame (2x for narrow frames, so phones stay sharp on retina boards)
 *   thumbs/<id>.small.webp  max 480 px wide (zoomed-out level of detail)
 *   instances/<id>.json     instance rects measured in the frozen frame
 *   census/<id>.json        computed styles of visible elements
 *   fidelity                frozen vs live, both at the capture viewport, at the top and up to 3 scroll
 *                           offsets (the minimum) — measures the freeze itself
 *   fullPageFidelity        slices of the full-height thumbnail vs the same live offsets — measures the
 *                           full-page representation (sticky/fixed boxes against the tall frame)
 */
import { existsSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import pixelmatch from "pixelmatch"
import type { Browser, Page } from "playwright"
import sharp from "sharp"
import type { Census, CensusRow, InstanceRecord, Rect, ViewportSpec } from "../shared/types"
import { runInpage } from "./browser"
import { writeAtomic, writeJsonAtomic } from "./fsutil"

export interface RenderInput {
  browser: Browser
  /** "http://127.0.0.1:<port>/__loupe/data/" */
  dataBaseURL: string
  outDir: string
  frameId: string
  width: number
  height: number
  viewportHeight: number
  viewport: ViewportSpec
  colorScheme: "light" | "dark"
  reducedMotion?: "reduce" | "no-preference"
  /** Drafts from the freeze; rects are filled in place. */
  instances: InstanceRecord[]
  /** Absolute path of the live screenshot (fidelity reference, scroll 0). */
  original?: string
  /** Live screenshots at further window scroll offsets (document-scrolling full-page frames). */
  offsets?: { y: number; png: Buffer }[]
  /** The frame grew by an inner scroller (data-loupe-expand): verify it really unfolded. */
  expanded?: boolean
  /** A full-page frame: fidelity re-renders it at the capture viewport (a viewport frame is its thumb). */
  fullPage?: boolean
  /** Write a diff PNG for frames under this fidelity (debugging; LOUPE_DEBUG_DIFF). */
  diffBelow?: number
  /** Set by the job timeout: a late render must not overwrite the retry's files. */
  abort?: { aborted: boolean }
}

export interface RenderOutput {
  fidelity?: number
  fullPageFidelity?: number
  census: Census
  warnings: string[]
  /** pixel ratio of the written thumbnail */
  thumbScale: number
  /** set when the frame had to fall back to the viewport height (the inner scroller did not unfold) */
  height?: number
}

interface RestoreResult {
  fontsOk: boolean
  imagesOk: boolean
  broken: string[]
  failedFonts: string[]
  scrollHeight: number
}

/** Narrow frames get 2x thumbnails (a 390 px phone is shown above 1x at every review zoom). */
export function thumbScaleFor(width: number, height: number): number {
  return width <= 800 && height * 2 <= 16000 ? 2 : 1
}

class RenderAborted extends Error {}

const EXPAND_CHECK = `(() => {
  const el = document.querySelector("[data-loupe-expand]")
  if (!el) return null
  return { left: Math.max(0, el.scrollHeight - el.clientHeight) }
})()`

export async function renderPass(input: RenderInput): Promise<RenderOutput> {
  const { browser, outDir, frameId: id, width } = input
  let height = input.height
  const warnings: string[] = []
  const vp = input.viewport
  const scale = thumbScaleFor(width, height)
  const check = () => {
    if (input.abort?.aborted) throw new RenderAborted("aborted")
  }
  const ctx = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: scale,
    isMobile: vp.isMobile ?? false,
    hasTouch: vp.hasTouch ?? false,
    ...(vp.userAgent ? { userAgent: vp.userAgent } : {}),
    colorScheme: input.colorScheme,
    reducedMotion: input.reducedMotion ?? "no-preference",
    serviceWorkers: "block",
  })
  const thumb = join(outDir, "thumbs", `${id}.png`)
  const small = join(outDir, "thumbs", `${id}.small.webp`)
  let rows: CensusRow[] = []
  let fallbackHeight: number | undefined
  let pngFull: Buffer = Buffer.alloc(0)
  const scrolledPngs: { y: number; png: Buffer }[] = []
  try {
    const page = await ctx.newPage()
    page.setDefaultTimeout(30_000)
    await page.goto(`${input.dataBaseURL}frames/${encodeURIComponent(id)}.html`, { waitUntil: "load", timeout: 60_000 })
    let rs = await runInpage<RestoreResult>(page, "restore", {})
    if (input.expanded) {
      const left = (await page.evaluate(EXPAND_CHECK)) as { left: number } | null
      if (left && left.left > 4) {
        // the scroller sits in a fixed-height (vh-pinned) container: the taller frame would only add
        // blank space — fall back to a viewport frame
        warnings.push(`the inner scroller did not unfold (${Math.round(left.left)} px still hidden): captured at the viewport height`)
        height = input.viewportHeight
        fallbackHeight = height
        await page.setViewportSize({ width, height })
        rs = await runInpage<RestoreResult>(page, "restore", { fontTimeout: 2000, imageTimeout: 4000 })
      }
    }
    if (!rs.fontsOk) warnings.push("render: fonts still loading after 8 s")
    if (!rs.imagesOk) warnings.push("render: images still loading after 10 s")
    if (rs.broken.length) warnings.push(`render: ${rs.broken.length} broken image(s)`)
    if (rs.failedFonts.length) warnings.push(`render: font(s) failed to load: ${[...new Set(rs.failedFonts)].join(", ")}`)

    pngFull = await page.screenshot({ animations: "disabled", caret: "hide", scale: scale === 1 ? "css" : "device" })
    check()
    await writeAtomic(thumb, pngFull)

    const rects = await runInpage<Record<string, Rect>>(
      page,
      "measure",
      input.instances.map((i) => ({ id: i.id, roots: i.roots })),
    )
    for (const inst of input.instances) inst.rect = rects[inst.id] ?? { x: 0, y: 0, w: 0, h: 0 }
    rows = await runInpage<CensusRow[]>(page, "census", { width, height })

    // the frozen frame at the capture viewport, at the same window offsets as the live screenshots
    if (input.original && input.fullPage && height > input.viewportHeight + 4) {
      await page.setViewportSize({ width, height: input.viewportHeight })
      await runInpage<RestoreResult>(page, "restore", { fontTimeout: 2000, imageTimeout: 4000 })
      const ys = [0, ...(input.offsets ?? []).map((o) => o.y)]
      for (const y of ys) {
        await scrollTo(page, y)
        scrolledPngs.push({ y, png: await page.screenshot({ animations: "disabled", caret: "hide", scale: "css" }) })
      }
    }
  } finally {
    await ctx.close().catch(() => {})
  }
  check()

  const webp = await sharp(thumb).resize({ width: Math.min(480, width), height: 16_000, fit: "inside", withoutEnlargement: true }).webp({ quality: 80 }).toBuffer()
  check()
  await writeAtomic(small, webp)
  await writeJsonAtomic(join(outDir, "instances", `${id}.json`), input.instances)
  const census: Census = { frame: id, rows }
  await writeJsonAtomic(join(outDir, "census", `${id}.json`), census)

  let fidelity: number | undefined
  let fullPageFidelity: number | undefined
  if (input.original && existsSync(input.original)) {
    try {
      const vh = Math.min(input.viewportHeight, height)
      const live = [{ y: 0, png: await readFile(input.original) }, ...(input.offsets ?? [])]
      // the thumbnail at CSS size (2x thumbs are compared at 1x)
      const thumbCss = scale === 1 ? pngFull : await sharp(pngFull).resize(width, height, { fit: "fill" }).png().toBuffer()
      const debug = input.diffBelow !== undefined ? join(outDir, ".debug", `diff-${id}.png`) : undefined
      if (scrolledPngs.length) {
        const scores: number[] = []
        for (const l of live) {
          const frozen = scrolledPngs.find((s) => s.y === l.y)
          if (frozen) scores.push(await compare(frozen.png, l.png, width, vh, debug, input.diffBelow))
        }
        fidelity = scores.length ? Math.min(...scores) : undefined
        const slices: number[] = []
        for (const l of live) {
          if (l.y + vh > height) continue
          slices.push(await compare(await sharp(thumbCss).extract({ left: 0, top: l.y, width, height: vh }).png().toBuffer(), l.png, width, vh))
        }
        fullPageFidelity = slices.length ? Math.min(...slices) : undefined
        if (fidelity !== undefined && fullPageFidelity !== undefined && fullPageFidelity < fidelity - 0.02) {
          warnings.push(`full-page artifact: the tall frame differs from the live page by ${Math.round((fidelity - fullPageFidelity) * 1000) / 10}% (sticky/fixed boxes laid out against the frame height)`)
        }
      } else {
        fidelity = await compare(await sharp(thumbCss).extract({ left: 0, top: 0, width, height: vh }).png().toBuffer(), live[0].png, width, vh, debug, input.diffBelow)
      }
    } catch (err) {
      warnings.push(`fidelity: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  return { fidelity, fullPageFidelity, census, warnings, thumbScale: scale, height: fallbackHeight }
}

async function scrollTo(page: Page, y: number): Promise<void> {
  await page.evaluate(`new Promise((r) => { window.scrollTo({ left: 0, top: ${Math.round(y)}, behavior: "instant" }); requestAnimationFrame(() => requestAnimationFrame(() => r(null))) })`)
}

/** `w × h` of a frozen render vs a live screenshot → share of matching pixels. */
async function compare(frozen: Buffer, original: Buffer, w: number, h: number, diffFile?: string, diffBelow?: number): Promise<number> {
  let fa = sharp(frozen)
  const fm = await fa.metadata()
  if (fm.width !== w || (fm.height ?? 0) < h) fa = fa.resize(w, h, { fit: "fill" })
  else if (fm.height !== h) fa = fa.extract({ left: 0, top: 0, width: w, height: h })
  const a = await fa.ensureAlpha().raw().toBuffer()
  let ob = sharp(original)
  const meta = await ob.metadata()
  if (meta.width !== w || meta.height !== h) ob = ob.resize(w, h, { fit: "fill" })
  const b = await ob.ensureAlpha().raw().toBuffer()
  const out = diffFile ? Buffer.alloc(w * h * 4) : undefined
  const diff = pixelmatch(a, b, out, w, h, { threshold: 0.1 })
  const score = 1 - diff / (w * h)
  if (out && diffFile && diffBelow !== undefined && score < diffBelow) {
    await writeAtomic(diffFile, await sharp(out, { raw: { width: w, height: h, channels: 4 } }).png().toBuffer())
  }
  return Math.round(score * 10000) / 10000
}

export { RenderAborted }
