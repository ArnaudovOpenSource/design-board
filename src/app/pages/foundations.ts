/**
 * Foundations page: a page header, then one board per color token group (+ tokens added by the
 * active set), type styles in use, radius, shadow and spacing — 1600 px boards in balanced columns.
 */
import { nodeId, slug } from "../../shared/ids"
import type { PageSpec } from "../../shared/types"
import type { CanvasNode } from "../store/contract"
import type { LayoutContext } from "./types"
import { BOARD_GAP, bodyTop, masonry, pageHeaderNode, rnd } from "./native/layout-kit"
import {
  COLOR_BOARD_W,
  measureColorGroup,
  measureRadius,
  measureShadow,
  measureSpacing,
  measureType,
} from "./native/foundations-boards"
import { activeSet, addedTokens, colorBoards, colorGroups, groupLabel, themeOrder } from "./native/token-data"
import { fmtInt } from "./native/format"

interface Board {
  key: string
  render: string
  props?: Record<string, unknown>
  w: number
  h: number
}

export function layoutFoundations(page: PageSpec, ctx: LayoutContext): CanvasNode[] {
  const { tokens, audit, manifest } = ctx
  const boards: Board[] = []
  const groups = colorGroups(tokens)
  for (const b of colorBoards(tokens)) {
    boards.push({ key: b.merged ? "color-more" : `color-${slug(b.key) || "x"}`, render: "foundations.colors", props: { group: b.key, title: b.merged ? "Colors · more tokens" : `Colors · ${groupLabel(b.key)}` }, ...measureColorGroup(b.tokens.length) })
  }
  const added = addedTokens(activeSet(ctx.board, ctx.activeSet), themeOrder(tokens, Object.keys(manifest.themes)))
  if (added.length) boards.push({ key: "added", render: "foundations.added", props: { title: "Tokens added by the set" }, ...measureColorGroup(added.length) })
  if (audit?.type.length) boards.push({ key: "type", render: "foundations.type", props: { title: "Type styles in use" }, ...measureType(audit) })
  const hasRadius = (tokens?.tokens ?? []).some((t) => t.category === "radius") || !!audit?.radii.length
  if (hasRadius) boards.push({ key: "radius", render: "foundations.radius", props: { title: "Corner radius" }, ...measureRadius(tokens, audit) })
  const hasShadow = (tokens?.tokens ?? []).some((t) => t.category === "shadow") || !!audit?.shadows.length
  if (hasShadow) boards.push({ key: "shadow", render: "foundations.shadow", props: { title: "Shadows" }, ...measureShadow(tokens, audit) })
  if (audit?.spacing.length) boards.push({ key: "spacing", render: "foundations.spacing", props: { title: "Spacing" }, ...measureSpacing() })

  const total = boards.reduce((s, b) => s + b.h + BOARD_GAP, 0)
  const cols = Math.max(1, Math.min(boards.length, 4, Math.round(Math.sqrt((total * 1.5) / COLOR_BOARD_W)) || 1))
  const width = cols * COLOR_BOARD_W + (cols - 1) * BOARD_GAP

  const colorTokens = groups.reduce((s, g) => s + g.tokens.length, 0)
  const nodes: CanvasNode[] = [
    pageHeaderNode(page, `${manifest.project} · Foundations`, width, [
      { label: "tokens", value: fmtInt(tokens?.tokens.length ?? 0) },
      { label: groups.length === 1 ? "color group" : "color groups", value: String(groups.length) },
      { label: "color tokens", value: fmtInt(colorTokens) },
      { label: "type styles in use", value: fmtInt(audit?.type.length ?? 0), tone: (audit?.type.length ?? 0) > 24 ? "warn" : "neutral" },
      ...(added.length ? [{ label: "added by the active set", value: String(added.length), tone: "good" as const }] : []),
    ]),
  ]
  if (!boards.length) {
    const h = nodes[0] as { props?: Record<string, unknown> }
    h.props = { ...h.props, description: "No tokens.json or audit.json yet — run design-board capture (or design-board tokens / design-board audit)." }
  }
  const pos = masonry(boards, cols, COLOR_BOARD_W, BOARD_GAP, bodyTop())
  boards.forEach((b, i) => {
    nodes.push({ kind: "native", id: nodeId.native(page.id, b.key), x: rnd(pos[i].x), y: rnd(pos[i].y), w: b.w, h: b.h, render: b.render, props: b.props, z: 1 })
  })
  return nodes
}
