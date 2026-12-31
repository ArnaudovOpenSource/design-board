/**
 * Components page: one section per component (spec sheets first, then by instance count), each
 * holding its variants as clips of the exemplar frame — light exemplar with its themed twin(s)
 * beside it — in rows that wrap at ~2400 px. Sections fill balanced columns, newspaper order.
 */
import { nodeId, slug } from "../../shared/ids"
import type { ComponentEntry, FrameMeta, PageSpec, Rect } from "../../shared/types"
import type { CanvasNode, ClipNodeData } from "../store/contract"
import type { LayoutContext } from "./types"
import { BOARD_GAP, LABEL_H, SECTION_PAD, bodyTop, packColumns, pageHeaderNode, rnd, sectionTop, type Size } from "./native/layout-kit"
import { GROUP_HEADER_H } from "./native/common"
import { contextBox } from "./native/frame-data"
import { fmtInt, plural } from "./native/format"

const ROW_MAX = 2400
const PAIR_GAP = 56
const TWIN_GAP = 16
const ROW_GAP = 48
const MIN_SIDE = 24
const MAX_W = 1440
const MAX_H = 1200
const MIN_SECTION_W = 640

interface ClipGeom {
  rect: Rect
  w: number
  h: number
}

/** Clip crop + display size: tiny instances get context up to 24 px, big ones scale down to 1440 × 1200. */
export function clipGeom(rect: Rect, frame: FrameMeta | undefined): ClipGeom {
  let r: Rect = { x: rect.x, y: rect.y, w: Math.max(rect.w, 1), h: Math.max(rect.h, 1) }
  if (r.w < MIN_SIDE || r.h < MIN_SIDE) {
    const fw = frame?.width ?? r.x + Math.max(r.w, MIN_SIDE) + MIN_SIDE
    const fh = frame?.height ?? r.y + Math.max(r.h, MIN_SIDE) + MIN_SIDE
    r = contextBox(r, MIN_SIDE, MIN_SIDE, fw, fh, 0)
  }
  // small instances (a 77 × 32 chip) are shown enlarged (up to 3×) so the section is not mostly chrome;
  // they go live (sharp) as soon as they are on screen at that size
  const longest = Math.max(r.w, r.h)
  const up = longest < 160 ? Math.min(3, 160 / longest) : 1
  const s = Math.min(up, MAX_W / r.w, MAX_H / r.h)
  return { rect: r, w: Math.round(r.w * s), h: Math.round(r.h * s) }
}

interface Pair {
  clips: { id: string; frame: string; geom: ClipGeom; label: string; sublabel?: string }[]
  w: number
  h: number
}

interface SectionPlan extends Size {
  comp: ComponentEntry
  rows: { pairs: Pair[]; w: number; h: number }[]
  eyebrow: string
  description: string
  top: number
}

function planSection(c: ComponentEntry, frames: Map<string, FrameMeta>, themeLabel: (t: string) => string): SectionPlan {
  // a 0 × 0 exemplar (an instance that was never rendered) would show a corner of its frame
  const shown = c.variants.filter((v) => v.exemplar.rect.w > 0 && v.exemplar.rect.h > 0)
  const pairs: Pair[] = shown.map((v, k) => {
    const ex = frames.get(v.exemplar.frame)
    const g = clipGeom(v.exemplar.rect, ex)
    const clips: Pair["clips"] = [
      {
        id: nodeId.clip(c.name, v.sig, ex?.theme ?? "default"),
        frame: v.exemplar.frame,
        geom: g,
        label: `#${k + 1} · ${fmtInt(v.count)}×`,
        sublabel: `${Math.round(v.exemplar.rect.w)} × ${Math.round(v.exemplar.rect.h)}`,
      },
    ]
    for (const [theme, tw] of Object.entries(v.themed ?? {})) {
      if (theme === ex?.theme) continue
      clips.push({ id: nodeId.clip(c.name, v.sig, theme), frame: tw.frame, geom: clipGeom(tw.rect, frames.get(tw.frame)), label: themeLabel(theme) })
    }
    const w = clips.reduce((s, cl) => s + cl.geom.w, 0) + TWIN_GAP * (clips.length - 1)
    const h = Math.max(...clips.map((cl) => cl.geom.h)) + LABEL_H
    return { clips, w, h }
  })
  const rows: SectionPlan["rows"] = []
  let cur: SectionPlan["rows"][number] = { pairs: [], w: 0, h: 0 }
  for (const p of pairs) {
    const add = (cur.pairs.length ? PAIR_GAP : 0) + p.w
    if (cur.pairs.length && cur.w + add > ROW_MAX) {
      rows.push(cur)
      cur = { pairs: [], w: 0, h: 0 }
    }
    cur.w += (cur.pairs.length ? PAIR_GAP : 0) + p.w
    cur.h = Math.max(cur.h, p.h)
    cur.pairs.push(p)
  }
  if (cur.pairs.length) rows.push(cur)
  const contentW = Math.max(0, ...rows.map((r) => r.w))
  const contentH = rows.reduce((s, r) => s + r.h, 0) + ROW_GAP * Math.max(0, rows.length - 1)
  const eyebrow = `${c.kind} · ${plural(c.instanceCount, "instance")} · ${plural(c.frameCount, "frame")}`
  // wide enough for the head: eyebrow (22 px caps) and title (56 px) on one line each
  const headW = Math.max(eyebrow.length * 16.8, c.name.length * 31) + SECTION_PAD * 2
  const w = Math.max(MIN_SECTION_W, Math.min(headW, 1400), contentW + SECTION_PAD * 2)
  const files = c.files.length > 2 ? `${c.files.slice(0, 2).join(", ")} +${c.files.length - 2}` : c.files.join(", ")
  const themed = c.variants.some((v) => v.themed && Object.keys(v.themed).length)
  const description = `${plural(c.variants.length, "variant")}${themed ? " with themed twins" : ""}${files ? ` · ${files}` : ""}`
  const top = sectionTop(w, c.name, eyebrow, description)
  return { comp: c, rows, w, h: top + contentH + SECTION_PAD, eyebrow, description, top }
}

export function layoutComponents(page: PageSpec, ctx: LayoutContext): CanvasNode[] {
  const { manifest, components } = ctx
  const frames = new Map(manifest.frames.map((f) => [f.id, f]))
  const themeLabel = (t: string) => manifest.themes[t]?.label ?? t
  const all = (components?.components ?? []).filter((c) => c.variants.length > 0)
  const byCount = (a: ComponentEntry, b: ComponentEntry) => b.instanceCount - a.instanceCount || a.name.localeCompare(b.name)
  const specimens = all.filter((c) => c.kind === "specimen").sort(byCount)
  // page shells and providers (boxes the size of the frame) would fill the first screen with whole
  // pages: they get their own group at the end
  const shells = all.filter((c) => c.kind !== "specimen" && c.pageSized).sort(byCount)
  const primitives = all.filter((c) => c.kind === "primitive" && !c.pageSized).sort(byCount)
  const composites = all.filter((c) => c.kind === "composite" && !c.pageSized).sort(byCount)

  const groups = [
    ...(specimens.length ? [{ key: "spec-sheets", title: "Spec sheets", description: "Catalog specimens rendered by the app itself.", list: specimens }] : []),
    ...(primitives.length ? [{ key: "primitives", title: "Primitives", description: "Design-system building blocks (components.primitiveGlobs).", list: primitives }] : []),
    ...(composites.length ? [{ key: "composites", title: "Composites", description: "Product components built from the primitives.", list: composites }] : []),
    ...(shells.length ? [{ key: "page-shells", title: "Page shells & providers", description: "Their boxes cover about the whole frame — pages, layouts, context providers.", list: shells }] : []),
  ]

  const plans = groups.map((g) => ({ ...g, sections: g.list.map((c) => planSection(c, frames, themeLabel)) }))
  const packs = plans.map((p) => packColumns(p.sections, BOARD_GAP, 0, { colGap: BOARD_GAP * 1.5 }))
  const width = Math.max(1600, ...packs.map((p) => p.width))

  const instances = all.reduce((s, c) => s + c.instanceCount, 0)
  const variants = all.reduce((s, c) => s + c.variants.length, 0)
  const nodes: CanvasNode[] = [
    pageHeaderNode(page, `${manifest.project} · Components`, width, [
      { label: "components", value: fmtInt(all.length) },
      { label: "variants", value: fmtInt(variants) },
      { label: "instances", value: fmtInt(instances) },
      { label: "primitives", value: fmtInt(all.filter((c) => c.kind === "primitive").length) },
      { label: "composites", value: fmtInt(all.filter((c) => c.kind === "composite").length) },
    ]),
  ]

  if (!all.length) {
    const h = nodes[0] as { props?: Record<string, unknown> }
    h.props = { ...h.props, description: components ? "No component instances were found on the captured screens — check components.scan in the config." : "No components.json yet — run design-board capture." }
  }
  let y = bodyTop()
  for (const g of plans) {
    if (!g.sections.length) continue
    if (g.title) {
      nodes.push({ kind: "native", id: nodeId.native(page.id, `group-${g.key}`), x: 0, y, w: width, h: GROUP_HEADER_H, render: "group.header", props: { title: g.title, description: g.description || plural(g.sections.length, "component") }, z: 1 })
      y += GROUP_HEADER_H + 48
    }
    const pack = packs[plans.indexOf(g)]
    const pos = pack.pos.map((p) => ({ x: p.x, y: p.y + y }))
    let bottom = y
    g.sections.forEach((s, i) => {
      const sx = rnd(pos[i].x)
      const sy = rnd(pos[i].y)
      bottom = Math.max(bottom, sy + s.h)
      const c = s.comp
      // free space above the section (its name chip sits there when zoomed out): up to the nearest
      // section above that overlaps it horizontally
      let space = Infinity
      g.sections.forEach((o, j) => {
        if (j === i) return
        const ox = pos[j].x
        const oy = pos[j].y
        if (ox < sx + s.w && ox + o.w > sx && oy + o.h <= sy) space = Math.min(space, sy - (oy + o.h))
      })
      nodes.push({
        kind: "section",
        id: nodeId.section(page.id, slug(c.name) || `c${i}`),
        x: sx,
        y: sy,
        w: s.w,
        h: s.h,
        title: c.name,
        eyebrow: s.eyebrow,
        description: s.description,
        z: 0,
        ...(Number.isFinite(space) ? { captionSpace: space } : {}),
      })
      let ry = sy + s.top
      for (const row of s.rows) {
        let rx = sx + SECTION_PAD
        for (const p of row.pairs) {
          let cx = rx
          for (const cl of p.clips) {
            const clip: ClipNodeData = {
              kind: "clip",
              id: cl.id,
              frame: cl.frame,
              rect: cl.geom.rect,
              x: rnd(cx),
              y: rnd(ry + LABEL_H),
              w: cl.geom.w,
              h: cl.geom.h,
              label: cl.label,
              sublabel: cl.sublabel,
              z: 1,
              // caption row sits in the LABEL_H band (+ the gap to the row above): hide it while it would overlap
              captionSpace: LABEL_H + ROW_GAP,
            }
            nodes.push(clip)
            cx += cl.geom.w + TWIN_GAP
          }
          rx += p.w + PAIR_GAP
        }
        ry += row.h + ROW_GAP
      }
    })
    y = bottom + BOARD_GAP * 2
  }
  return nodes
}
