/**
 * Work page: every screen and drawing by its state of work, one block per state under the other. A screen shows the top of
 * its page at computer and phone width; the bar over it names it, opens it and changes its state.
 */
import type { PageSpec } from "../../shared/types"
import { nodeId } from "../../shared/ids"
import { WORK_STATES, workOf, type WorkKey } from "../../shared/work"
import type { CanvasNode } from "../store/contract"
import type { LayoutContext } from "./types"

const L = { pad: 96, head: 300, bar: 420, row: 120, inner: 64, col: 160, gap: 420, top: 900, across: 4, empty: 200 } as const

interface Card {
  key: string
  title: string
  /** the node on its own page */
  open: string
  shots: { frame: string; w: number; h: number; label: string; cut: boolean }[]
}

export function workCards(ctx: Pick<LayoutContext, "manifest" | "board">): Card[] {
  const { manifest: m, board } = ctx
  const cards: Card[] = []
  for (const t of m.targets) {
    const frames = m.frames.filter((f) => f.target === t.id && f.state === (t.states[0]?.id ?? "default")).sort((a, b) => b.width - a.width)
    const seen = new Set<string>()
    const shots = frames.filter((f) => !seen.has(f.viewport) && seen.add(f.viewport))
    if (!shots.length) continue
    cards.push({
      key: t.id,
      title: `${t.section}, ${t.title}`,
      open: nodeId.frame(shots[0].id),
      shots: shots.map((f) => ({ frame: f.id, w: f.width, h: Math.min(f.height, L.top), label: m.viewports[f.viewport]?.label ?? f.viewport, cut: f.height > L.top })),
    })
  }
  for (const p of board.proposals)
    if (p.sizes)
      cards.push({ key: `proposal:${p.id}`, title: p.title, open: nodeId.proposal(p.id), shots: p.sizes.map((s) => ({ frame: s.frame, w: s.w, h: Math.min(s.h, L.top), label: `${s.w} wide`, cut: s.h > L.top })) })
  return cards
}

export function layoutWork(page: PageSpec, ctx: LayoutContext): CanvasNode[] {
  const cards = workCards(ctx)
  const by = new Map<WorkKey, Card[]>()
  for (const c of cards) {
    const s = workOf(ctx.board, c.key)
    by.set(s, [...(by.get(s) ?? []), c])
  }
  const out: CanvasNode[] = []
  const cardW = (c: Card) => c.shots.reduce((n, s) => n + s.w + L.inner, -L.inner)
  // one grid for all states, so that the blocks have one width and the page is readable whole
  const colW = Math.max(1894, ...cards.map(cardW))
  const w = 2 * L.pad + L.across * colW + (L.across - 1) * L.col
  let top = 0
  for (const s of WORK_STATES) {
    const list = by.get(s.id) ?? []
    const body: CanvasNode[] = []
    let y = top + L.head
    for (let i = 0; i < list.length; i += L.across) {
      const line = list.slice(i, i + L.across)
      line.forEach((c, k) => {
        let cx = L.pad + k * (colW + L.col)
        body.push({ kind: "native", id: `work:${c.key}:bar`, render: "work.bar", props: { of: c.key, title: c.title, open: c.open }, x: cx, y, w: colW, h: L.bar, z: 1 })
        for (const shot of c.shots) {
          body.push({ kind: "clip", id: `work:${c.key}:${shot.w}`, frame: shot.frame, rect: { x: 0, y: 0, w: shot.w, h: shot.h }, x: cx, y: y + L.bar, w: shot.w, h: shot.h, z: 1, layer: shot.label })
          cx += shot.w + L.inner
        }
      })
      y += L.bar + Math.max(...line.map((c) => Math.max(...c.shots.map((h) => h.h)))) + L.row
    }
    const h = list.length ? y - L.row + L.pad - top : L.empty
    out.push({ kind: "section", id: nodeId.section(page.id, s.id), x: 0, y: top, w, h, z: 0, title: s.label, eyebrow: list.length ? `${list.length} screen${list.length === 1 ? "" : "s"}` : "None" }, ...body)
    top += h + L.gap
  }
  return out
}
