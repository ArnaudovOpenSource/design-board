/**
 * The live components page (page kind "live"): the workbench's stories (Storybook /index.json) by title
 * hierarchy. Sections = Tokens, Primitives, Components/<Domain>, Screens/<Screen>; one row per
 * title (a component, or a screen) with its stories as live frames side by side — per viewport (screens
 * at desktop and mobile) × theme (the board's theme filter), in the board's locale. Rows wrap when long;
 * sections flow into columns (flow-sections.ts) so "fit all" stays readable.
 *
 * Each frame is sized to its story's natural size (measured by the server's renderer or by the live
 * frame itself; a guess until then — the row reflows once known). A slot can show a sibling story or
 * other design alternatives (board.live, chosen in the Design panel's Variants section).
 */
import type { LiveStory, PageSpec } from "../../shared/types"
import { nodeId } from "../../shared/ids"
import { liveFrameId, liveNodeId, mergeAlts, storyViewports } from "../../shared/live"
import type { CanvasNode, FrameNodeData, LabelNodeData } from "../store/contract"
import { liveSize, useLiveStore } from "../live/store"
import { placeFlow, planFlow, type SectionBlock } from "./flow-sections"
import type { LayoutContext } from "./types"
import { sectionKey } from "./screens"

const L = {
  labelW: 300,
  gapX: 48,
  gapRow: 120,
  gapSection: 320,
  sectionPad: 96,
  sectionHead: 300,
  minRowH: 120,
  /** rows wrap past this width (world px) */
  rowMax: 5200,
  rowMaxScreens: 9000,
  wrapGap: 72,
} as const

/** "Components/Planner/PlannedCard" → section "Components / Planner"; "Screens/Planner/Overlays" → "Screens / Planner". */
export function liveSection(title: string): string {
  const parts = title.split("/")
  if ((parts[0] === "Components" || parts[0] === "Screens") && parts.length > 2) return `${parts[0]} / ${parts[1]}`
  if (parts[0] === "Screens" && parts.length === 2) return `Screens / ${parts[1]}`
  return parts[0] ?? title
}

/** The component (or screen) a title names: its last segment. */
export function titleName(title: string): string {
  const parts = title.split("/")
  return parts[parts.length - 1] ?? title
}

function rowLabel(title: string, stories: number, section: string): { title: string; eyebrow: string; description: string } {
  const parts = title.split("/")
  const sec = section.split(" / ")
  const rest = parts.slice(sec.length)
  return {
    title: rest.length ? rest.join(" / ") : titleName(title),
    eyebrow: title,
    description: `${stories} stor${stories === 1 ? "y" : "ies"}`,
  }
}

function labelHeight(title: string, eyebrow: string, description?: string): number {
  const eyebrowLines = Math.max(1, Math.ceil(eyebrow.length / 30))
  const titleLines = Math.max(1, Math.ceil(title.length / 18))
  const descLines = description ? Math.max(1, Math.ceil(description.length / 32)) : 0
  return eyebrowLines * 22 + 12 + titleLines * 36 + (descLines ? 14 + descLines * 27 : 0) + 8
}

interface Row {
  nodes: CanvasNode[]
  w: number
  h: number
}

export function layoutLive(page: PageSpec, ctx: LayoutContext): CanvasNode[] {
  const st = useLiveStore.getState()
  const info = st.info
  const index = st.index
  if (!info || !index || !index.stories.length) {
    const msg: LabelNodeData = {
      kind: "label",
      id: nodeId.row(page.id, "status"),
      x: 0,
      y: 0,
      w: 900,
      h: 200,
      eyebrow: "Components (live)",
      title: index?.error ? "The workbench is not answering" : "Loading the workbench…",
      description: index?.error ?? "Reading the story list from the component workbench.",
      z: 1,
    }
    return [msg]
  }
  // one theme at a time (the first one the theme filter shows): ~1,100 stories × two themes is more live
  // frames than one board page carries comfortably; switch the theme filter to see the other
  const themes = ctx.filters.themes.filter((t) => t in info.themes)
  const shownThemes = (themes.length ? themes : Object.keys(info.themes)).slice(0, 1)
  const locale = ctx.filters.locale in info.locales ? ctx.filters.locale : Object.keys(info.locales)[0]!
  const available = Object.keys(info.viewports)
  const live = ctx.board.live
  const boardAlts = live?.alts ?? {}

  // section → title → stories, in index order
  const sections = new Map<string, Map<string, LiveStory[]>>()
  for (const s of index.stories) {
    const sec = liveSection(s.title)
    let titles = sections.get(sec)
    if (!titles) sections.set(sec, (titles = new Map()))
    const list = titles.get(s.title)
    if (list) list.push(s)
    else titles.set(s.title, [s])
  }

  const blocks: SectionBlock[] = []
  for (const [section, titles] of sections) {
    const rows: Row[] = []
    let storyCount = 0
    for (const [title, stories] of titles) {
      storyCount += stories.length
      const screens = title.startsWith("Screens/")
      const rowMax = screens ? L.rowMaxScreens : L.rowMax
      const nodes: CanvasNode[] = []
      const x0 = L.labelW + L.gapX
      let x = x0
      let lineY = 0
      let lineH = 0
      let maxX = x0
      for (const slotStory of stories) {
        const choice = live?.frames[slotStory.id]
        const shown = (choice?.story && st.stories.get(choice.story)) || slotStory
        const alts = mergeAlts(boardAlts, choice?.alts)
        const vps = storyViewports(shown, available)
        const filtered = vps.filter((v) => ctx.filters.viewports.includes(v))
        for (const vp of filtered.length ? filtered : vps.slice(0, 1)) {
          const { size, measured } = liveSize(shown, shown.id, vp, locale, alts)
          for (const th of shownThemes) {
            if (x > x0 && x + size.w > x0 + rowMax) {
              // wrap: the next line of this row
              lineY += lineH + L.wrapGap
              lineH = 0
              x = x0
            }
            const vpLabel = vps.length > 1 || screens ? `${ctx.manifest.viewports[vp]?.label ?? vp} · ` : ""
            const thLabel = shownThemes.length > 1 ? ` · ${ctx.manifest.themes[th]?.label ?? th}` : ""
            const node: FrameNodeData = {
              kind: "frame",
              id: liveNodeId(slotStory.id, vp, th),
              frame: liveFrameId(slotStory.id, vp, th, locale),
              x,
              y: lineY,
              w: size.w,
              h: size.h,
              label: `${vpLabel}${slotStory.name}${thLabel}`,
              sublabel: shown.id !== slotStory.id ? `showing ${shown.name}` : measured ? `${size.w} × ${size.h}` : "rendering…",
              z: 1,
              live: {
                slot: slotStory.id,
                story: shown.id,
                viewport: vp,
                theme: th,
                locale,
                alts,
                ...(choice?.args && shown.id === (choice.story ?? slotStory.id) ? { args: choice.args } : {}),
                size,
                measured,
              },
            }
            nodes.push(node)
            x += size.w + L.gapX
            maxX = Math.max(maxX, x - L.gapX)
            lineH = Math.max(lineH, size.h)
          }
        }
      }
      const lbl = rowLabel(title, stories.length, section)
      const lh = labelHeight(lbl.title, lbl.eyebrow, lbl.description)
      nodes.push({ kind: "label", id: nodeId.row(page.id, `live-${title}`), x: 0, y: 0, w: L.labelW, h: lh, ...lbl, z: 1 })
      rows.push({ nodes, w: maxX, h: Math.max(lineY + lineH, lh, L.minRowH) })
    }
    // the section at its origin: rows stacked under the head
    const body: CanvasNode[] = []
    let y: number = L.sectionHead
    let w = 0
    for (const r of rows) {
      for (const n of r.nodes) body.push({ ...n, x: n.x + L.sectionPad, y: n.y + y })
      y += r.h + L.gapRow
      w = Math.max(w, r.w)
    }
    const bw = w + 2 * L.sectionPad
    const bh = y - L.gapRow + L.sectionPad
    blocks.push({
      w: bw,
      h: bh,
      nodes: [
        {
          kind: "section",
          id: nodeId.section(page.id, `live-${sectionKey(section)}`),
          x: 0,
          y: 0,
          w: bw,
          h: bh,
          title: section,
          eyebrow: `${titles.size} ${titles.size === 1 ? "component" : section.startsWith("Screens") ? "screens" : "components"} · ${storyCount} stor${storyCount === 1 ? "y" : "ies"} · live`,
          z: 0,
        },
        ...body,
      ],
    })
  }
  const plan = planFlow(blocks, { gapY: L.gapSection, gapX: L.gapSection })
  return placeFlow(blocks, plan)
}
