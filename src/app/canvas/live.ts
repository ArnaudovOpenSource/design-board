/**
 * Canvas-local state that changes with the camera and must not churn the main store:
 *   - which frame/clip nodes mount a live iframe (budget of LIVE_BUDGET, biggest on screen first) — on the
 *     canvas, and per pane of the Compare view (each pane gets a share of the budget, docs/COLLAB.md §8)
 *   - which node is hovered in the layers panel (outlined on the canvas)
 */
import { create } from "zustand"
import type { CanvasNode } from "../store/contract"

export const LIVE_BUDGET = 8
/** Selections up to this many frames are always live (entered frames always are). */
export const SELECTED_LIVE_MAX = 4
/** Minimum on-screen width (CSS px) before a node may go live at all (below it the thumbnail is sharp). */
export const LIVE_MIN_FRAME = 160
export const LIVE_MIN_PROPOSAL = 160
export const LIVE_MIN_CLIP = 120
/** A node goes live once its on-screen DEVICE pixels exceed its bitmap's pixels by this factor: then the
 *  thumbnail would be shown magnified (blurry text on retina), the live DOM is sharp at any zoom. */
export const LIVE_SHARPNESS = 1.05
/** Candidates whose visible part is a sliver (less than this share of the node on screen) stay images. */
export const LIVE_MIN_VISIBLE_SHARE = 0.2

interface LiveState {
  ids: ReadonlySet<string>
  setIds(ids: Set<string>): void
  /** Compare view: the live node ids of each pane (pane id → ids). Pane support, compare. */
  panes: Readonly<Record<string, ReadonlySet<string>>>
  /** null drops the pane (unmounted) */
  setPaneIds(pane: string, ids: Set<string> | null): void
}

function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  return a.size === b.size && [...b].every((id) => a.has(id))
}

export const useLive = create<LiveState>()((set, get) => ({
  ids: new Set(),
  setIds(ids) {
    if (sameSet(get().ids, ids)) return
    set({ ids })
  },
  panes: {},
  setPaneIds(pane, ids) {
    const cur = get().panes[pane]
    if (!ids) {
      if (!cur) return
      const next = { ...get().panes }
      delete next[pane]
      set({ panes: next })
      return
    }
    if (cur && sameSet(cur, ids)) return
    set({ panes: { ...get().panes, [pane]: ids } })
  },
}))

/** Does this node mount its live iframe — on the canvas (pane null) or in that Compare pane? */
export function useIsLive(id: string, pane: string | null): boolean {
  return useLive((s) => (pane ? !!s.panes[pane]?.has(id) : s.ids.has(id)))
}

interface HoverState {
  /** node id hovered in the layers panel */
  id: string | null
  setHover(id: string | null): void
}

export const useLayerHover = create<HoverState>()((set) => ({
  id: null,
  setHover: (id) => set({ id }),
}))

export interface ViewRect {
  x: number
  y: number
  w: number
  h: number
  zoom: number
}

function overlap(a0: number, a1: number, b0: number, b1: number): number {
  return Math.max(0, Math.min(a1, b1) - Math.max(a0, b0))
}

/**
 * Visible node ids (intersecting the world-space view) and the live set: the entered node, the
 * selected frames (when at most SELECTED_LIVE_MAX are selected), then the visible frames/clips whose
 * bitmap would be magnified on this screen (on-screen width × devicePixelRatio > the thumbnail's
 * pixels), largest visible area first, until LIVE_BUDGET is reached. A node only a sliver of which is
 * on screen never takes a live slot from a fully visible one.
 */
export function computeVisibility(
  nodes: readonly CanvasNode[],
  view: ViewRect,
  opts: {
    entered: string | null
    selection: readonly string[]
    hasFrame: (frameId: string) => boolean
    /** pixel width of the bitmap that shows the node at its full level of detail */
    bitmapWidth?: (n: CanvasNode) => number
    /** window.devicePixelRatio */
    dpr?: number
    /** live slots (default LIVE_BUDGET; a Compare pane gets its share) */
    budget?: number
  },
): { visible: string[]; live: Set<string> } {
  const visible: string[] = []
  const candidates: { id: string; score: number }[] = []
  const liveable = new Set<string>()
  const x1 = view.x + view.w
  const y1 = view.y + view.h
  const dpr = opts.dpr && opts.dpr > 0 ? opts.dpr : 1
  for (const n of nodes) {
    const ix = overlap(n.x, n.x + n.w, view.x, x1)
    const iy = overlap(n.y, n.y + n.h, view.y, y1)
    if (ix <= 0 || iy <= 0) continue
    visible.push(n.id)
    if (n.kind !== "frame" && n.kind !== "clip") continue
    if (n.kind === "frame" && !n.proposal && !opts.hasFrame(n.frame)) continue
    if (n.kind === "clip" && !opts.hasFrame(n.frame)) continue
    liveable.add(n.id)
    const screenW = n.w * view.zoom
    const min = n.kind === "clip" ? LIVE_MIN_CLIP : n.proposal ? LIVE_MIN_PROPOSAL : LIVE_MIN_FRAME
    if (screenW < min) continue
    // a proposal's own DOM is what counts (its file changes as it is edited): live once readable
    const bitmap = n.kind === "frame" && n.proposal ? 0 : (opts.bitmapWidth?.(n) ?? n.w)
    if (bitmap && screenW * dpr <= bitmap * LIVE_SHARPNESS) continue
    const share = (ix * iy) / Math.max(1, n.w * n.h)
    if (share < LIVE_MIN_VISIBLE_SHARE && ix * view.zoom < 400) continue
    candidates.push({ id: n.id, score: ix * iy })
  }
  const budget = opts.budget ?? LIVE_BUDGET
  const live = new Set<string>()
  if (opts.entered) live.add(opts.entered)
  // a deliberate (small) selection goes live even when tiny; a marquee over dozens of frames does not
  if (opts.selection.length <= Math.min(SELECTED_LIVE_MAX, budget)) {
    for (const id of opts.selection) if (liveable.has(id)) live.add(id)
  }
  candidates.sort((a, b) => b.score - a.score)
  for (const c of candidates) {
    if (live.size >= budget) break
    live.add(c.id)
  }
  return { visible, live }
}
