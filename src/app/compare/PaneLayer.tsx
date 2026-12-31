/**
 * World-coordinate layer of a Compare pane (inside its React Flow <ViewportPortal>, mounted by
 * canvas/Canvas.tsx in pane mode): where my pointer is in another pane, as a crosshair at the same world
 * point — point at a button in "Captured" and see the same spot under "Calm greens". Constant screen
 * size through 1 / var(--z). The pointer position lives in its own tiny store (it changes 60×/s).
 */
import { create } from "zustand"
import { usePane } from "./pane"

interface PointerState {
  /** index of the pane the pointer is over, null when it is over none */
  pane: number | null
  x: number
  y: number
  set(pane: number | null, x?: number, y?: number): void
}

export const useComparePointer = create<PointerState>()((set, get) => ({
  pane: null,
  x: 0,
  y: 0,
  set(pane, x = 0, y = 0) {
    const s = get()
    if (pane === null ? s.pane === null : s.pane === pane && s.x === x && s.y === y) return
    set({ pane, x, y })
  },
}))

export function ComparePaneLayer() {
  const me = usePane()?.index ?? -1
  const p = useComparePointer((s) => (s.pane !== null && s.pane !== me ? s : null))
  if (!p) return null
  return (
    <div className="lp-cmp-ghost" style={{ left: p.x, top: p.y }} aria-hidden>
      <div className="lp-cmp-ghost-mark" />
    </div>
  )
}
