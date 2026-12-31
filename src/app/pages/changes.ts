/**
 * Changes page: only the screens that changed, each a section with the picture before beside the picture
 * now, the widths of one screen next to each other. What changed is listed in the right panel and
 * numbered on both pictures (designs/ChangeMarks.tsx).
 */
import type { FrameMeta, PageSpec } from "../../shared/types"
import { nodeId } from "../../shared/ids"
import { dayTime } from "../../shared/versions"
import { changedScreens, changeNode, diffKey, useChanges } from "../designs/changes"
import type { CanvasNode } from "../store/contract"
import { inLines } from "./lines"
import type { LayoutContext } from "./types"

const L = { pad: 96, head: 300, pair: 80, variant: 240, gap: 240 } as const

export function layoutChanges(page: PageSpec, ctx: LayoutContext): CanvasNode[] {
  const { manifest: m, filters } = ctx
  const st = useChanges.getState()
  const screens = changedScreens(m, st).filter(({ frame }) => filters.viewports.includes(frame.viewport) && filters.themes.includes(frame.theme))
  const targets = new Map(m.targets.map((t) => [t.id, t]))
  const pages = new Map(m.pages.map((p) => [p.id, p.title]))
  const order = new Map(m.targets.map((t, i) => [t.id, i]))

  const groups = new Map<string, typeof screens>()
  for (const c of screens) {
    const key = c.frame.origin?.kind === "draft" ? `drawn|${c.frame.origin.proposal}` : `${c.frame.target}|${c.frame.state}|${c.frame.locale}`
    groups.set(key, [...(groups.get(key) ?? []), c])
  }
  const sorted = [...groups.entries()].sort((a, b) => (order.get(a[1][0].frame.target) ?? -1) - (order.get(b[1][0].frame.target) ?? -1))

  const many = Object.keys(m.themes).length > 1
  const when = (f: FrameMeta) => (f.origin?.kind === "version" ? dayTime(f.capturedAt) : `now, ${dayTime(f.capturedAt)}`)
  const sections = sorted.map(([key, list]) => {
    const f = list[0].frame
    const body: CanvasNode[] = []
    let x = L.pad as number
    let h = 0
    const words: string[] = []
    for (const c of list.sort((a, b) => b.frame.width - a.frame.width)) {
      const vp = m.viewports[c.frame.viewport]?.label ?? c.frame.viewport
      const variant = many ? `${vp}, ${m.themes[c.frame.theme]?.label ?? c.frame.theme}` : vp
      const d = st.diffs[diffKey(c.before, c.after)]
      words.push(`${variant}: ${d?.state === "ready" ? d.diff.words || "nothing changed" : d?.state === "error" ? "could not be compared" : "comparing…"}`)
      for (const side of ["before", "after"] as const) {
        const s = c[side]
        body.push({
          kind: "frame",
          id: changeNode(c.frame.id, side),
          frame: s.id,
          change: { screen: c.frame.id, side, pair: diffKey(c.before, c.after) },
          x,
          y: L.head,
          w: s.width,
          h: s.height,
          z: 1,
          label: `${side === "before" ? "Before" : "After"} · ${variant}`,
          sublabel: when(s),
        })
        x += s.width + (side === "before" ? L.pair : L.variant)
        h = Math.max(h, s.height)
      }
    }
    const t = targets.get(f.target)
    const section: CanvasNode = {
      kind: "section",
      id: nodeId.section(page.id, key.replace(/[^a-z0-9]+/gi, "-")),
      x: 0,
      y: 0,
      w: x - L.variant + L.pad,
      h: L.head + h + L.pad,
      z: 0,
      eyebrow: f.origin?.kind === "draft" ? "Drawn" : (pages.get(t?.page ?? "") ?? t?.section ?? ""),
      title: f.title,
      description: words.join(".  "),
    }
    return { section, body }
  })

  return inLines(sections, L.gap)
}
