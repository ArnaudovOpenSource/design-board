/**
 * Audit page: native boards on a 3-column grid (see native/audit-boards.tsx). The contrast board is a
 * backdrop; each failure's element is a ClipNode placed in its card (needs the frame census for the
 * element box — requested on demand, the page is relaid out when it arrives).
 */
import { hashString, nodeId } from "../../shared/ids"
import type { PageSpec } from "../../shared/types"
import type { CanvasNode } from "../store/contract"
import type { LayoutContext } from "./types"
import { BOARD_GAP, bodyTop, pageHeaderNode, rnd } from "./native/layout-kit"
import {
  AUDIT_COL,
  AUDIT_GUTTER,
  AUDIT_W,
  CT_CLIP_H,
  CT_CLIP_W,
  CT_CLIP_X,
  CT_CLIP_Y,
  CT_MAX,
  auditNodeId,
  contrastCardPos,
  measureClusters,
  measureColorCensus,
  measureContrast,
  measureFontSizes,
  measureHeadline,
  measureRadiusCensus,
  measureShadowCensus,
  measureSource,
  measureSpacingCensus,
  measureTypeCensus,
  spanW,
  type AuditBoardKey,
} from "./native/audit-boards"
import { contrastGroups } from "./native/audit-data"
import { contextBox, elementBox, hasCensus, requestCensus } from "./native/frame-data"
import { fmtInt } from "./native/format"

const TITLES: Record<AuditBoardKey, string> = {
  headline: "Audit · headline",
  contrast: "Audit · contrast failures",
  colors: "Audit · color census",
  clusters: "Audit · near-duplicate colors",
  type: "Audit · type census",
  "font-sizes": "Audit · font sizes",
  radius: "Audit · radius census",
  shadow: "Audit · shadow census",
  spacing: "Audit · spacing census",
  source: "Audit · source findings",
}

interface Cell {
  key: AuditBoardKey
  render: string
  col: number
  span: number
  h: number
  props?: Record<string, unknown>
}

export function layoutAudit(page: PageSpec, ctx: LayoutContext): CanvasNode[] {
  const { audit, manifest } = ctx
  const PAGE_COL_GAP = 160
  const s = audit?.summary
  const nodes: CanvasNode[] = [
    pageHeaderNode(
      page,
      `${manifest.project} · Audit`,
      AUDIT_W,
      s
        ? [
            { label: "off-token colors", value: fmtInt(s.offTokenColors), tone: s.offTokenColors ? "bad" : "good" },
            { label: "contrast failures", value: fmtInt(s.contrastFailures), tone: s.contrastFailures ? "bad" : "good" },
            { label: "near-duplicate clusters", value: fmtInt(s.nearDuplicateClusters), tone: s.nearDuplicateClusters ? "warn" : "good" },
            { label: "source findings", value: fmtInt(s.sourceFindings), tone: s.sourceFindings ? "warn" : "good" },
          ]
        : undefined,
    ),
  ]
  if (!audit) {
    nodes[0] = { ...nodes[0], props: { ...(nodes[0] as { props?: Record<string, unknown> }).props, description: "No audit.json yet — run design-board audit (or design-board capture)." } } as CanvasNode
    return nodes
  }

  // contrast clips (need census boxes)
  const groups = contrastGroups(audit, manifest).slice(0, CT_MAX)
  const frames = new Map(manifest.frames.map((f) => [f.id, f]))
  const missing = new Set<string>()
  const clipKeys: string[] = []
  type Box = { x: number; y: number; w: number; h: number }
  const contrastClips: { i: number; key: string; frame: string; el: string; rect: Box; box: Box; sc: number; w: number; h: number; label: string }[] = []
  groups.forEach((g, i) => {
    const ex = g.exemplar
    const meta = frames.get(ex.frame)
    if (!meta) return
    const box = elementBox(ex.frame, ex.el)
    if (!box) {
      if (!hasCensus(ex.frame)) missing.add(ex.frame)
      return
    }
    // the element in its real surroundings, as much context as the card's well shows at 1:1
    const rect = contextBox(box, CT_CLIP_W, CT_CLIP_H, meta.width, meta.height, 28)
    const sc = Math.min(1, CT_CLIP_W / rect.w, CT_CLIP_H / rect.h)
    contrastClips.push({ i, key: g.key, frame: ex.frame, el: ex.el, rect, box, sc, w: rect.w * sc, h: rect.h * sc, label: `${Math.round(g.ratio * 100) / 100}:1 · ${g.texts[0] ? `“${g.texts[0].slice(0, 24)}”` : g.fg}` })
    clipKeys.push(g.key)
  })
  if (missing.size) requestCensus(missing, page.id)

  // two page columns: the color story on the left, type / shape / source on the right
  const left: Cell[][] = [
    [{ key: "headline", render: "audit.headline", col: 0, span: 3, h: measureHeadline().h, props: { page: page.id } }],
    [{ key: "contrast", render: "audit.contrast", col: 0, span: 3, h: measureContrast(audit, manifest).h, props: { clips: clipKeys } }],
    [{ key: "colors", render: "audit.colors", col: 0, span: 3, h: measureColorCensus(audit).h }],
    [{ key: "clusters", render: "audit.clusters", col: 0, span: 3, h: measureClusters(audit).h }],
  ]
  const right: Cell[][] = [
    [
      { key: "type", render: "audit.type", col: 0, span: 2, h: measureTypeCensus(audit).h },
      { key: "font-sizes", render: "audit.fontSizes", col: 2, span: 1, h: measureFontSizes(audit).h },
    ],
    [
      { key: "radius", render: "audit.radius", col: 0, span: 1, h: measureRadiusCensus(audit).h },
      { key: "shadow", render: "audit.shadow", col: 1, span: 1, h: measureShadowCensus(audit).h },
      { key: "spacing", render: "audit.spacing", col: 2, span: 1, h: measureSpacingCensus(audit).h },
    ],
    [{ key: "source", render: "audit.source", col: 0, span: 3, h: measureSource(audit).h }],
  ]

  let contrastOrigin = { x: 0, y: 0 }
  const place = (rows: Cell[][], x0: number) => {
    let y = bodyTop()
    for (const row of rows) {
      const rowH = Math.max(...row.map((c) => c.h))
      for (const c of row) {
        const x = x0 + c.col * (AUDIT_COL + AUDIT_GUTTER)
        if (c.key === "contrast") contrastOrigin = { x, y }
        nodes.push({ kind: "native", id: auditNodeId(page.id, c.key), x: rnd(x), y: rnd(y), w: spanW(c.span), h: rowH, render: c.render, props: { ...c.props, title: TITLES[c.key] }, z: 0 })
      }
      y += rowH + BOARD_GAP
    }
  }
  place(left, 0)
  place(right, AUDIT_W + PAGE_COL_GAP)
  nodes[0] = { ...nodes[0], w: AUDIT_W * 2 + PAGE_COL_GAP }

  for (const c of contrastClips) {
    const p = contrastCardPos(c.i)
    const cx = contrastOrigin.x + p.x + CT_CLIP_X + (CT_CLIP_W - c.w) / 2
    const cy = contrastOrigin.y + p.y + CT_CLIP_Y + (CT_CLIP_H - c.h) / 2
    nodes.push({
      kind: "clip",
      id: nodeId.clip("audit-contrast", hashString(c.key), c.frame),
      frame: c.frame,
      rect: c.rect,
      el: c.el,
      x: rnd(cx),
      y: rnd(cy),
      w: c.w,
      h: c.h,
      z: 1,
    })
    // outline of the failing element over the crop (the clip view does not draw `el` itself)
    const M = 5
    nodes.push({
      kind: "native",
      id: nodeId.native(page.id, `contrast-mark-${hashString(c.key)}`),
      render: "audit.mark",
      props: { title: `Contrast ${c.label}` },
      x: rnd(cx + (c.box.x - c.rect.x) * c.sc - M),
      y: rnd(cy + (c.box.y - c.rect.y) * c.sc - M),
      w: Math.max(12, c.box.w * c.sc + M * 2),
      h: Math.max(12, c.box.h * c.sc + M * 2),
      z: 2,
    })
  }
  return nodes
}
