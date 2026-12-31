/**
 * The board's own pages: they are not in a project's config. The app adds them to the captured pages
 * (withBoardPages); the server uses the ids for links.
 */
import type { FrameOrigin, Manifest, PageSpec } from "./types"

export const PICKS_PAGE = "board-choose"
export const CHANGES_PAGE = "board-changes"
export const WORK_PAGE = "board-work"
export const DRAWN_PAGE = "board-drawn"
export const BESIDE_PAGE = "board-beside"

/** The page a frame of extras.json is shown on. */
export const ORIGIN_PAGE: Record<FrameOrigin["kind"], string> = { version: CHANGES_PAGE, draft: DRAWN_PAGE, reference: BESIDE_PAGE }

export const BOARD_PAGES: PageSpec[] = [
  { id: WORK_PAGE, title: "Work", kind: "work", description: "Every screen by its state of work" },
  { id: PICKS_PAGE, title: "Choose", kind: "picks", description: "Several designs of one screen, side by side, each whole: say which one" },
  { id: CHANGES_PAGE, title: "Changes", kind: "changes", description: "Only the screens that changed, before beside after, and what changed in words" },
  { id: DRAWN_PAGE, title: "Drawn", kind: "drawn", description: "New frames drawn on the board, changed by hand or by the agent" },
  { id: BESIDE_PAGE, title: "Beside", kind: "beside", description: "Pages of other sites, frozen beside your screens and measured against them" },
]

/** The captured pages with the board's own first. Page ids of a config win. */
export function withBoardPages(m: Manifest): Manifest {
  const have = new Set(m.pages.map((p) => p.id))
  return { ...m, pages: [...BOARD_PAGES.filter((p) => !have.has(p.id)), ...m.pages] }
}
