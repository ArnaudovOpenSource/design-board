/** A drawing edited at one width: the frames of its other widths load the document again after every save. */
import { useRef } from "react"
import { create } from "zustand"
import { useStore } from "../store"

const useSaved = create<{ n: Record<string, number> }>(() => ({ n: {} }))

export function drawingSaved(id: string): void {
  useSaved.setState((s) => ({ n: { ...s.n, [id]: (s.n[id] ?? 0) + 1 } }))
}

/** The count for one frame: it stands still while that very frame is being edited (it shows the edits already). */
export function useSavedCount(id: string | undefined, entered: boolean): number {
  const now = useSaved((s) => (id ? (s.n[id] ?? 0) : 0))
  const held = useRef(now)
  if (!entered) held.current = now
  return held.current
}

/** A drawing changed by hand can become longer: its frame takes the height of the fresh picture. */
export function drawingGrew(id: string, width: number, height: number): void {
  const h = Math.round(height)
  const s = useStore.getState()
  const size = s.board.proposals.find((p) => p.id === id)?.sizes?.find((z) => z.w === width)
  if (!size || !Number.isFinite(h) || h < 1 || Math.abs(size.h - h) <= 2) return
  s.updateBoard(
    (d) => {
      const z = d.proposals.find((p) => p.id === id)?.sizes?.find((x) => x.w === width)
      if (z) z.h = h
    },
    { history: false },
  )
}
