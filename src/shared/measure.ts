/** Type, spacing, sizes and corners of a frame, read from its census, so two pages can stand in one table. */
import type { CensusRow } from "./types"

export interface Measure {
  key: string
  label: string
  value: string
}

type Row = CensusRow & { size: number; chars: number }

const px = (v: string | number | null | undefined): number => (typeof v === "number" ? v : Number.parseFloat(v || "")) || 0
const r1 = (n: number) => String(Math.round(n * 10) / 10)

/** The value most of the weight has. */
function most<T>(items: T[], key: (x: T) => string, weight: (x: T) => number): T | undefined {
  const sum = new Map<string, { w: number; x: T }>()
  for (const x of items) {
    const k = key(x)
    const at = sum.get(k)
    if (at) at.w += weight(x)
    else sum.set(k, { w: weight(x), x })
  }
  return [...sum.values()].sort((a, b) => b.w - a.w)[0]?.x
}

const median = (list: number[]) => (list.length ? [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)] : 0)

const family = (ff: string | undefined) => (ff ?? "").split(",")[0].replace(/["']/g, "").replace(/^__(.+?)_[0-9a-f]{6}$/i, "$1").replace(/_/g, " ").trim()

export function measureFrame(rows: CensusRow[], width: number): Measure[] {
  const byId = new Map(rows.map((r) => [r.id, r]))
  const up = (r: CensusRow, test: (x: CensusRow) => boolean, max = 12): CensusRow | undefined => {
    let at: CensusRow | undefined = r
    for (let i = 0; at && i < max; i++, at = at.p ? byId.get(at.p) : undefined) if (test(at)) return at
    return undefined
  }
  const seen = rows.filter((r) => r.r[2] > 1 && r.r[3] > 1)
  const text: Row[] = seen.filter((r) => r.tx && r.fs).map((r) => ({ ...r, size: px(r.fs), chars: r.tx!.length }))
  const out: Measure[] = []
  const put = (key: string, label: string, value: string | undefined) => value && out.push({ key, label, value })
  const type = (key: string, label: string, r: Row | undefined) => {
    if (!r) return
    const lh = px(r.lh)
    const ls = px(r.ls)
    put(key, label, `${r1(r.size)}${lh ? ` / ${r1(lh)}` : ""}, ${r.fw ?? 400}${Math.abs(ls) > 0.01 ? `, ${r1(ls * 100) === "0" ? r1(ls) : String(Math.round(ls * 100) / 100)} tracking` : ""}`)
    put(`${key}-font`, `${label}, font`, family(r.ff))
  }
  const same = (r: Row) => `${r.ff}|${r.size}|${r.fw}|${r.lh}`
  const inTag = (tags: string[]) => text.filter((r) => up(r, (x) => tags.includes(x.tag), 4))
  const biggest = (list: Row[]) => [...list].sort((a, b) => b.size - a.size || b.chars - a.chars)[0]

  const h1 = biggest(inTag(["h1"])) ?? biggest(text)
  type("h1", "Main heading", h1)
  type("h2", "Section heading", most(inTag(["h2"]), same, (r) => r.chars))
  type("h3", "Small heading", most(inTag(["h3", "h4"]), same, (r) => r.chars))
  const inButton = (r: CensusRow) => up(r, (x) => x.tag === "button" || (x.tag === "a" && !!x.bg), 4)
  const body = text.filter((r) => r.chars >= 40 && !up(r, (x) => /^h[1-6]$/.test(x.tag), 4) && !up(r, (x) => x.tag === "footer"))
  type("text", "Text", most(body, same, (r) => r.chars))
  const menu = text.filter((r) => up(r, (x) => x.tag === "header" || x.tag === "nav") && r.r[1] < 160 && !inButton(r))
  type("menu", "Menu", most(menu, same, () => 1))

  const buttons = seen.filter((r) => (r.tag === "button" || r.tag === "a") && r.bg && r.r[2] >= 60 && r.r[3] >= 24 && r.r[3] <= 90)
  const button = most(buttons, (r) => `${Math.round(r.r[3])}|${r.rad}|${r.pad}`, (r) => r.r[2])
  if (button) {
    put("button", "Button, height", r1(button.r[3]))
    put("button-pad", "Button, space inside", button.pad && sides(button.pad))
    put("button-rad", "Button, corners", button.rad ? cornerWord(button.rad, button.r[3]) : "0")
    const label = text.find((r) => inButton(r)?.id === button.id)
    if (label) put("button-type", "Button, text", `${r1(label.size)}, ${label.fw ?? 400}`)
  }

  const boxes = seen.filter((r) => r.rad && r.r[2] >= 120 && r.r[3] >= 80 && r.tag !== "button")
  const box = most(boxes, (r) => r.rad!, () => 1)
  if (box) put("corners", "Cards, corners", cornerWord(box.rad!, box.r[3]))
  const card = most(boxes.filter((r) => r.pad), (r) => r.pad!, () => 1)
  if (card?.pad) put("card-pad", "Cards, space inside", sides(card.pad))

  if (text.length) {
    const wide = text.filter((r) => r.r[0] >= 0 && r.r[0] + r.r[2] <= width + 1)
    const left = [...wide].sort((a, b) => a.r[0] - b.r[0])[Math.floor(wide.length * 0.05)]?.r[0] ?? 0
    const rights = wide.map((r) => r.r[0] + r.r[2]).sort((a, b) => a - b)
    const right = rights[Math.floor(rights.length * 0.97)] ?? width
    put("content", "Content, width", String(Math.round(right - left)))
    put("side", "Space at the side", String(Math.round(left)))
  }

  // from the last words of one section to the first of the next
  const sections = seen.filter((r) => (r.tag === "section" || r.tag === "article") && r.r[2] > width * 0.7 && r.r[3] > 120 && !up({ ...r, id: "" }, (x) => x.id !== "" && x.id !== r.id && (x.tag === "section" || x.tag === "article")))
  const gaps: number[] = []
  const sorted = [...sections].sort((a, b) => a.r[1] - b.r[1])
  const edge = (s: CensusRow, side: "first" | "last") => {
    const inside = text.filter((t) => t.r[1] >= s.r[1] - 1 && t.r[1] + t.r[3] <= s.r[1] + s.r[3] + 1)
    if (!inside.length) return null
    return side === "first" ? Math.min(...inside.map((t) => t.r[1])) : Math.max(...inside.map((t) => t.r[1] + t.r[3]))
  }
  for (let i = 1; i < sorted.length; i++) {
    const a = edge(sorted[i - 1], "last")
    const b = edge(sorted[i], "first")
    if (a !== null && b !== null && b - a > 16 && b - a < 900) gaps.push(b - a)
  }
  if (gaps.length) put("sections", "Between sections", String(Math.round(median(gaps))))
  const sizes = new Set(text.map((r) => r1(r.size)))
  put("sizes", "Text sizes in use", String(sizes.size))
  put("fonts", "Fonts in use", String(new Set(text.map((r) => family(r.ff))).size))
  return out
}

function cornerWord(rad: string, h: number): string {
  const first = px(rad.split(/[\s/]/)[0])
  if (rad.includes("%") ? first >= 50 : first >= h / 2 - 1) return "round"
  return sides(rad)
}

/** "16 16 16 16" → "16", "8 24 8 24" → "8 24" */
function sides(v: string): string {
  const [t, r, b, l] = v.replace(/px/g, "").trim().split(/\s+/)
  if (l === undefined) return v.replace(/px/g, "")
  return t === b && r === l ? (t === r ? t : `${t} ${r}`) : `${t} ${r} ${b} ${l}`
}

export interface MeasurePair {
  key: string
  label: string
  yours?: string
  theirs?: string
  same: boolean
}

export function compareMeasures(yours: Measure[], theirs: Measure[]): MeasurePair[] {
  const order = [...yours.map((m) => m.key)]
  theirs.forEach((m, i) => {
    if (order.includes(m.key)) return
    const before = theirs[i - 1]?.key
    order.splice(before ? order.indexOf(before) + 1 : 0, 0, m.key)
  })
  return order.map((key) => {
    const a = yours.find((m) => m.key === key)
    const b = theirs.find((m) => m.key === key)
    return { key, label: (a ?? b)!.label, yours: a?.value, theirs: b?.value, same: !!a && !!b && a.value === b.value }
  })
}
