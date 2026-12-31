/** The changed places of one picture on the Changes page: framed, numbered like the list in the panel. */
import { memo, type CSSProperties } from "react"
import type { ChangeKind } from "../../shared/types"
import { useScreenWidthAtLeast } from "../canvas/lod"
import { showChange, useChanges } from "./changes"

export const toneOf = (k: ChangeKind) => (k === "added" ? "new" : k === "removed" ? "gone" : "changed")

export const ChangeMarks = memo(function ChangeMarks({ change, w }: { change: { screen: string; side: "before" | "after"; pair: string }; w: number }) {
  // far away the frames are enough: the numbers would cover the picture
  const numbers = useScreenWidthAtLeast(w, 230)
  const d = useChanges((s) => s.diffs[change.pair])
  const at = useChanges((s) => (s.at?.frame === change.screen ? s.at.n : null))
  if (d?.state !== "ready") return null
  return (
    <div className="lp-marks" data-picked={at !== null ? "" : undefined}>
      {d.diff.changes.map((c) => {
        const all = c[change.side]
        const on = at === c.n
        // the whole set only for the change pointed at: a colour used everywhere would cover the page
        const boxes = on ? all : all.slice(0, 12)
        return boxes.map((r, i) => (
          <div key={`${c.n}-${i}`} className="lp-mark" data-tone={toneOf(c.kind)} data-on={on ? "" : undefined} style={{ left: r[0], top: r[1], width: Math.max(2, r[2]), height: Math.max(2, r[3]) } as CSSProperties}>
            {i === 0 && numbers && (
              <button
                type="button"
                className="lp-mark-n nodrag"
                title={c.say}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation()
                  showChange(change.screen, c.n, d.diff)
                }}
              >
                {c.n}
              </button>
            )}
          </div>
        ))
      })}
    </div>
  )
})
