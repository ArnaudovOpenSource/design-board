/** How a group of designs is broken into lines (no board, no browser: scripts/check-drawings.ts runs it). */
/** The part of the window a group is looked at in, and what the bars and the title need of it (screen px). */
export const VIEW = { w: 860, h: 760, head: 104, bar: 78 } as const

/** How many options stand side by side for the group to be seen largest, and the zoom it is then seen at. */
export function bestColumns(sizes: readonly { w: number; h: number }[], gap: number, pad: number): { columns: number; zoom: number } {
  let best = { columns: sizes.length, zoom: 0 }
  // from one line down: a taller block must be clearly better before the line is broken
  for (let columns = sizes.length; columns >= 1; columns--) {
    const lines = Array.from({ length: Math.ceil(sizes.length / columns) }, (_, i) => sizes.slice(i * columns, (i + 1) * columns))
    const w = Math.max(...lines.map((l) => l.reduce((n, s) => n + s.w, 0) + (l.length - 1) * gap)) + 2 * pad
    const h = lines.reduce((n, l) => n + Math.max(...l.map((s) => s.h)), 0) + pad
    const zoom = Math.min(1, VIEW.w / w, (VIEW.h - VIEW.head - (lines.length - 1) * VIEW.bar) / h)
    if (zoom > best.zoom * 1.1) best = { columns, zoom }
  }
  return best
}
