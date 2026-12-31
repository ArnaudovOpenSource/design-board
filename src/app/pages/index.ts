/**
 * Page layout dispatcher: turns the loaded data into canvas nodes for one board page.
 * Each page kind has its own layout module. Notes (board.notes) are
 * appended for every page by layoutPage itself; user-dragged positions (board.positions) are
 * applied by the view slice after layout.
 */
import type { PageSpec } from "../../shared/types"
import type { CanvasNode } from "../store/contract"
import type { LayoutContext } from "./types"
import { layoutScreens } from "./screens"
import { layoutComponents } from "./components"
import { layoutFoundations } from "./foundations"
import { layoutAudit } from "./audit"
import { layoutReferences } from "./references"
import { layoutOverview } from "./overview"
import { layoutProposals } from "./proposals"
import { layoutLive } from "./live"
import { layoutChanges } from "./changes"
import { layoutPicks } from "./picks"
import { layoutDrawn } from "./drawn"
import { layoutBeside } from "./beside"
import { layoutWork } from "./work"
import { nodeId } from "../../shared/ids"

function layoutKind(page: PageSpec, ctx: LayoutContext): CanvasNode[] {
  switch (page.kind) {
    case "screens":
      return layoutScreens(page, ctx)
    case "components":
      return layoutComponents(page, ctx)
    case "foundations":
      return layoutFoundations(page, ctx)
    case "audit":
      return layoutAudit(page, ctx)
    case "references":
      return layoutReferences(page, ctx)
    case "overview":
      return layoutOverview(page, ctx)
    case "proposals":
      return layoutProposals(page, ctx)
    case "live":
      return layoutLive(page, ctx)
    case "changes":
      return layoutChanges(page, ctx)
    case "picks":
      return layoutPicks(page, ctx)
    case "drawn":
      return layoutDrawn(page, ctx)
    case "beside":
      return layoutBeside(page, ctx)
    case "work":
      return layoutWork(page, ctx)
    default:
      return []
  }
}

export function layoutPage(page: PageSpec, ctx: LayoutContext): CanvasNode[] {
  let nodes: CanvasNode[]
  try {
    nodes = [...layoutKind(page, ctx)]
  } catch (err) {
    // one broken page layout must not take the whole board down
    console.error(`[design-board] layout of "${page.id}" (${page.kind}) failed`, err)
    nodes = [
      {
        kind: "label",
        id: nodeId.native(page.id, "layout-error"),
        x: 0,
        y: 0,
        w: 720,
        h: 160,
        title: `This page could not be laid out`,
        description: err instanceof Error ? err.message : String(err),
        z: 1,
      },
    ]
  }
  for (const n of ctx.board.notes) {
    if (n.page !== page.id) continue
    nodes.push({ kind: "note", id: nodeId.note(n.id), note: n.id, x: n.x, y: n.y, w: n.w, h: n.h, draggable: true, z: 2 })
  }
  return nodes
}

export type { LayoutContext } from "./types"
