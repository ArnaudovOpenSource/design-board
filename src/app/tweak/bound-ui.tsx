/**
 * Canvas pieces of a section bound to a token set: the bar under the section title ("colours from:
 * Experiment 1", Experiment / Shipped, Tweak, Compare), the tag in the zoomed-out section chip, the
 * caption badge of a frame flipped to the shipped colours, and the thumbnail hook of bound frames.
 */
import { memo, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react"
import { Columns2, Palette, SlidersHorizontal } from "lucide-react"
import { useStore } from "../store"
import { usePane } from "../compare/pane"
import { boundKey, useBoundRenders } from "./renders"
import { openTweak, toggleShipped, useTweak } from "./state"
import "./tweak.css"

/** "Experiment 1 · dark rail + off-white" → "Experiment 1" (the full name is the tooltip). */
export function shortSetName(name: string): string {
  return name.split(" · ")[0]?.trim() || name
}

/** The render of a bound frame (canvas only): `pending` while its first render is on the way. */
export function useBoundThumb(frame: string, setId: string | undefined): { url: string | undefined; pending: boolean } | null {
  const url = useBoundRenders((s) => (setId ? s.thumbs[boundKey(frame, setId)] : undefined))
  const shipped = useTweak((t) => (setId ? !!t.shipped[setId] : false))
  const exists = useStore((s) => (setId ? s.board.tokenSets.some((t) => t.id === setId) : false))
  const empty = useStore((s) => {
    if (!setId) return true
    const set = s.board.tokenSets.find((t) => t.id === setId)
    return !set || (!Object.keys(set.overrides ?? {}).length && !Object.keys(set.added ?? {}).length)
  })
  if (!setId) return null
  if (shipped || !exists || empty) return { url: undefined, pending: false }
  return { url, pending: !url }
}

const stop = (e: ReactPointerEvent | ReactMouseEvent) => e.stopPropagation()

/** Experiment | Shipped — one click flips every frame of the bound set (for me only). */
export function BeforeAfter({ setId, size = "md" }: { setId: string; size?: "sm" | "md" }) {
  const shipped = useTweak((t) => !!t.shipped[setId])
  return (
    <div className="tw-seg" data-size={size} role="radiogroup" aria-label="Colours shown">
      <button type="button" role="radio" aria-checked={!shipped} data-on={!shipped ? "" : undefined} onClick={() => toggleShipped(setId, false)} title="Show the experiment's colours">
        Experiment
      </button>
      <button type="button" role="radio" aria-checked={shipped} data-on={shipped ? "" : undefined} onClick={() => toggleShipped(setId, true)} title="Show the colours the app ships with today (only on your screen)">
        Shipped
      </button>
    </div>
  )
}

/** Opens the Compare view: shipped colours left, the set right, on this section. */
export function compareWithShipped(setId: string, sectionNode?: string): void {
  const s = useStore.getState()
  toggleShipped(setId, false)
  // the panel folds to its header so it does not cover the right pane
  if (useTweak.getState().panelSet) useTweak.setState({ folded: true })
  if (sectionNode) s.focusNode(sectionNode)
  setTimeout(() => useStore.getState().openCompare([null, setId]), sectionNode ? 420 : 0)
}

export const BoundSectionBar = memo(function BoundSectionBar({ nodeId, setId, mirrorOf }: { nodeId: string; setId: string; mirrorOf?: string }) {
  const set = useStore((s) => s.board.tokenSets.find((t) => t.id === setId))
  const panelOpen = useTweak((t) => t.panelSet === setId)
  const pending = useBoundRenders((r) => r.pending[setId] ?? 0)
  const pane = usePane()
  if (pane) {
    // in a Compare pane the pane's own set paints every frame
    return (
      <div className="tw-bar-anchor">
        <div className="tw-bar">
          <span className="tw-bar-from">
            <Palette size={13} strokeWidth={2} />
            colours in this pane: <b>{pane.setId ? shortSetName(pane.label) : "shipped"}</b>
          </span>
        </div>
      </div>
    )
  }
  return (
    <div className="tw-bar-anchor">
      <div className="tw-bar nodrag nopan" onPointerDown={stop} onClick={stop} onDoubleClick={stop}>
        <span className="tw-bar-from" title={set ? `Every frame here renders with the token set “${set.name}”, whatever set you have on` : `Token set “${setId}” is not on this board`}>
          <Palette size={13} strokeWidth={2} />
          colours from: <b>{set ? shortSetName(set.name) : `missing set ${setId}`}</b>
          {mirrorOf && <span className="tw-bar-dim">· screens of {shortSetName(mirrorOf)}</span>}
        </span>
        {set && (
          <>
            <BeforeAfter setId={setId} />
            <button type="button" className="tw-btn" data-on={panelOpen ? "" : undefined} onClick={() => (panelOpen ? useTweak.setState({ panelSet: null }) : openTweak(setId))} title="Tweak this experiment's colours">
              <SlidersHorizontal size={13} />
              Tweak colours
            </button>
            <button type="button" className="tw-btn" onClick={() => compareWithShipped(setId, nodeId)} title="Side by side: shipped colours left, this experiment right">
              <Columns2 size={13} />
              Compare with shipped
            </button>
            {pending > 0 && <span className="tw-bar-dim">Updating {pending} thumbnail{pending === 1 ? "" : "s"}…</span>}
          </>
        )}
      </div>
    </div>
  )
})

/** In the zoomed-out section chip. */
export function BoundSectionChip({ setId }: { setId: string }) {
  const name = useStore((s) => s.board.tokenSets.find((t) => t.id === setId)?.name)
  const shipped = useTweak((t) => !!t.shipped[setId])
  const pane = usePane()
  if (pane) return <i className="tw-chip-tag">{pane.setId ? `colours: ${shortSetName(pane.label)}` : "shipped colours"}</i>
  return (
    <i className="tw-chip-tag" data-shipped={shipped ? "" : undefined}>
      {shipped ? "shipped colours" : `colours from: ${name ? shortSetName(name) : setId}`}
    </i>
  )
}

/** Frame caption: says when a bound frame shows the shipped colours instead of its set. */
export function BoundFrameBadge({ setId }: { setId: string }) {
  const shipped = useTweak((t) => !!t.shipped[setId])
  if (!shipped) return null
  return (
    <span className="lp-badge tw-badge-shipped" title="You flipped this section to the shipped colours">
      Shipped
    </span>
  )
}

/** Tokens tab: the active set does not repaint sections bound to a set — say so on pages that have them. */
export function BoundSetsHint() {
  const names = useStore((s) => {
    const ids = new Set<string>()
    for (const n of s.nodes) if (n.kind === "section" && n.tokenSet) ids.add(n.tokenSet)
    return [...ids].map((id) => shortSetName(s.board.tokenSets.find((t) => t.id === id)?.name ?? id)).join(", ")
  })
  if (!names) return null
  return (
    <div className="tw-hint-box">
      <Palette size={12} />
      <span>
        Sections showing “colours from: {names}” keep their own colours whatever set is on here. Select one (or press its <b>Tweak colours</b>) to change them.
      </span>
    </div>
  )
}
