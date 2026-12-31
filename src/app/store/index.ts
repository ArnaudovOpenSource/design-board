/**
 * The one store. Slices are implemented in ./slices (see ./contract.ts).
 * Use `useStore(selector)` in components; `getState()` in event handlers.
 */
import { create } from "zustand"
import type { BoardDoc } from "../../shared/types"
import type { Store } from "./contract"
import { createDataSlice } from "./slices/data"
import { createViewSlice } from "./slices/view"
import { createInspectSlice } from "./slices/inspect"
import { createTokensSlice } from "./slices/tokens"
import { createProposalsSlice } from "./slices/proposals"
import { createAnnotateSlice } from "./slices/annotate"
import { createUiSlice } from "./slices/ui"
import { createCollabSlice } from "./slices/collab"
import { createCompareSlice } from "./slices/compare"
import { mirrorSignature } from "../tweak/mirror"
import { useLiveStore } from "../live/store"

export const useStore = create<Store>()((...a) => ({
  ...createDataSlice(...a),
  ...createViewSlice(...a),
  ...createInspectSlice(...a),
  ...createTokensSlice(...a),
  ...createProposalsSlice(...a),
  ...createAnnotateSlice(...a),
  ...createUiSlice(...a),
  ...createCollabSlice(...a),
  ...createCompareSlice(...a),
}))

/** Board fields a page layout may read (cameras excluded: they change on every pan). Token sets only
 *  feed the Foundations layout: a slider tick must not relayout a 300-node Components page. The active
 *  set is per person (TokensSlice.activeSet), not a board field. */
function layoutInputsChanged(a: BoardDoc, b: BoardDoc, tokenSetsMatter: boolean): boolean {
  return a.positions !== b.positions || a.notes !== b.notes || a.comments !== b.comments || a.proposals !== b.proposals || a.live !== b.live || a.picks !== b.picks || a.work !== b.work || (tokenSetsMatter && a.tokenSets !== b.tokenSets)
}

// Re-run the active page's layout whenever its inputs change (page/filter changes relayout themselves).
useStore.subscribe((s, prev) => {
  if (s.status !== "ready") return
  const kind = s.manifest?.pages.find((p) => p.id === s.page)?.kind
  if (
    s.manifest !== prev.manifest ||
    s.components !== prev.components ||
    s.tokens !== prev.tokens ||
    s.audit !== prev.audit ||
    layoutInputsChanged(s.board, prev.board, kind === "foundations") ||
    // tweak: token sets with a mirror section add sections to screens pages (a value edit does not)
    (kind === "screens" && s.board.tokenSets !== prev.board.tokenSets && mirrorSignature(s.board.tokenSets) !== mirrorSignature(prev.board.tokenSets)) ||
    (kind === "foundations" && s.activeSet !== prev.activeSet)
  ) {
    s.relayout()
  }
})

export type { Store } from "./contract"

// live components: the story index / measured sizes changed → relayout the live page
useLiveStore.subscribe((l, prev) => {
  if (l.layoutRev === prev.layoutRev) return
  const s = useStore.getState()
  if (s.status === "ready" && s.manifest?.pages.find((p) => p.id === s.page)?.kind === "live") s.relayout()
})
