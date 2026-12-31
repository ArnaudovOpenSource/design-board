/**
 * Live frame registry + the element under inspection.
 * hoverEl / selectedEl rects are frame-local CSS px, measured in the live iframe by useFrameInspector
 * (lib/inspect.ts), which also re-measures them on scroll, resize and DOM changes.
 */
import type { ElementRef, InspectSlice } from "../contract"
import type { SliceCreator } from "./_types"

const sameRef = (a: ElementRef | null, b: ElementRef | null) =>
  a === b ||
  (!!a &&
    !!b &&
    a.node === b.node &&
    a.el === b.el &&
    a.frame === b.frame &&
    Math.abs(a.rect.x - b.rect.x) < 0.01 &&
    Math.abs(a.rect.y - b.rect.y) < 0.01 &&
    Math.abs(a.rect.w - b.rect.w) < 0.01 &&
    Math.abs(a.rect.h - b.rect.h) < 0.01)

export const createInspectSlice: SliceCreator<InspectSlice> = (set, get) => ({
  liveFrames: {},
  registerLiveFrame: (node, iframe) => {
    const cur = get().liveFrames[node]
    if ((iframe ?? undefined) === cur) return
    set((s) => {
      const liveFrames = { ...s.liveFrames }
      if (iframe) liveFrames[node] = iframe
      else delete liveFrames[node]
      return { liveFrames }
    })
  },
  hoverEl: null,
  selectedEl: null,
  setHoverEl: (hoverEl) => {
    if (!sameRef(get().hoverEl, hoverEl)) set({ hoverEl })
  },
  setSelectedEl: (selectedEl) => {
    if (!sameRef(get().selectedEl, selectedEl)) set({ selectedEl })
  },
  flash: null,
  flashEls: (node, els) => set({ flash: { node, els, at: Date.now() } }),
  flashes: null,
  flashMany: (byNode) => set({ flashes: Object.keys(byNode).length ? { byNode, at: Date.now() } : null }),
  compare: null,
  setCompare: (compare) => set({ compare }),
})
