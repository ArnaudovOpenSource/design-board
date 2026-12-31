/** Geometry helpers shared by the generated page layouts. */
import { nodeId } from "../../../shared/ids"
import type { PageSpec } from "../../../shared/types"
import type { NativeNodeData } from "../../store/contract"
import { PAGE_HEADER_H } from "./common"

/** Section node padding — matches the canvas's section head (styles.css .lp-section-head: left 96, top 80). */
export const SECTION_PAD = 96
const HEAD_TOP = 80
const EYEBROW_LH = 28
const TITLE_LH = 64
const DESC_LH = 34
const HEAD_BOTTOM_GAP = 64

/** Rough line count of a text at an average glyph width (no DOM measuring in layouts). */
function lines(text: string | undefined, width: number, charW: number): number {
  if (!text) return 0
  return Math.max(1, Math.ceil((text.length * charW) / Math.max(120, width)))
}

/** y offset (inside a section of width w) where content may start below the section's head. */
export function sectionTop(w: number, title: string, eyebrow?: string, description?: string): number {
  const avail = w - SECTION_PAD * 2
  let h = HEAD_TOP
  if (eyebrow) h += lines(eyebrow, avail, 16.8) * EYEBROW_LH + 8
  h += lines(title, avail, 31) * TITLE_LH
  if (description) h += 12 + lines(description, avail, 12.6) * DESC_LH
  return Math.ceil(h + HEAD_BOTTOM_GAP)
}
/** Room above a clip/image for its label. */
export const LABEL_H = 34
/** Gap between the page header and the first board, and between stacked boards. */
export const PAGE_GAP = 120
export const BOARD_GAP = 96

export interface Size {
  w: number
  h: number
}

export function pageHeaderNode(
  page: PageSpec,
  eyebrow: string,
  w: number,
  stats?: { label: string; value: string; tone?: "good" | "bad" | "warn" | "neutral" }[],
  title = page.title,
  description = page.description,
): NativeNodeData {
  return {
    kind: "native",
    id: nodeId.native(page.id, "header"),
    x: 0,
    y: 0,
    w: Math.max(w, 1600),
    h: PAGE_HEADER_H,
    render: "page.header",
    props: { eyebrow, title, description, stats },
    z: 1,
  }
}

export const bodyTop = () => PAGE_HEADER_H + PAGE_GAP

/** Shortest-column placement (keeps the input order roughly reading left→right, top→bottom). */
export function masonry(items: Size[], cols: number, colW: number, gap: number, top = 0): { x: number; y: number }[] {
  const heights = new Array(Math.max(1, cols)).fill(top)
  return items.map((it) => {
    let c = 0
    for (let i = 1; i < heights.length; i++) if (heights[i] < heights[c] - 1) c = i
    const pos = { x: c * (colW + gap), y: heights[c] }
    heights[c] += it.h + gap
    return pos
  })
}

export const rnd = (v: number) => Math.round(v)

/**
 * Newspaper packing for sections of varying size: columns of width `colW` (the widest item), filled
 * top to bottom in input order; narrow items share a row inside a column when they fit side by side.
 * The column count is chosen so the whole page comes out landscape.
 */
export function packColumns(items: Size[], gap: number, top: number, opts: { colGap?: number; maxCols?: number; aspect?: number } = {}): { pos: { x: number; y: number }[]; width: number; colW: number } {
  const colGap = opts.colGap ?? gap * 2
  const colW = Math.max(1, ...items.map((i) => i.w))
  // height of everything packed into one column (rows of side-by-side items)
  let h1 = 0
  let x = 0
  let rowH = 0
  for (const it of items) {
    if (x > 0 && x + gap + it.w <= colW) {
      x += gap + it.w
      rowH = Math.max(rowH, it.h)
      continue
    }
    if (x > 0) h1 += rowH + gap
    x = it.w
    rowH = it.h
  }
  h1 += rowH
  const cols = Math.max(1, Math.min(opts.maxCols ?? 8, Math.round(Math.sqrt((h1 * (opts.aspect ?? 1.5)) / colW)) || 1))
  const target = h1 / cols
  const pos: { x: number; y: number }[] = []
  let c = 0
  let y = 0
  x = 0
  rowH = 0
  for (const it of items) {
    if (x > 0 && x + gap + it.w <= colW) {
      pos.push({ x: c * (colW + colGap) + x + gap, y: top + y })
      x += gap + it.w
      rowH = Math.max(rowH, it.h)
      continue
    }
    if (x > 0) {
      y += rowH + gap
      x = 0
      rowH = 0
    }
    if (y > 0 && y + it.h / 2 > target && c < cols - 1) {
      c++
      y = 0
    }
    pos.push({ x: c * (colW + colGap), y: top + y })
    x = it.w
    rowH = it.h
  }
  const usedCols = pos.length ? Math.max(...pos.map((p) => Math.floor(p.x / (colW + colGap)))) + 1 : 1
  return { pos, width: usedCols * colW + (usedCols - 1) * colGap, colW }
}
