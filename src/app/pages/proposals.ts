/**
 * Proposals page: one row per proposal, grouped in sections by the source target's section (same
 * geometry as the screens pages):
 *   [label: title, notes, forked from …]   [source frame]   [proposal frame]
 * Source and proposal are shown at the same size so they compare side by side. The source node gets
 * its own id (`source:<proposal id>`) so it never collides with the frame's node on a screens page.
 */
import type { FrameMeta, PageSpec, Proposal } from "../../shared/types"
import { nodeId, slug } from "../../shared/ids"
import type { CanvasNode } from "../store/contract"
import type { LayoutContext } from "./types"

const L = {
  labelW: 360,
  gapX: 64,
  pairGap: 120,
  gapRow: 140,
  gapSection: 280,
  sectionPad: 96,
  sectionHead: 320,
  minRowH: 240,
} as const

const fmtDate = (iso: string) => {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleString(undefined, { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })
}

/** Rough label height so the selection box hugs the text (same metrics as the screens rows). */
function labelHeight(title: string, eyebrow: string, description?: string): number {
  const eyebrowLines = Math.max(1, Math.ceil(eyebrow.length / 34))
  const titleLines = Math.max(1, Math.ceil(title.length / 20))
  const descLines = description ? description.split("\n").reduce((n, line) => n + Math.max(1, Math.ceil(line.length / 36)), 0) : 0
  return eyebrowLines * 22 + 12 + titleLines * 38 + (descLines ? 14 + descLines * 27 : 0) + 8
}

export function layoutProposals(page: PageSpec, ctx: LayoutContext): CanvasNode[] {
  const { manifest, board } = ctx
  const proposals = board.proposals.filter((p) => !p.sizes).sort((a, b) => a.createdAt.localeCompare(b.createdAt))

  // nothing to lay out: the canvas shows the empty-page explanation (not a selectable node)
  if (!proposals.length) return []

  const frames = new Map(manifest.frames.map((f) => [f.id, f]))
  const targets = new Map(manifest.targets.map((t, i) => [t.id, { t, i }]))
  const label = (kind: "viewports" | "themes" | "locales", id: string) => {
    const v = (manifest[kind] as Record<string, { label?: string }>)[id]
    return v?.label || id
  }

  // group by the source target's section, in manifest target order
  const groups = new Map<string, { title: string; order: number; items: { p: Proposal; f: FrameMeta | undefined }[] }>()
  for (const p of proposals) {
    const f = frames.get(p.source)
    const tgt = f ? targets.get(f.target) : undefined
    const title = tgt?.t.section ?? "Source no longer captured"
    const key = slug(title) || "other"
    const g = groups.get(key) ?? { title, order: tgt?.i ?? Number.MAX_SAFE_INTEGER, items: [] }
    g.items.push({ p, f })
    groups.set(key, g)
  }

  const out: CanvasNode[] = []
  let y = 0
  for (const [key, g] of [...groups.entries()].sort((a, b) => a[1].order - b[1].order)) {
    const body: CanvasNode[] = []
    let rowY = y + L.sectionHead
    let right = L.sectionPad + L.labelW
    for (const { p, f } of g.items) {
      const w = f?.width ?? 1440
      const h = f?.height ?? 900
      const srcX = L.sectionPad + L.labelW + L.gapX
      const propX = f ? srcX + w + L.pairGap : srcX
      const variant = f ? `${label("viewports", f.viewport)} · ${label("themes", f.theme)} · ${label("locales", f.locale)}` : p.source
      const eyebrow = f ? `${targets.get(f.target)?.t.title ?? f.target} · ${f.url}` : "Proposal"
      const description = [p.notes?.trim(), `Forked from “${f?.title ?? p.source}”`, variant, `Created ${fmtDate(p.createdAt)}`, `Edited ${fmtDate(p.updatedAt)}`]
        .filter(Boolean)
        .join("\n")
      const lh = labelHeight(p.title, eyebrow, description)
      body.push({ kind: "label", id: nodeId.row(page.id, p.id), x: L.sectionPad, y: rowY, w: L.labelW, h: lh, z: 1, eyebrow, title: p.title, description })
      if (f) {
        body.push({
          kind: "frame",
          id: `source:${p.id}`,
          frame: f.id,
          x: srcX,
          y: rowY,
          w,
          h,
          z: 1,
          label: `Source · ${variant}`,
          sublabel: `${w} × ${h}${typeof f.fidelity === "number" ? ` · ${Math.round(f.fidelity * 100)}%` : ""}`,
        })
      }
      body.push({
        kind: "frame",
        id: nodeId.proposal(p.id),
        frame: p.source,
        proposal: p.id,
        x: propX,
        y: rowY,
        w,
        h,
        z: 1,
        label: `Proposal · ${p.title}`,
        sublabel: `edited ${fmtDate(p.updatedAt)}`,
      })
      right = Math.max(right, propX + w)
      rowY += Math.max(h, lh, L.minRowH) + L.gapRow
    }
    const h = rowY - L.gapRow + L.sectionPad - y
    out.push({
      kind: "section",
      id: nodeId.section(page.id, key),
      x: 0,
      y,
      w: right + L.sectionPad,
      h,
      z: 0,
      title: g.title,
      eyebrow: `${g.items.length} proposal${g.items.length === 1 ? "" : "s"}`,
      description: "Captured source on the left, the editable proposal on the right.",
    })
    out.push(...body)
    y += h + L.gapSection
  }
  return out
}
