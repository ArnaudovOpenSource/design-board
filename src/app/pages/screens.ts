/**
 * Screens page layout. Sections (target.section, first-declared order) stacked vertically — flowed into
 * columns when the page would be much taller than wide (flow-sections.ts); a section much taller than
 * wide wraps its rows into sub-columns. Inside a
 * section one row per target state: a row label (360 px) then one frame per viewport × theme of the
 * selected locale, in filter order, top-aligned. Frames that should exist but were not captured become
 * placeholder frame nodes (their frame id is not in the manifest).
 */
import { frameId, nodeId, parseFrameId, slug } from "../../shared/ids"
import type { BoardDoc, FrameMeta, Manifest, PageSpec, TargetMeta } from "../../shared/types"
import type { CanvasNode, FrameNodeData } from "../store/contract"
import type { LayoutContext } from "./types"
import { COLUMN_HEADER_SPACE } from "./native/screen-columns"
import { MIRROR_SEP } from "../tweak/mirror"
import { workLabel, workOf } from "../../shared/work"
import { useWorkFilter } from "../designs/work"
import { partition, placeFlow, planFlow, type FlowPlan, type SectionBlock } from "./flow-sections"

export const SCREENS = {
  labelW: 360,
  gapX: 64,
  gapRow: 140,
  gapSection: 280,
  sectionPad: 96,
  // room for the column headers shown when zoomed out (screens.columns), under the section's top edge
  sectionHead: COLUMN_HEADER_SPACE,
  minRowH: 240,
  /** a section taller than this × its width may wrap its rows into sub-columns (each tried; the page
   *  keeps the one that fits best) */
  tallSection: [Infinity, 4, 2, 1.25],
  maxSubColumns: 4,
  /** between sub-columns (each tried): the next column's zoomed-out row labels spill into it */
  subColumnGaps: [1200, 2400, 4000],
  labelMargin: 48,
} as const

/** Row key shared by the row label id and the layers tree: "<target>--<state>". */
export function rowKey(target: string, state: string): string {
  return `${target}--${state}`
}

export function sectionKey(section: string): string {
  return slug(section) || "section"
}

/** "1440 × 2425 · 98%" (+ " · 2 warnings") */
export function frameSublabel(f: FrameMeta): string {
  const parts = [`${f.width} × ${f.height}`]
  if (typeof f.fidelity === "number") parts.push(`${Math.round(f.fidelity * 100)}%`)
  const w = f.warnings?.length ?? 0
  if (w) parts.push(`${w} warning${w === 1 ? "" : "s"}`)
  return parts.join(" · ")
}

/** Rough height of a row label so its selection box hugs the text (the view overflows if longer). */
function labelHeight(title: string, eyebrow: string, description?: string): number {
  const eyebrowLines = Math.max(1, Math.ceil(eyebrow.length / 34))
  const titleLines = Math.max(1, Math.ceil(title.length / 22))
  const descLines = description ? description.split("\n").reduce((n, line) => n + Math.max(1, Math.ceil(line.length / 36)), 0) : 0
  return eyebrowLines * 22 + 12 + titleLines * 36 + (descLines ? 14 + descLines * 27 : 0) + 8
}

interface VariantSets {
  viewports: Set<string>
  themes: Set<string>
}

/** Which viewports/themes each target (and target state) was captured in — or attempted (errors). */
function variantIndex(m: Manifest): { byState: Map<string, VariantSets>; byTarget: Map<string, VariantSets> } {
  const byState = new Map<string, VariantSets>()
  const byTarget = new Map<string, VariantSets>()
  const add = (map: Map<string, VariantSets>, key: string, vp: string, th: string) => {
    let v = map.get(key)
    if (!v) map.set(key, (v = { viewports: new Set(), themes: new Set() }))
    v.viewports.add(vp)
    v.themes.add(th)
  }
  const note = (target: string, state: string, vp: string, th: string) => {
    add(byState, rowKey(target, state), vp, th)
    add(byTarget, target, vp, th)
  }
  for (const f of m.frames) note(f.target, f.state, f.viewport, f.theme)
  for (const e of m.errors) {
    const k = e.frame ? parseFrameId(e.frame) : null
    if (k) note(k.target, k.state, k.viewport, k.theme)
  }
  return { byState, byTarget }
}

export function layoutScreens(page: PageSpec, ctx: LayoutContext): CanvasNode[] {
  const m = ctx.manifest
  const { themes, viewports, locale } = ctx.filters
  const L = SCREENS
  const frames = new Map(m.frames.map((f) => [f.id, f]))
  const { byState, byTarget } = variantIndex(m)

  const sections = new Map<string, TargetMeta[]>()
  const only = useWorkFilter.getState().only
  for (const t of m.targets) {
    if (t.page !== page.id || (only && workOf(ctx.board, t.id) !== only)) continue
    const list = sections.get(t.section)
    if (list) list.push(t)
    else sections.set(t.section, [t])
  }
  const plans = sectionPlans(page.id, sections, ctx.board.tokenSets)

  // 1. every section's rows, each at its own origin
  const built: Built[] = []
  for (const plan of plans) {
    const { targets, suffix } = plan
    // rows at their own origin: the label at (0, 0), the frames to its right, top-aligned
    const rows: Row[] = []
    let states = 0
    let shown = 0
    for (const t of targets) {
      for (const st of t.states) {
        states++
        const nodes: CanvasNode[] = []
        const sets = byState.get(rowKey(t.id, st.id)) ?? byTarget.get(t.id)
        const vps = viewports.filter((v) => v in m.viewports && (!sets || sets.viewports.has(v)))
        const ths = themes.filter((th) => th in m.themes && (!sets || sets.themes.has(th)))
        let x = L.labelW + L.gapX
        let rowH = 0
        for (const vp of vps) {
          for (const th of ths) {
            const id = frameId({ target: t.id, state: st.id, viewport: vp, theme: th, locale })
            const meta = frames.get(id)
            const spec = m.viewports[vp]
            const w = meta?.width ?? spec.width
            const h = meta?.height ?? spec.height
            const label = `${spec.label ?? vp} · ${m.themes[th]?.label ?? th}`
            const node: FrameNodeData = {
              kind: "frame",
              id: nodeId.frame(id) + suffix,
              frame: id,
              x,
              y: 0,
              w,
              h,
              label,
              sublabel: meta ? frameSublabel(meta) : `${w} × ${h} · not captured`,
              z: 1,
            }
            const bound = plan.mirrorSet ?? t.tokenSet
            if (bound) node.tokenSet = bound
            nodes.push(node)
            if (meta) shown++
            x += w + L.gapX
            rowH = Math.max(rowH, h)
          }
        }
        const work = workOf(ctx.board, t.id)
        const eyebrow = `${t.title} · ${work === "todo" ? t.path : workLabel(work)}`
        const description = st.notes ?? (st.id === "default" ? t.notes : undefined)
        const lh = labelHeight(st.title, eyebrow, description)
        nodes.push({
          kind: "label",
          id: nodeId.row(page.id, rowKey(t.id, st.id) + suffix),
          x: 0,
          y: 0,
          w: L.labelW,
          h: lh,
          title: st.title,
          eyebrow,
          description,
          z: 1,
        })
        rows.push({ nodes, w: Math.max(L.labelW, x - L.gapX), h: Math.max(rowH, lh, L.minRowH) })
      }
    }
    built.push({ plan, rows, states, shown })
  }

  // 2. sections much taller than wide may wrap their rows into sub-columns; 3. the sections may flow into
  // columns. Which sections wrap (none, only the tallest, …) is chosen by the best "fit all" of the page.
  // Fixed columns (PageSpec.columns): each section in its target's column, stacked in declared order;
  // no wrapping, no flow — the page reads left to right the way the config says.
  if (page.columns?.length) {
    const order = page.columns
    const last = order.length - 1
    const blocks = built.map((b) => sectionBlock(page.id, b.plan, b.rows, rowColumns(b.rows, Infinity, 0), b.states, b.shown, 0))
    const cols: number[][] = order.map(() => [])
    built.forEach((b, i) => {
      const at = order.indexOf(b.plan.targets[0]?.column ?? "")
      cols[at < 0 ? last : at].push(i)
    })
    const used = cols.filter((c) => c.length)
    const gapX = L.gapSection * 6
    const w = used.reduce((a, c) => a + Math.max(...c.map((i) => blocks[i].w)), 0) + gapX * Math.max(0, used.length - 1)
    const h = Math.max(...used.map((c) => c.reduce((a, i) => a + blocks[i].h, 0) + L.gapSection * (c.length - 1)))
    const zoom = Math.min(900 / Math.max(1, w), 760 / Math.max(1, h))
    return placeFlow(blocks, { layout: { cols: used, gapY: L.gapSection, gapX, w, h, zoom }, single: false, score: zoom })
  }

  const flowOpts = { gapY: L.gapSection, gapX: L.gapSection }
  let best: { blocks: SectionBlock[]; plan: FlowPlan } | null = null
  for (const tall of L.tallSection) {
    for (const gap of tall === Infinity ? [0] : L.subColumnGaps) {
      const blocks = built.map((b) => sectionBlock(page.id, b.plan, b.rows, rowColumns(b.rows, tall, gap), b.states, b.shown, gap))
      const plan = planFlow(blocks, flowOpts)
      if (!best || plan.score > best.plan.score * 1.02) best = { blocks, plan }
    }
  }
  return best ? placeFlow(best.blocks, best.plan) : []
}

/** A section to lay out: a config section, or a token set's mirror of one (TokenSet.mirror). */
interface SectionPlan {
  /** node id key (sectionKey of the title; mirrors: of the set id) */
  key: string
  title: string
  targets: TargetMeta[]
  /** appended to the ids of the mirror's frame and row nodes ("" for config sections) */
  suffix: string
  /** the set every frame of the section renders with */
  tokenSet?: string
  /** mirrors only: the set id, and the title of the section they copy */
  mirrorSet?: string
  mirrorOf?: string
}

interface Built {
  plan: SectionPlan
  rows: Row[]
  states: number
  shown: number
}


/** Config sections in declared order, each followed by the mirrors token sets made of it. */
function sectionPlans(page: string, sections: Map<string, TargetMeta[]>, sets: BoardDoc["tokenSets"]): SectionPlan[] {
  const out: SectionPlan[] = []
  for (const [title, targets] of sections) {
    const bound = targets[0]?.tokenSet
    const shared = bound && targets.every((t) => t.tokenSet === bound) ? bound : undefined
    out.push({ key: sectionKey(title), title, targets, suffix: "", tokenSet: shared })
    for (const set of sets) {
      if (set.mirror?.page !== page || set.mirror.section !== title) continue
      out.push({
        key: `mirror-${sectionKey(set.id)}`,
        title: set.name,
        targets,
        suffix: MIRROR_SEP + set.id,
        tokenSet: set.id,
        mirrorSet: set.id,
        mirrorOf: title,
      })
    }
  }
  return out
}

/** One section at the origin: its rows in the given sub-columns, column headers, the section node first. */
function sectionBlock(page: string, plan: SectionPlan, rows: Row[], cols: number[][], states: number, shown: number, gap: number): SectionBlock {
  const { key, title: section, targets } = plan
  const L = SCREENS
  const body: CanvasNode[] = []
  let colX: number = L.sectionPad
  let bottom: number = L.sectionHead
  cols.forEach((col, ci) => {
    let rowY = L.sectionHead
    const colNodes: CanvasNode[] = []
    for (const i of col) {
      for (const nd of rows[i].nodes) {
        const placed = { ...nd, x: nd.x + colX, y: nd.y + rowY }
        // a row label in a later sub-column may spill left only into the gap, not over the frames there
        if (placed.kind === "label" && ci > 0) placed.roomLeft = Math.max(0, gap - L.labelMargin)
        colNodes.push(placed)
      }
      rowY += rows[i].h + L.gapRow
    }
    bottom = Math.max(bottom, rowY - L.gapRow)
    const header = columnHeaders(colNodes, `columns-${key}${ci ? `-${ci + 1}` : ""}`, page)
    body.push(...colNodes)
    if (header) body.push(header)
    colX += Math.max(...col.map((i) => rows[i].w)) + gap
  })
  const w = colX - gap + L.sectionPad
  const h = bottom + L.sectionPad

  return {
    w,
    h,
    labelRoom: cols.length > 1 ? L.labelW + Math.max(0, gap - L.labelMargin) : undefined,
    nodes: [
      {
        kind: "section",
        id: nodeId.section(page, key),
        x: 0,
        y: 0,
        w,
        h,
        title: section,
        eyebrow: `${states} state${states === 1 ? "" : "s"} · ${shown} frame${shown === 1 ? "" : "s"}`,
        description: targets.length > 1 ? targets.map((t) => t.title).join(" · ") : undefined,
        z: 0,
        ...(plan.tokenSet ? { tokenSet: plan.tokenSet } : {}),
        ...(plan.mirrorOf ? { mirrorOf: plan.mirrorOf } : {}),
      },
      ...body,
    ],
  }
}

interface Row {
  /** label at (0, 0), frames to its right */
  nodes: CanvasNode[]
  w: number
  h: number
}

/** How a section's rows split into sub-columns: one column unless the section would be much taller
 *  than wide; then the fewest columns (≤ maxSubColumns) that bring it near square. */
function rowColumns(rows: Row[], tall: number, gap: number): number[][] {
  const L = SCREENS
  const all = [rows.map((_, i) => i)]
  if (rows.length < 2) return all
  const hs = rows.map((r) => r.h)
  const shape = (cols: number[][]) => {
    const w = cols.reduce((s, c) => s + Math.max(...c.map((i) => rows[i].w)), 0) + gap * (cols.length - 1) + 2 * L.sectionPad
    const h = Math.max(...cols.map((c) => c.reduce((s, i) => s + rows[i].h, 0) + L.gapRow * (c.length - 1))) + L.sectionHead + L.sectionPad
    return h / w
  }
  if (shape(all) <= tall) return all
  let best = all
  let bestRatio = shape(all)
  for (let k = 2; k <= Math.min(rows.length, L.maxSubColumns); k++) {
    const cols = partition(hs, k, L.gapRow)
    const r = shape(cols)
    if (r < bestRatio) {
      best = cols
      bestRatio = r
    }
    if (r <= 1) break
  }
  return best
}

/** Column headers (zoomed out) over one (sub-)column: the columns of its widest row; a frame at the same
 *  x with the same viewport × theme is "column-headed" and drops its own caption while the headers show. */
function columnHeaders(nodes: CanvasNode[], key: string, page: string): CanvasNode | null {
  const frameNodes = nodes.filter((n): n is FrameNodeData => n.kind === "frame")
  const rows = new Map<number, FrameNodeData[]>()
  for (const f of frameNodes) rows.set(f.y, [...(rows.get(f.y) ?? []), f])
  const widest = [...rows.values()].sort((a, b) => b.length - a.length)[0] ?? []
  const firstY = Math.min(...frameNodes.map((f) => f.y))
  if (!widest.length || !Number.isFinite(firstY)) return null
  const x0 = widest[0].x
  const cols = widest.map((f) => ({ dx: f.x - x0, w: f.w, label: f.label.split(" · ")[0] ?? f.label, sub: f.label.split(" · ").slice(1).join(" · ") }))
  for (const f of frameNodes) if (widest.some((c) => c.x === f.x && c.label === f.label)) f.columnHeaded = true
  return {
    kind: "native",
    id: nodeId.native(page, key),
    x: x0,
    y: firstY - 96,
    w: Math.max(...widest.map((f) => f.x + f.w)) - x0,
    h: 88,
    render: "screens.columns",
    props: { cols },
    z: 1,
  }
}
