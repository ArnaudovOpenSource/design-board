/**
 * Design tab of the right panel:
 *   (a) nothing selected            → page summary + how to inspect
 *   (b) a frame / clip node selected → frame meta, fidelity compare, actions (inspect, fork, link, PNG)
 *   (c) an element selected          → component chain, classes, typography, fill, stroke, layout,
 *                                      tokens referenced, contrast, matched rules
 *   (d) …inside a proposal           → plus the Edit section (text, classes, inline styles, structure)
 */
import { useStore } from "../store"
import { ElementInfo } from "./design/ElementInfo"
import { FrameInfo, PageSummary } from "./design/FrameInfo"
import { LiveFrameInfo } from "../live/VariantsPanel"
import { ChangesPanel } from "../designs/ChangesPanel"
import { PicksPanel } from "../designs/PicksPanel"
import { WorkPanel } from "../designs/WorkPanel"
import { BesidePanel } from "../designs/BesidePanel"
import { DrawnPanel } from "../designs/DrawnPanel"

export function DesignPanel() {
  const selectedEl = useStore((s) => s.selectedEl)
  const node = useStore((s) => {
    const id = s.entered ?? (s.selection.length === 1 ? s.selection[0] : null)
    const n = id ? s.nodes.find((x) => x.id === id) : undefined
    return n && (n.kind === "frame" || n.kind === "clip") ? n : undefined
  })
  const kind = useStore((s) => s.manifest?.pages.find((p) => p.id === s.page)?.kind)
  const entered = useStore((s) => !!s.entered)
  return (
    <div className="flex h-full min-h-0 flex-col text-2xs text-fg">
      {selectedEl ? (
        <ElementInfo key={`${selectedEl.node}|${selectedEl.el}`} sel={selectedEl} />
      ) : kind === "changes" && !entered ? (
        <ChangesPanel />
      ) : kind === "picks" && !entered ? (
        <PicksPanel />
      ) : kind === "work" && !entered ? (
        <WorkPanel />
      ) : kind === "beside" && !entered ? (
        <BesidePanel />
      ) : kind === "drawn" && !entered && node?.kind !== "frame" ? (
        <DrawnPanel />
      ) : node?.kind === "frame" && node.live ? (
        <LiveFrameInfo key={node.id} node={node} />
      ) : node ? (
        <FrameInfo key={node.id} node={node} />
      ) : (
        <PageSummary />
      )}
    </div>
  )
}
