/** Comment thread helpers shared by the canvas layer and the Comments panel (the Markdown export notes the agent's status). */
import { hashString } from "../../../shared/ids"
import { isAgentMessage, threadAgentStatus } from "../../../shared/inbox"
import { DEFAULT_AGENT, type CommentAnchor, type CommentThread, type FrameMeta, type Manifest } from "../../../shared/types"
import type { CanvasNode } from "../../store/contract"
import { useStore } from "../../store"
import { centerCamera, getCanvas, onCanvasReady } from "../../canvas/controller"
import { censusRow, loadCensus } from "../../pages/native/frame-data"
import { fmtDateTime } from "../../pages/native/format"
import { useAnnoUi } from "./ui-state"

const AVATAR_COLORS = ["#9747ff", "#0d99ff", "#14ae5c", "#f24822", "#e23d8f", "#ffa629", "#00a3bf", "#7b61ff", "#d4475a", "#3b82f6"]

export function avatarColor(name: string): string {
  return AVATAR_COLORS[parseInt(hashString(name.trim().toLowerCase() || "?"), 36) % AVATAR_COLORS.length]
}

export function initialOf(name: string): string {
  const t = name.trim()
  return t ? [...t][0].toUpperCase() : "?"
}

export const threadAuthor = (t: CommentThread) => t.messages?.[0]?.author ?? "?"

/**
 * World position of an anchor on the current page, or null when its node is not laid out (other
 * page, filtered out). Frame/clip anchors are frame-local px scaled by the node's display scale.
 */
export function anchorWorld(anchor: CommentAnchor, nodes: Map<string, CanvasNode>, frames: Map<string, FrameMeta>, all?: readonly CanvasNode[]): { x: number; y: number; scale: number; node?: CanvasNode } | null {
  if (anchor.kind === "canvas") return { x: anchor.x, y: anchor.y, scale: 1 }
  let n = nodes.get(anchor.node)
  if (!n && all) n = all.find((x) => x.kind === "frame" && x.frame === anchor.frame && !x.proposal)
  if (!n) return null
  if (n.kind === "clip") {
    const k = n.w / Math.max(1, n.rect.w)
    return { x: n.x + (anchor.x - n.rect.x) * k, y: n.y + (anchor.y - n.rect.y) * k, scale: k, node: n }
  }
  if (n.kind === "frame") {
    const meta = frames.get(n.frame)
    const k = meta ? n.w / Math.max(1, meta.width) : 1
    return { x: n.x + anchor.x * k, y: n.y + anchor.y * k, scale: k, node: n }
  }
  return { x: n.x + anchor.x, y: n.y + anchor.y, scale: 1, node: n }
}

export function frameIndex(m: Manifest | null): Map<string, FrameMeta> {
  return new Map((m?.frames ?? []).map((f) => [f.id, f]))
}

/** "Project board · Default — Desktop · Light · English" */
export function frameTitle(m: Manifest | null, frame: string): string {
  const f = m?.frames.find((x) => x.id === frame)
  if (!m || !f) return frame
  const parts = [m.viewports[f.viewport]?.label ?? f.viewport, m.themes[f.theme]?.label ?? f.theme]
  if (Object.keys(m.locales).length > 1) parts.push(m.locales[f.locale]?.label ?? f.locale)
  return `${f.title} — ${parts.join(" · ")}`
}

/** "span · Header · “12”" from the census (empty until it is loaded). */
export function elementInfo(frame: string, el: string): string {
  const r = censusRow(frame, el)
  if (!r) return ""
  const parts = [r.tag]
  if (r.cmp) parts.push(r.cmp)
  if (r.tx) parts.push(`“${r.tx.length > 40 ? r.tx.slice(0, 39) + "…" : r.tx}”`)
  return parts.join(" · ")
}

/** Short "where" line for lists: frame title (or Canvas) + element. */
export function anchorLabel(m: Manifest | null, a: CommentAnchor): string {
  if (a.kind === "canvas") return "Canvas"
  const f = m?.frames.find((x) => x.id === a.frame)
  const base = f ? frameTitle(m, a.frame) : a.frame
  if (!a.el) return base
  const info = elementInfo(a.frame, a.el)
  return `${base} · ${info || `element ${a.el}`}`
}

/** Compact "where" for list rows: "Project board · Default · Desktop/Light/EN › span “12”" */
export function anchorShort(m: Manifest | null, a: CommentAnchor): string {
  if (a.kind === "canvas") return "On the canvas"
  const f = m?.frames.find((x) => x.id === a.frame)
  let base = a.frame
  if (m && f) {
    const v = [m.viewports[f.viewport]?.label ?? f.viewport, m.themes[f.theme]?.label ?? f.theme]
    if (Object.keys(m.locales).length > 1) v.push(f.locale.toUpperCase())
    base = `${f.title} · ${v.join("/")}`
  }
  if (!a.el) return base
  const r = censusRow(a.frame, a.el)
  const el = r ? `${r.tag}${r.tx ? ` “${r.tx.length > 24 ? r.tx.slice(0, 23) + "…" : r.tx}”` : ""}` : `element ${a.el}`
  return `${base} › ${el}`
}

/** Open a thread: switch to its page, center its pin, pulse it. */
export function focusThread(t: CommentThread): void {
  const s = useStore.getState()
  s.setOpenThread(t.id)
  useAnnoUi.getState().pulseThread(t.id)
  if (s.page !== t.page) s.setPage(t.page)
  const st = useStore.getState()
  const nodes = new Map(st.nodes.map((n) => [n.id, n]))
  const p = anchorWorld(t.anchor, nodes, frameIndex(st.manifest), st.nodes)
  if (!p) {
    // the anchor's frame is hidden by the filters (or not on this page) — let the view slice find it
    if (t.anchor.kind === "frame") st.focusNode(t.anchor.node, t.anchor.el ? { el: t.anchor.el } : undefined)
    return
  }
  if (p.node) st.select([p.node.id])
  onCanvasReady(() => {
    const ctl = getCanvas()
    if (!ctl) return
    const size = ctl.size()
    const cur = ctl.getViewport().zoom
    let zoom = Math.max(cur, 0.35)
    if (p.node && (p.node.kind === "frame" || p.node.kind === "clip")) zoom = Math.min(1, Math.max(0.3, (size.w * 0.7) / p.node.w))
    // keep the popover (to the right of the pin) on screen: put the pin left of centre
    const cam = centerCamera({ x: p.x, y: p.y, w: 0, h: 0 }, size, zoom)
    void ctl.setViewport({ ...cam, x: cam.x - 160 }, { duration: 300 })
  })
}

// ── Markdown export ─────────────────────────────────────────────────────────

const quote = (text: string) =>
  text
    .split("\n")
    .map((l, i) => (i ? `    ${l}` : l))
    .join("\n")

export async function threadsMarkdown(threads: CommentThread[]): Promise<string> {
  const s = useStore.getState()
  const m = s.manifest
  const agent = s.collabServer?.agent.name ?? DEFAULT_AGENT.name
  const project = m?.project ?? s.project?.name ?? "Board"
  // element info needs the census of every frame an element is pinned to
  await Promise.all([...new Set(threads.filter((t) => t.anchor.kind === "frame" && t.anchor.el).map((t) => (t.anchor as { frame: string }).frame))].map((f) => loadCensus(f)))

  const open = threads.filter((t) => !t.resolved).length
  const out: string[] = [
    `# Comments — ${project}`,
    "",
    `Exported ${fmtDateTime(new Date().toISOString())} · ${threads.length} thread${threads.length === 1 ? "" : "s"} (${open} open, ${threads.length - open} resolved)`,
    "",
  ]
  const pageOrder = new Map((m?.pages ?? []).map((p, i) => [p.id, i]))
  const byPage = new Map<string, CommentThread[]>()
  for (const t of threads) byPage.set(t.page, [...(byPage.get(t.page) ?? []), t])
  const pages = [...byPage.keys()].sort((a, b) => (pageOrder.get(a) ?? 99) - (pageOrder.get(b) ?? 99))
  for (const pageId of pages) {
    const title = m?.pages.find((p) => p.id === pageId)?.title ?? pageId
    out.push(`## ${title}`, "")
    const groups = new Map<string, CommentThread[]>()
    for (const t of byPage.get(pageId) ?? []) {
      const key = t.anchor.kind === "frame" ? t.anchor.frame : ""
      groups.set(key, [...(groups.get(key) ?? []), t])
    }
    const keys = [...groups.keys()].sort((a, b) => (a === "" ? 1 : b === "" ? -1 : a.localeCompare(b)))
    for (const key of keys) {
      if (key) {
        out.push(`### ${frameTitle(m, key)}`, "", `Frame \`${key}\`${m?.frames.find((f) => f.id === key)?.url ? ` · ${m?.frames.find((f) => f.id === key)?.url}` : ""}`, "")
      } else out.push("### On the canvas", "")
      for (const t of (groups.get(key) ?? []).sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
        const a = t.anchor
        let where = `at ${Math.round(a.x)}, ${Math.round(a.y)}`
        if (a.kind === "frame" && a.el) {
          const info = elementInfo(a.frame, a.el)
          const cls = censusRow(a.frame, a.el)?.cls
          where = `element \`${a.el}\`${info ? ` (${info})` : ""}${cls ? ` — classes \`${cls.slice(0, 120)}\`` : ""} · ${where}`
        }
        const st = threadAgentStatus(t, agent)
        const forAgent = st === "open" ? ` · waiting for ${agent}` : st === "working" ? ` · ${agent} is working on it` : st === "answered" ? ` · ${agent} replied` : ""
        out.push(`- **[${t.resolved ? "Resolved" : "Open"}${forAgent}]** ${where}`)
        for (const msg of t.messages) out.push(`  - **${msg.author}**${isAgentMessage(msg, agent) ? " (agent)" : ""} (${fmtDateTime(msg.createdAt)}): ${quote(msg.text)}`)
        out.push("")
      }
    }
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n"
}
