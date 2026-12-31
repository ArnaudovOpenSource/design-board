/** Beside page: a page of another site next to one of his screens, width by width, yours first. */
import type { FrameMeta, Manifest, PageSpec, ReferenceOrigin } from "../../shared/types"
import { nodeId } from "../../shared/ids"
import type { CanvasNode } from "../store/contract"
import { inLines } from "./lines"
import type { LayoutContext } from "./types"

const L = { pad: 96, head: 300, pair: 80, width: 240, gap: 240 } as const

export interface ReferenceGroup {
  id: string
  title: string
  url: string
  beside?: string
  /** widest first; `yours` = the frame of his screen nearest in width */
  pairs: { theirs: FrameMeta; yours?: FrameMeta }[]
}

const originOf = (f: FrameMeta) => f.origin as ReferenceOrigin

export function referenceGroups(m: Manifest | null): ReferenceGroup[] {
  const by = new Map<string, FrameMeta[]>()
  for (const f of m?.frames ?? []) if (f.origin?.kind === "reference") by.set(f.origin.group, [...(by.get(f.origin.group) ?? []), f])
  return [...by.entries()]
    .sort((a, b) => b[1][0].capturedAt.localeCompare(a[1][0].capturedAt))
    .map(([id, list]) => {
      const { beside, url } = originOf(list[0])
      const mine = beside ? m!.frames.filter((f) => f.target === beside && f.state === "default" && !f.origin) : []
      return {
        id,
        title: list[0].title,
        url,
        beside,
        pairs: [...list]
          .sort((a, b) => b.width - a.width)
          .map((theirs) => {
            const near = [...mine].sort((a, b) => Math.abs(a.width - theirs.width) - Math.abs(b.width - theirs.width))[0]
            return { theirs, ...(near && Math.abs(near.width - theirs.width) < 400 ? { yours: near } : {}) }
          }),
      }
    })
}

export const besideNode = (group: string, side: "yours" | "theirs", width: number) => `beside:${group}:${side}:${width}`

export function layoutBeside(page: PageSpec, ctx: LayoutContext): CanvasNode[] {
  const m = ctx.manifest
  return inLines(
    referenceGroups(m).map((g) => {
      const body: CanvasNode[] = []
      let x: number = L.pad
      let h = 0
      const target = m.targets.find((t) => t.id === g.beside)
      for (const { theirs, yours } of g.pairs) {
        for (const [side, f] of [["yours", yours], ["theirs", theirs]] as const) {
          if (!f) continue
          body.push({ kind: "frame", id: besideNode(g.id, side, theirs.width), frame: f.id, x, y: L.head, w: f.width, h: f.height, z: 1, label: side === "yours" ? `Yours · ${target?.section ?? f.title}` : `Theirs · ${g.title}`, sublabel: `${f.width} × ${f.height}` })
          x += f.width + (side === "yours" ? L.pair : L.width)
          h = Math.max(h, f.height)
        }
      }
      const section: CanvasNode = {
        kind: "section",
        id: nodeId.section(page.id, g.id),
        x: 0,
        y: 0,
        w: x - L.width + L.pad,
        h: L.head + h + L.pad,
        z: 0,
        eyebrow: g.url.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, ""),
        title: target ? `${target.section}, ${target.title}, beside ${g.title}` : g.title,
        description: target ? undefined : "Not beside one of your screens yet: choose one in the panel on the right.",
      }
      return { section, body }
    }),
    L.gap,
  )
}
