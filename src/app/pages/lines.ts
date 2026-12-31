import type { CanvasNode } from "../store/contract"

export interface Block {
  section: CanvasNode
  body: CanvasNode[]
}

/** Sections of long pages stand next to each other; a new line begins when the board gets much wider than high. */
export function inLines(sections: Block[], gap: number): CanvasNode[] {
  const total = sections.reduce((n, s) => n + s.section.w * s.section.h, 0)
  const lineW = Math.max(...sections.map((s) => s.section.w), Math.sqrt(total * 2), 0)
  const out: CanvasNode[] = []
  let x = 0
  let y = 0
  let lineH = 0
  for (const s of sections) {
    if (x > 0 && x + s.section.w > lineW) {
      x = 0
      y += lineH + gap
      lineH = 0
    }
    for (const n of [s.section, ...s.body]) out.push({ ...n, x: n.x + x, y: n.y + y })
    x += s.section.w + gap
    lineH = Math.max(lineH, s.section.h)
  }
  return out
}
