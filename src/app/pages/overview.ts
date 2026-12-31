/** Overview page: one cover board (project, capture, numbers, how to read the board, page list). */
import { nodeId } from "../../shared/ids"
import type { PageSpec } from "../../shared/types"
import type { CanvasNode } from "../store/contract"
import type { LayoutContext } from "./types"
import { measureCover } from "./native/overview-board"

export function layoutOverview(page: PageSpec, ctx: LayoutContext): CanvasNode[] {
  const { w, h } = measureCover(ctx.manifest)
  return [{ kind: "native", id: nodeId.native(page.id, "cover"), x: 0, y: 0, w, h, render: "overview.cover", props: { title: "Cover" }, z: 1 }]
}
