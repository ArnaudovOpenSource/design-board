/**
 * Canvas overlay (mounted by App.tsx inside the canvas <main>, absolutely positioned over it),
 * docs/COLLAB.md §4–§5:
 *  - while following someone: a 2 px frame in their colour around the canvas and the pill
 *    "Following Mira · Esc to stop" at the top centre (its × stops — the only thing that takes the
 *    pointer);
 *  - inside a proposal someone else is editing: "Mira is editing this proposal — your saves may
 *    conflict" under it.
 */
import { proposalOf } from "../../shared/ids"
import type { CSSProperties } from "react"
import { X } from "lucide-react"
import { useStore } from "../store"
import { useEditors } from "./EditingBadge"
import { inkOn } from "./peers"
import { Avatar } from "./ui"
import "./collab.css"

function ProposalEditors({ id }: { id: string }) {
  const editors = useEditors({ kind: "proposal", id })
  if (!editors.length) return null
  const first = editors[0]
  const names = editors.length === 1 ? first.name : `${editors.slice(0, -1).map((e) => e.name).join(", ")} and ${editors[editors.length - 1].name}`
  return (
    <div className="lp-edit-banner lp-anim-in" role="status">
      <Avatar name={first.name} color={first.color} size={16} />
      <span>
        <b className="font-semibold">{names}</b> {editors.length === 1 ? "is" : "are"} editing this proposal — your saves may conflict
      </span>
    </div>
  )
}

export function FollowOverlay() {
  const leader = useStore((s) => (s.following ? s.peers[s.following] : undefined))
  const name = leader?.name
  const color = leader?.color
  const enteredProposal = useStore((s) => proposalOf(s.entered))
  const following = !!leader
  if (!following && !enteredProposal) return null
  const style = color ? ({ "--c": color, "--ink": inkOn(color) } as CSSProperties) : undefined
  return (
    <>
      {following && <div className="lp-follow-frame" style={style} aria-hidden />}
      <div className="lp-follow-pills" data-collab-ui="">
        {following && (
          <div className="lp-follow-pill lp-anim-in" style={style} role="status">
            <span>
              Following {name} · Esc to stop
            </span>
            <button type="button" aria-label={`Stop following ${name}`} data-tip="Stop following" data-tip-kbd="Esc" onClick={() => useStore.getState().follow(null)}>
              <X size={12} strokeWidth={2.25} />
            </button>
          </div>
        )}
        {enteredProposal && !following && <ProposalEditors id={enteredProposal} />}
      </div>
    </>
  )
}
