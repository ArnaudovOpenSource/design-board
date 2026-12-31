/** Builds the layers tree of a page from its canvas nodes (sections → rows → frames on screens pages). */
import { parseFrameId } from "../../shared/ids"
import type { BoardDoc, Manifest, PageSpec } from "../../shared/types"
import type { CanvasNode } from "../store/contract"
import { rowKey } from "../pages/screens"

export type LayerKind = CanvasNode["kind"] | "missing" | "proposal"

export interface LayerItem {
  id: string
  name: string
  /** muted text on the right */
  meta?: string
  kind: LayerKind
  node: CanvasNode
  children: LayerItem[]
}

function nameOf(n: CanvasNode, board: Pick<BoardDoc, "notes">): string {
  switch (n.kind) {
    case "frame":
      return n.label
    case "clip":
      return n.label || n.layer || n.frame
    case "image":
      return n.label ?? n.src.split("/").pop() ?? n.id
    case "section":
    case "label":
      return n.title
    case "native": {
      const t = (n.props as { title?: unknown } | undefined)?.title
      if (typeof t === "string" && t) return t
      // "audit.contrast" → "Contrast", "foundations.color-ramp" → "Color ramp"
      const last = n.render.split(/[./:]/).pop() ?? n.render
      const words = last.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[-_]+/g, " ").trim()
      return words ? words[0].toUpperCase() + words.slice(1) : n.render
    }
    case "note": {
      const note = board.notes.find((x) => x.id === n.note)
      const line = note?.text.trim().split("\n")[0]
      return line ? line.slice(0, 60) : "Empty note"
    }
  }
}

function itemOf(n: CanvasNode, m: Manifest, board: Pick<BoardDoc, "notes">, frames: Set<string>): LayerItem {
  let kind: LayerKind = n.kind
  let meta: string | undefined
  if (n.kind === "frame") {
    if (n.proposal) kind = "proposal"
    else if (n.live) meta = n.live.story !== n.live.slot ? n.sublabel : "live"
    else if (!frames.has(n.frame)) {
      kind = "missing"
      meta = "not captured"
    }
  } else if (n.kind === "label" && n.eyebrow) {
    meta = n.eyebrow.split(" · ")[0]
  } else if (n.kind === "clip") {
    meta = n.sublabel
  }
  return { id: n.id, name: nameOf(n, board), meta, kind, node: n, children: [] }
}

const byPosition = (a: CanvasNode, b: CanvasNode) => a.y - b.y || a.x - b.x

function inside(outer: CanvasNode, n: CanvasNode): boolean {
  const cx = n.x + n.w / 2
  const cy = n.y + n.h / 2
  return cx >= outer.x && cx <= outer.x + outer.w && cy >= outer.y && cy <= outer.y + outer.h
}

/** `board`: only the notes are read (the tree must not rebuild on camera, comment or token edits). */
export function buildLayerTree(page: PageSpec | undefined, nodes: readonly CanvasNode[], m: Manifest | null, board: Pick<BoardDoc, "notes">): LayerItem[] {
  if (!page || !m) return []
  const frames = new Set(m.frames.map((f) => f.id))
  // column headers of screens sections are labels of the frames, not layers of their own
  const sorted = nodes.filter((n) => !(n.kind === "native" && n.render === "screens.columns")).sort(byPosition)
  const sections = sorted.filter((n) => n.kind === "section")
  const used = new Set<string>()
  const out: LayerItem[] = []

  if (page.kind === "screens") {
    const rowPrefix = `row:${page.id}:`
    const rows = new Map<string, LayerItem>()
    for (const n of sorted) {
      if (n.kind === "label" && n.id.startsWith(rowPrefix)) rows.set(n.id.slice(rowPrefix.length), itemOf(n, m, board, frames))
    }
    for (const n of sorted) {
      if (n.kind !== "frame" || n.proposal) continue
      const k = parseFrameId(n.frame)
      // a token set's mirror section (tweak): its frame and row ids share the "~<set>" suffix
      const mirror = n.id.slice(`frame:${n.frame}`.length)
      const row = k ? rows.get(rowKey(k.target, k.state) + mirror) : undefined
      if (!row) continue
      row.children.push(itemOf(n, m, board, frames))
      used.add(n.id)
    }
    for (const s of sections) {
      const item = itemOf(s, m, board, frames)
      used.add(s.id)
      for (const [, row] of rows) {
        if (used.has(row.id) || !inside(s, row.node)) continue
        item.children.push(row)
        used.add(row.id)
      }
      out.push(item)
    }
    for (const [, row] of rows) {
      if (!used.has(row.id)) {
        out.push(row)
        used.add(row.id)
      }
    }
  } else {
    for (const s of sections) {
      const item = itemOf(s, m, board, frames)
      used.add(s.id)
      for (const n of sorted) {
        if (n.kind === "section" || used.has(n.id) || !inside(s, n)) continue
        item.children.push(itemOf(n, m, board, frames))
        used.add(n.id)
      }
      out.push(item)
    }
  }
  for (const n of sorted) {
    if (used.has(n.id)) continue
    out.push(itemOf(n, m, board, frames))
  }
  return out
}

/** Lowercase words without punctuation: "Mobile · Dark" → ["mobile", "dark"]. */
function words(s: string): string[] {
  return s
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
}

/**
 * Items matching `q` with their ancestors. Every word of the query must appear (as a word prefix) in
 * the item's name/meta or in its ancestors' names: "planner dark" finds the Dark frames of the planner
 * rows, "mobile dark" the Mobile · Dark frames everywhere.
 */
export function filterTree(items: LayerItem[], q: string): LayerItem[] {
  const needles = words(q)
  if (!needles.length) return items
  const covers = (hay: string[], ns: string[]) => ns.every((n) => hay.some((w) => w.startsWith(n)))
  const walk = (list: LayerItem[], inherited: string[]): LayerItem[] => {
    const out: LayerItem[] = []
    for (const it of list) {
      const own = [...words(it.name), ...words(it.meta ?? "")]
      const hay = [...inherited, ...own]
      const kids = walk(it.children, hay)
      // the item itself must contribute a word (the section alone does not make every frame a hit)
      const hit = covers(hay, needles) && needles.some((n) => own.some((w) => w.startsWith(n)))
      if (hit || kids.length) out.push({ ...it, children: hit && !kids.length ? it.children : kids })
    }
    return out
  }
  return walk(items, [])
}

/** id → ancestor ids (for auto-expanding the path to a selected node). */
export function ancestorsIndex(items: LayerItem[]): Map<string, string[]> {
  const out = new Map<string, string[]>()
  const walk = (list: LayerItem[], path: string[]) => {
    for (const it of list) {
      out.set(it.id, path)
      if (it.children.length) walk(it.children, [...path, it.id])
    }
  }
  walk(items, [])
  return out
}
