/** Drawn page: every drawing with all its widths next to each other, the newest first. */
import type { PageSpec } from "../../shared/types"
import { nodeId } from "../../shared/ids"
import { dayTime } from "../../shared/versions"
import { workLabel, workOf } from "../../shared/work"
import type { CanvasNode } from "../store/contract"
import { inLines } from "./lines"
import type { LayoutContext } from "./types"

const L = { pad: 96, head: 300, frame: 80, gap: 240 } as const

export function layoutDrawn(page: PageSpec, ctx: LayoutContext): CanvasNode[] {
  const { manifest: m, board } = ctx
  const list = board.proposals.filter((p) => p.sizes?.length).sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  return inLines(
    list.map((p) => {
      const body: CanvasNode[] = []
      let x: number = L.pad
      let h = 0
      p.sizes!.forEach((s, i) => {
        const meta = m.frames.find((f) => f.id === s.frame)
        body.push({
          kind: "frame",
          id: i ? nodeId.proposalAt(p.id, s.w) : nodeId.proposal(p.id),
          frame: s.frame,
          proposal: p.id,
          ...(i ? { at: s.w } : {}),
          x,
          y: L.head,
          w: s.w,
          h: s.h,
          z: 1,
          label: (meta && m.viewports[meta.viewport]?.label) || `${s.w} wide`,
          sublabel: `${s.w} × ${s.h}`,
        })
        x += s.w + L.frame
        h = Math.max(h, s.h)
      })
      const section: CanvasNode = {
        kind: "section",
        id: nodeId.section(page.id, p.id),
        x: 0,
        y: 0,
        w: Math.max(x - L.frame + L.pad, 760),
        h: L.head + h + L.pad,
        z: 0,
        eyebrow: workLabel(workOf(board, `proposal:${p.id}`)),
        title: p.title,
        description: p.notes || `${p.author ? `Drawn by ${p.author}, ` : ""}${dayTime(p.createdAt)}${p.brand ? `, with the values of ${p.brand}` : ""}`,
      }
      return { section, body }
    }),
    L.gap,
  )
}
