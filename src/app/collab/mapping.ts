/**
 * Cursor positions are world px of the SENDER's layout of a page (docs/COLLAB.md §4). Two people with
 * the same page and filters have the same layout, so the point is used as is — at any zoom or pan,
 * since every viewer applies their own camera. With different filters (Mira shows only Light, I show
 * Light + Dark) the same frame sits elsewhere: the point is mapped onto the same node in my layout —
 * the topmost node under it in theirs that I also have, at the same relative position (or the nearest
 * shared node within 600 px; else the cursor is hidden rather than drawn over an unrelated frame).
 * Their layout is computed once per (page, their filters, their token set) and my layout version.
 */
import type { PresenceFilters } from "../../shared/types"
import { layoutPage } from "../pages"
import type { CanvasNode, Store } from "../store/contract"
import { sanitizeFilters } from "../store/slices/view"

export type PointMapper = (x: number, y: number) => { x: number; y: number } | null

const identity: PointMapper = (x, y) => ({ x, y })

const NEAR_PX = 600

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i])
}

export function sameFilters(a: PresenceFilters, b: PresenceFilters): boolean {
  return sameList(a.themes, b.themes) && sameList(a.viewports, b.viewports) && a.locale === b.locale
}

function rank(n: CanvasNode): number {
  return n.kind === "note" ? 3 : n.kind === "section" ? 0 : n.kind === "label" ? 1 : 2
}

/** their layouts, per my layout version (the nodes array changes whenever a layout input does) */
const cache = new WeakMap<readonly CanvasNode[], Map<string, CanvasNode[]>>()

function theirLayout(s: Store, page: string, filters: PresenceFilters, activeSet: string | null): CanvasNode[] {
  const key = `${page}|${filters.themes.join(",")}|${filters.viewports.join(",")}|${filters.locale}|${activeSet ?? ""}`
  let byKey = cache.get(s.nodes)
  if (!byKey) {
    byKey = new Map()
    cache.set(s.nodes, byKey)
  }
  const hit = byKey.get(key)
  if (hit) return hit
  const spec = s.manifest?.pages.find((p) => p.id === page)
  let nodes: CanvasNode[] = []
  if (spec && s.manifest) {
    const f = sanitizeFilters(s.manifest, filters)
    const pos = s.board.positions
    nodes = layoutPage(spec, { manifest: s.manifest, components: s.components, tokens: s.tokens, audit: s.audit, board: s.board, filters: f, activeSet }).map((n) => {
      const p = n.kind === "note" ? undefined : pos[n.id]
      return p && Number.isFinite(p.x) && Number.isFinite(p.y) ? { ...n, x: p.x, y: p.y } : n
    })
  }
  if (byKey.size > 8) byKey.clear()
  byKey.set(key, nodes)
  return nodes
}

/**
 * A mapper from a peer's world coordinates on my page to mine, or identity when our layouts agree.
 * `mine` = the store's laid-out nodes by id.
 */
export function mapperFor(s: Store, mine: Map<string, CanvasNode>, theirs: { filters: PresenceFilters | null; activeSet: string | null }): PointMapper {
  if (!theirs.filters || !s.page || sameFilters(s.filters, theirs.filters)) return identity
  // only the Foundations layout reads the token set: elsewhere the set does not move anything
  const kind = s.manifest?.pages.find((p) => p.id === s.page)?.kind
  const nodes = theirLayout(s, s.page, theirs.filters, kind === "foundations" ? theirs.activeSet : null)
  return (x, y) => {
    let best: CanvasNode | null = null
    for (const n of nodes) {
      if (x < n.x || y < n.y || x > n.x + n.w || y > n.y + n.h || !mine.has(n.id)) continue
      if (!best || rank(n) > rank(best) || (rank(n) === rank(best) && n.w * n.h < best.w * best.h)) best = n
    }
    if (best && best.kind !== "section") {
      const m = mine.get(best.id)!
      return { x: m.x + ((x - best.x) / Math.max(1, best.w)) * m.w, y: m.y + ((y - best.y) / Math.max(1, best.h)) * m.h }
    }
    // between frames (or only over a section): the nearest shared content node, same offset
    let near: CanvasNode | null = null
    let nearD = NEAR_PX
    for (const n of nodes) {
      if (n.kind === "section" || !mine.has(n.id)) continue
      const dx = x < n.x ? n.x - x : x > n.x + n.w ? x - n.x - n.w : 0
      const dy = y < n.y ? n.y - y : y > n.y + n.h ? y - n.y - n.h : 0
      const d = Math.hypot(dx, dy)
      if (d < nearD) {
        nearD = d
        near = n
      }
    }
    if (near) {
      const m = mine.get(near.id)!
      return { x: m.x + (x - near.x), y: m.y + (y - near.y) }
    }
    if (best) {
      const m = mine.get(best.id)!
      return { x: m.x + ((x - best.x) / Math.max(1, best.w)) * m.w, y: m.y + ((y - best.y) / Math.max(1, best.h)) * m.h }
    }
    return null
  }
}
