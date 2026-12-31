/**
 * Choose page: one group per question, its options side by side, each whole on every width it has. A
 * chosen option stays in the group; the others stand in "Not chosen" next to it. Options that are pieces of
 * a page (wide and low) stand under each other, so that the whole group is large enough to judge by eye.
 */
import type { PageSpec, PickGroup, PickOption } from "../../shared/types"
import { nodeId, parseRef } from "../../shared/ids"
import { chosenOf, notChosenOf, openOf } from "../../shared/picks"
import { pickNode, pickState } from "../designs/picks"
import type { CanvasNode } from "../store/contract"
import { bestColumns, VIEW } from "./columns"
import type { LayoutContext } from "./types"

const L = { pad: 96, frames: 64, option: 240, bar: 200, beside: 160, gap: 320 } as const

export function layoutPicks(page: PageSpec, ctx: LayoutContext): CanvasNode[] {
  const { manifest: m, board } = ctx
  const frames = new Map(m.frames.map((f) => [f.id, f]))
  const proposals = new Map(board.proposals.map((p) => [p.id, p]))
  const waiting = (g: PickGroup) => (openOf(g).length ? 0 : 1)
  const groups = [...(board.picks ?? [])].sort((a, b) => waiting(a) - waiting(b) || b.updatedAt.localeCompare(a.updatedAt))

  /** the frames of one option at (0, 0), its bar above them */
  const block = (g: PickGroup, o: PickOption) => {
    const nodes: CanvasNode[] = []
    let x = 0
    let h = 0
    // a drawing brings every width it has
    const refs = o.frames.flatMap((ref) => {
      const p = ref.includes("@") ? undefined : proposals.get(parseRef(ref).proposal ?? "")
      return p?.sizes ? p.sizes.map((s) => `${ref}@${s.w}`) : [ref]
    })
    refs.forEach((ref, i) => {
      const r = parseRef(ref)
      const p = r.proposal ? proposals.get(r.proposal) : undefined
      const size = r.width ? p?.sizes?.find((s) => s.w === r.width) : undefined
      const source = size?.frame ?? p?.source ?? r.frame ?? ref
      const meta = frames.get(source)
      const w = meta?.width ?? 1440
      const fh = size?.h ?? meta?.height ?? 900
      nodes.push({
        kind: "frame",
        id: pickNode(g.id, o.id, i),
        frame: source,
        ...(r.proposal ? { proposal: r.proposal, ...(r.width && r.width !== p?.sizes?.[0].w ? { at: r.width } : {}) } : {}),
        x,
        y: 0,
        w,
        h: fh,
        z: 1,
        label: (meta && m.viewports[meta.viewport]?.label) || `${w} wide`,
        sublabel: `${w} × ${fh}`,
      })
      x += w + L.frames
      h = Math.max(h, fh)
    })
    const w = Math.max(0, x - L.frames)
    nodes.push({ kind: "native", id: pickNode(g.id, o.id, "bar"), render: "pick.bar", props: { group: g.id, option: o.id, title: `${o.label}${o.title ? `, ${o.title}` : ""}` }, x: 0, y: -L.bar, w, h: L.bar, z: 1 })
    return { nodes, w, h }
  }

  const out: CanvasNode[] = []
  let y = 0
  for (const g of groups) {
    const yes = chosenOf(g)
    const main = yes ? [yes] : openOf(g)
    const parts: { id: string; title: string; eyebrow: string; description?: string; options: PickOption[] }[] = []
    if (main.length) parts.push({ id: g.id, title: g.title, eyebrow: pickState(g), description: g.question, options: main })
    const no = notChosenOf(g)
    if (no.length) parts.push({ id: main.length ? `${g.id}:no` : g.id, title: main.length ? "Not chosen" : g.title, eyebrow: main.length ? g.title : pickState(g), options: no })
    const tall = Math.max(...g.options.map((o) => block(g, o).h), 900)
    const fit = bestColumns(parts.flatMap((p) => p.options).map((o) => block(g, o)), L.option, L.pad)
    // room for the title and for the constant-size bars also when the whole group is in view
    const head = Math.max(680, 480 + tall * 0.08, VIEW.head / fit.zoom)
    const between = Math.max(L.bar + L.pad, VIEW.bar / fit.zoom)
    let x = 0
    let bottom = 0
    for (const part of parts) {
      let cx = x + L.pad
      let cy = 0
      let line = 0
      let right = cx
      let low = 0
      const body: CanvasNode[] = []
      part.options.forEach((o, i) => {
        const b = block(g, o)
        if (i && i % fit.columns === 0) {
          cy += line + between
          cx = x + L.pad
          line = 0
        }
        for (const n of b.nodes) body.push({ ...n, x: n.x + cx, y: n.y + y + head + cy })
        right = Math.max(right, cx + b.w)
        cx += b.w + L.option
        line = Math.max(line, b.h)
        low = cy + line
      })
      bottom = Math.max(bottom, low)
      const w = right + L.pad - x
      out.push({ kind: "section", id: nodeId.section(page.id, part.id), x, y, w, h: head + low + L.pad, z: 0, title: part.title, eyebrow: part.eyebrow, description: part.description }, ...body)
      x += w + L.beside
    }
    y += head + bottom + L.pad + L.gap
  }
  return out
}
