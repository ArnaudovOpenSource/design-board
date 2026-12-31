/**
 * Arranges a page's sections so "fit all" stays readable. Sections stack in one column (as before)
 * unless the page is much taller than wide (a few sections of full-page screenshots: the Public page
 * fitted at ~2 %); then they flow top-to-bottom into columns, in their declared order, with the column
 * count that gives the largest fit zoom on a typical canvas. Inside a column the gap leaves room for the
 * constant-size section chips (nodes.tsx .lp-section-chip) at that zoom, so the names stay legible.
 * Pure: no store, no DOM.
 */
import type { CanvasNode } from "../store/contract"

/** One section and its content, positioned relative to the section's top-left corner. */
export interface SectionBlock {
  w: number
  h: number
  nodes: CanvasNode[]
  /** world px the tightest row label inside the block has (its width + its room on the left), when the
   *  block wraps rows into sub-columns: the labels only count as legible if that is wide enough on screen */
  labelRoom?: number
}

export interface FlowOptions {
  /** gap between stacked sections (the single-column layout keeps exactly this) */
  gapY: number
  /** gap between columns */
  gapX: number
  /** the canvas "fit all" is judged on (screen px, padding already taken off) */
  ref?: { w: number; h: number }
  /** screen px a section chip needs above its section */
  chipPx?: number
  /** screen px between columns at the fit zoom (the compact row labels of the next column live there) */
  columnGapPx?: number
  /** columns must beat the single column's fit zoom by this factor (normal pages stay as they were) */
  minGain?: number
  maxColumns?: number
}

/** world px kept clear between a spilled row label and the column on its left */
const LABEL_MARGIN = 48

/** the zoom from which the compact row labels show (nodes.tsx LabelNodeView) */
const LABELS_FROM_ZOOM = 0.025
/** screen px a row label needs to say something ("Default", "Your food · likes…") */
const LABEL_MIN_PX = 96
/** nodes.tsx SectionNodeView: the zoomed-out section chip needs the section this wide on screen */
const CHIP_MIN_PX = 120
/** a layout where every section shows its name beats a slightly larger zoom where none does */
const NAMED_BONUS = 0.4
/** a layout whose labels show beats a slightly larger zoom without them */
const LEGIBLE_BONUS = 1.3

/** view.ts fitAll padding (screen px) */
const FIT_PADDING_PX = 80

/** A 1600 × 1000 window with both panels open, minus the fit padding (view.ts fitAll: 80 px). */
const REF = { w: 900, h: 760 }

export interface Layout {
  cols: number[][]
  gapY: number
  gapX: number
  w: number
  h: number
  zoom: number
}

function fitZoom(w: number, h: number, ref: { w: number; h: number }): number {
  return Math.min(ref.w / Math.max(1, w), ref.h / Math.max(1, h))
}

/** Contiguous split of `hs` into `k` columns minimising the tallest column (gap between items). */
export function partition(hs: number[], k: number, gap: number): number[][] {
  const n = hs.length
  const pre = [0]
  for (const h of hs) pre.push(pre[pre.length - 1] + h)
  const colH = (i: number, j: number) => pre[j] - pre[i] + gap * (j - i - 1) // items i..j-1
  // best[c][j]: the tallest column when the first j items go into c columns; cut[c][j]: start of the last
  const best: number[][] = Array.from({ length: k + 1 }, () => new Array<number>(n + 1).fill(Infinity))
  const cut: number[][] = Array.from({ length: k + 1 }, () => new Array<number>(n + 1).fill(0))
  best[0][0] = 0
  for (let c = 1; c <= k; c++) {
    for (let j = c; j <= n; j++) {
      for (let i = c - 1; i < j; i++) {
        const v = Math.max(best[c - 1][i], colH(i, j))
        if (v < best[c][j]) {
          best[c][j] = v
          cut[c][j] = i
        }
      }
    }
  }
  const cols: number[][] = []
  let j = n
  for (let c = k; c >= 1; c--) {
    const i = cut[c][j]
    cols.unshift(Array.from({ length: j - i }, (_, t) => i + t))
    j = i
  }
  return cols
}

function measure(blocks: SectionBlock[], cols: number[][], gapY: number, gapX: number, ref: { w: number; h: number }): Layout {
  let w = 0
  let h = 0
  cols.forEach((col, c) => {
    w += Math.max(...col.map((i) => blocks[i].w)) + (c ? gapX : 0)
    h = Math.max(h, col.reduce((s, i) => s + blocks[i].h, 0) + gapY * (col.length - 1))
  })
  return { cols, gapY, gapX, w, h, zoom: fitZoom(w, h, ref) }
}

/** How a page's blocks will be placed, and how good that is for "fit all". */
export interface FlowPlan {
  layout: Layout
  single: boolean
  /** the estimated fit zoom, with a bonus when the row labels still show at it — compare plans by this */
  score: number
}

function scoreOf(lay: Layout, blocks: SectionBlock[], labelRoom = Infinity): number {
  const legible = lay.zoom >= LABELS_FROM_ZOOM && labelRoom * lay.zoom >= LABEL_MIN_PX
  // the section names (chips) show on sections at least CHIP_MIN_PX wide on screen
  const named = blocks.length ? blocks.filter((b) => b.w * lay.zoom >= CHIP_MIN_PX).length / blocks.length : 1
  return lay.zoom * (legible ? LEGIBLE_BONUS : 1) * (1 + NAMED_BONUS * named)
}

/** Picks the column count (1 = the plain stack) for the blocks. */
export function planFlow(blocks: SectionBlock[], opts: FlowOptions): FlowPlan {
  const ref = opts.ref ?? REF
  const chipPx = opts.chipPx ?? 40
  const columnGapPx = opts.columnGapPx ?? 150
  const hs = blocks.map((b) => b.h)
  const labelRoom = Math.min(Infinity, ...blocks.map((b) => b.labelRoom ?? Infinity))
  // k columns, with room for the section chips (always: they show at every zoom on wide-enough sections)
  const candidate = (k: number): FlowPlan => {
    // settle gaps that depend on the zoom that depends on them; `labels`: also the column gaps
    const settle = (labels: boolean): Layout => {
      let lay = measure(blocks, partition(hs, k, opts.gapY), opts.gapY, opts.gapX, ref)
      for (let round = 0; round < 5; round++) {
        const gapY = Math.max(opts.gapY, Math.ceil(chipPx / lay.zoom))
        const gapX = labels && k > 1 ? Math.max(opts.gapX, Math.ceil(columnGapPx / lay.zoom)) : opts.gapX
        if (Math.abs(gapY - lay.gapY) < 1 && Math.abs(gapX - lay.gapX) < 1) break
        lay = measure(blocks, partition(hs, k, gapY), gapY, gapX, ref)
      }
      return lay
    }
    // legible: room for the row labels between columns — only worth it while they still show at that
    // zoom (nodes.tsx: compact row labels from 2.5 %); else just room for the section chips
    const legible = settle(true)
    const cand = legible.zoom >= LABELS_FROM_ZOOM ? legible : settle(false)
    return { layout: cand, single: k === 1, score: scoreOf(cand, blocks, labelRoom) }
  }
  if (!blocks.length) return { layout: { cols: [], gapX: opts.gapX, gapY: opts.gapY, w: 0, h: 0, zoom: 1 }, single: true, score: 0 }
  const single = candidate(1)
  let found: FlowPlan | null = null
  for (let k = 2; k <= Math.min(blocks.length, opts.maxColumns ?? 8); k++) {
    const c = candidate(k)
    if (!found || c.score > found.score * 1.02) found = c
  }
  // columns only when they clearly beat the plain stack (pages that fit already stay as they were)
  return found && found.score >= single.score * (opts.minGain ?? 1.35) ? found : single
}

/** Places the blocks as planned and returns their nodes in block order. */
export function placeFlow(blocks: SectionBlock[], plan: FlowPlan): CanvasNode[] {
  const best = plan.layout
  const placed: CanvasNode[][] = new Array(blocks.length)
  let x = 0
  for (const col of best.cols) {
    let y = 0
    // the previous column's right edge: row labels in this column may spill left only up to it (the
    // first column: up to the fit padding, so "fit all" doesn't cut them at the canvas edge)
    const leftEdge = x > 0 ? x - best.gapX : -FIT_PADDING_PX / best.zoom + LABEL_MARGIN
    for (const i of col) {
      const b = blocks[i]
      placed[i] = b.nodes.map((nd) => {
        const moved = { ...nd, x: nd.x + x, y: nd.y + y }
        if (moved.kind === "label") moved.roomLeft = Math.min(moved.roomLeft ?? Infinity, Math.max(0, moved.x - leftEdge - LABEL_MARGIN))
        return moved
      })
      y += b.h + best.gapY
    }
    x += Math.max(...col.map((i) => blocks[i].w)) + best.gapX
  }
  return placed.flat()
}

/** Places the blocks (single column, or flowed into columns) and returns their nodes in block order. */
export function flowSections(blocks: SectionBlock[], opts: FlowOptions): CanvasNode[] {
  return placeFlow(blocks, planFlow(blocks, opts))
}
