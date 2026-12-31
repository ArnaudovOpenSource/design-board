/** What is selected, resolved to frames and elements for `design-board selection` (sent with the presence of this tab). */
import type { Picked } from "../../shared/types"
import type { CanvasNode, Store } from "../store/contract"

function ofNode(n: CanvasNode): Picked {
  if (n.kind === "frame") return { node: n.id, label: n.label.slice(0, 200), kind: "frame", frame: n.frame, ...(n.proposal ? { proposal: n.proposal } : {}), ...(n.at ? { at: n.at } : {}) }
  if (n.kind === "clip") return { node: n.id, label: (n.label ?? "").slice(0, 200), kind: "clip", frame: n.frame, rect: n.rect }
  const label = n.kind === "section" || n.kind === "label" ? n.title : n.kind
  return { node: n.id, label: String(label ?? n.kind).slice(0, 200), kind: "other" }
}

export function pickedNow(s: Store): Picked[] {
  const e = s.selectedEl
  if (e) {
    const n = s.nodes.find((x) => x.id === e.node)
    if (n) return [{ ...ofNode(n), kind: "element", el: e.el, rect: e.rect }]
  }
  const ids = new Set(s.selection.slice(0, 10))
  return s.nodes.filter((n) => ids.has(n.id)).map(ofNode)
}
