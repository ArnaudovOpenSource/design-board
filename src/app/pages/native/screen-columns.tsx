// Column headers of a screens section ("Desktop · Light", "Mobile · Dark"…), shown while zoomed out:
// a 390 px phone frame is ~45 screen px wide at the fit zoom — too narrow for its own caption — so the
// section names its columns once, above the first row, at a constant on-screen size.
import { useCallback, type CSSProperties } from "react"
import { useStore as useFlowStore, type ReactFlowState } from "@xyflow/react"
import type { NativeNodeData } from "../../store/contract"

export interface ScreenColumn {
  /** world px from the node's left edge */
  dx: number
  w: number
  label: string
  sub: string
}

/** Below this zoom per-frame captions of column-headed frames give way to the headers. */
export const COLUMN_HEADER_ZOOM = 0.34
/** World px between a screens section's top edge and its first row (SCREENS.sectionHead). */
export const COLUMN_HEADER_SPACE = 440
/** Headers show while zoomed out AND while they fit under the section's top edge (the section's name
 *  chip sits above that edge — they must not collide). */
export function columnHeadersShown(zoom: number): boolean {
  return zoom < COLUMN_HEADER_ZOOM && zoom * COLUMN_HEADER_SPACE >= 34
}

export function ScreenColumns({ node, cols }: { node: NativeNodeData; cols: ScreenColumn[] }) {
  const shown = useFlowStore(useCallback((s: ReactFlowState) => columnHeadersShown(s.transform[2]), []))
  if (!shown) return null
  return (
    <div className="lp-colheads" style={{ width: node.w, height: node.h }}>
      {cols.map((c) => (
        <div key={`${c.dx}`} className="lp-colhead" style={{ left: c.dx, "--cw": c.w } as CSSProperties} title={`${c.label} · ${c.sub}`}>
          <b>{c.label}</b>
          <span>{c.sub}</span>
        </div>
      ))}
    </div>
  )
}
