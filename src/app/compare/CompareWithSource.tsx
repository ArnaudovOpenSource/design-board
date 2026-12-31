/**
 * "Compare with source" for a proposal, one click → compareProposal(id): the Proposals page with the
 * captured source and the proposal framed side by side and both selected (docs/COLLAB.md §8).
 *   - CompareWithSourceButton: the Design panel's Proposal section (mounted by panels/design/FrameInfo.tsx)
 *   - CompareWithSourceChip: on a proposal frame's caption (canvas/nodes.tsx)
 */
import type { MouseEvent as ReactMouseEvent } from "react"
import { Columns2 } from "lucide-react"
import { useStore } from "../store"

function useSourceCaptured(proposalId: string): boolean {
  return useStore((s) => {
    const p = s.board.proposals.find((x) => x.id === proposalId)
    return !!p && !!s.manifest?.frames.some((f) => f.id === p.source)
  })
}

export function CompareWithSourceButton({ proposalId }: { proposalId: string }) {
  const captured = useSourceCaptured(proposalId)
  const compare = useStore((s) => s.compareProposal)
  if (!captured) return null
  return (
    <button
      type="button"
      onClick={() => compare(proposalId)}
      data-tip="The proposal next to its captured source, both selected"
      className="mt-1.5 inline-flex h-7 w-full items-center justify-center gap-1.5 rounded-[5px] bg-panel-2 px-2.5 text-2xs font-medium text-fg hover:bg-active"
    >
      <Columns2 size={12} strokeWidth={1.75} />
      Compare with source
    </button>
  )
}

export function CompareWithSourceChip({ proposalId }: { proposalId: string }) {
  const captured = useSourceCaptured(proposalId)
  if (!captured) return null
  const onClick = (e: ReactMouseEvent) => {
    e.stopPropagation()
    useStore.getState().compareProposal(proposalId)
  }
  return (
    <span
      role="button"
      tabIndex={-1}
      className="lp-badge lp-badge--muted lp-cmp-chip nodrag"
      data-tip="Compare with source"
      onClick={onClick}
      onDoubleClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <Columns2 size={10} strokeWidth={2} />
      Compare
    </span>
  )
}
