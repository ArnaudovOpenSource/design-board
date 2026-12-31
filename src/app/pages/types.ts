import type { AuditReport, BoardDoc, ComponentsIndex, Manifest, TokensFile } from "../../shared/types"
import type { ViewFilters } from "../store/contract"

export interface LayoutContext {
  manifest: Manifest
  components: ComponentsIndex | null
  tokens: TokensFile | null
  audit: AuditReport | null
  board: BoardDoc
  filters: ViewFilters
  /** the viewer's active token set (per person — TokensSlice.activeSet), null = captured tokens */
  activeSet: string | null
  /** live components: bumps when the story index or a measured size changed (the live page reads
   *  live/store.ts directly). Additive (live). */
  liveRev?: number
}
