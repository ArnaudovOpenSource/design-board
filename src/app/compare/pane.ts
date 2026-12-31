/**
 * Pane context of the Compare view (docs/COLLAB.md §8). Every pane renders the same laid-out nodes
 * in its own React Flow instance; node views read this context to show the pane's token set: its
 * override CSS in live frames, its re-rendered thumbnails (compare/renders.ts), its share of the
 * live-iframe budget. Outside the Compare view there is no context (usePane() → null) and node views
 * read the store exactly as before.
 */
import { createContext, useContext } from "react"

export interface PaneInfo {
  /** "a" | "b" | "c" — stable within one Compare view */
  id: string
  /** 0 = the first (left) pane: it hosts the comment pins */
  index: number
  /** token set shown in this pane, null = the captured tokens */
  setId: string | null
  /** CSS of that set (buildOverrideCss), "" for the captured tokens */
  overrideCss: string
  /** live iframes this pane may mount: its share of LIVE_BUDGET, the same in every pane, so a frame is
   *  live in all panes or in none (a comparison never puts live DOM next to a bitmap) */
  liveBudget: number
  /** the set's name for labels ("Captured tokens" when setId is null) */
  label: string
}

export const PaneContext = createContext<PaneInfo | null>(null)

/** The pane this component renders in, or null on the normal canvas. */
export function usePane(): PaneInfo | null {
  return useContext(PaneContext)
}

/** Key of a pane re-render: `<render key>@<set id>` (render key = frame id or `proposal:<id>`). */
export function paneRenderKey(renderKey: string, setId: string | null): string {
  return `${renderKey}@${setId ?? ""}`
}
