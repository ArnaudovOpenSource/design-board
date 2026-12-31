/**
 * What changed between two captures of a screen, in plain words (isomorphic, no DOM, no Node).
 *
 * 1. The two element trees (census rows) are matched: identical subtrees first, then the best alignment
 *    of the children by tag, classes, words and size, then identical pieces that went to another parent.
 * 2. Every matched pair is compared: words, colours, type, corners, spacing, picture. Size and place only
 *    count where they are the cause: a section that grew because a line was added is not reported, nor is
 *    everything below it that slid down.
 * 3. The same change in many places (a brand colour) is one line with a count and all its places.
 */
import type { CensusRow, ChangeKind, FrameChange, FrameDiff } from "./types"

export interface DiffSide {
  id: string
  width: number
  height: number
  rows: CensusRow[]
  /** own text per element id (the census cuts it at 60 characters) */
  texts?: ReadonlyMap<string, string>
  /** picture address per element id */
  pictures?: ReadonlyMap<string, string>
}

/** Pixels of two elements that say the same otherwise: the share that differs (0..1), null = not compared. */
export type LooksDifferent = (before: CensusRow, after: CensusRow) => number | null

type Box = [number, number, number, number]

interface N {
  row: CensusRow
  up: N | null
  kids: N[]
  text: string
  cls: Set<string>
  sig: string
  words: Set<string>
  size: number
  match: N | null
  /** something about this element itself changed (its box may follow) */
  own: boolean
}

const TOL = 1.5
const MAX_LINES = 80
const MEDIA = new Set(["img", "picture", "video", "canvas", "svg", "image"])

// ── trees ────────────────────────────────────────────────────────────────────

function tree(side: DiffSide): { roots: N[]; all: N[] } {
  const byId = new Map<string, N>()
  const all: N[] = []
  const roots: N[] = []
  for (const row of side.rows) {
    const text = side.texts?.get(row.id) ?? row.tx ?? ""
    const n: N = { row, up: null, kids: [], text, cls: new Set((row.cls ?? "").split(/\s+/).filter(Boolean)), sig: "", words: new Set(), size: 1, match: null, own: false }
    byId.set(row.id, n)
    all.push(n)
    const up = row.p ? byId.get(row.p) : undefined
    if (up) {
      n.up = up
      up.kids.push(n)
    } else roots.push(n)
  }
  for (let i = all.length - 1; i >= 0; i--) {
    const n = all[i]
    for (const w of n.text.toLowerCase().split(/[^\p{L}\p{N}]+/u)) if (w) n.words.add(w)
    for (const k of n.kids) {
      n.size += k.size
      if (n.words.size < 200) for (const w of k.words) n.words.add(w)
    }
    n.sig = hash(`${n.row.tag}|${n.text}|${[...n.cls].join(" ")}|${side.pictures?.get(n.row.id) ?? ""}|${n.kids.map((k) => k.sig).join(",")}`)
  }
  return { roots, all }
}

function hash(s: string): string {
  let a = 0x811c9dc5
  let b = 0x1000193
  for (let i = 0; i < s.length; i++) {
    a = Math.imul(a ^ s.charCodeAt(i), 0x01000193)
    b = Math.imul(b ^ s.charCodeAt(i), 0x5bd1e995)
  }
  return (a >>> 0).toString(36) + (b >>> 0).toString(36)
}

function overlap(a: Set<string>, b: Set<string>): number {
  if (!a.size && !b.size) return 1
  if (!a.size || !b.size) return 0
  let n = 0
  for (const x of a) if (b.has(x)) n++
  return n / (a.size + b.size - n)
}

const near = (a: number, b: number) => (a === b ? 1 : Math.min(a, b) / Math.max(a, b, 1))

/** How likely two elements are the same one (0 = they cannot be). */
function score(a: N, b: N): number {
  if (a.row.tag !== b.row.tag) return 0
  if (a.sig === b.sig) return 12 + Math.min(20, a.size) * 0.3
  let s = 0.6 + near(a.row.r[2], b.row.r[2]) * 0.5 + near(a.row.r[3], b.row.r[3]) * 0.3
  s += overlap(a.cls, b.cls) * (a.cls.size || b.cls.size ? 3 : 0.6)
  if (a.words.size || b.words.size) s += overlap(a.words, b.words) * 5
  if (a.text && a.text === b.text) s += 2
  s += near(a.kids.length, b.kids.length) * 0.5
  return s
}

function pair(a: N, b: N): void {
  a.match = b
  b.match = a
}

/** Identical subtrees: the same shape, element by element. */
function pairAll(a: N, b: N): void {
  if (a.match || b.match) return
  pair(a, b)
  for (let i = 0; i < a.kids.length && i < b.kids.length; i++) pairAll(a.kids[i], b.kids[i])
}

function align(as: N[], bs: N[]): void {
  let lo = 0
  while (lo < as.length && lo < bs.length && as[lo].sig === bs[lo].sig) {
    pairAll(as[lo], bs[lo])
    lo++
  }
  let ea = as.length
  let eb = bs.length
  while (ea > lo && eb > lo && as[ea - 1].sig === bs[eb - 1].sig) {
    pairAll(as[ea - 1], bs[eb - 1])
    ea--
    eb--
  }
  const A = as.slice(lo, ea)
  const B = bs.slice(lo, eb)
  if (!A.length || !B.length) return
  const w = B.length + 1
  if (A.length * B.length > 400_000) {
    for (let i = 0; i < Math.min(A.length, B.length); i++) if (A[i].row.tag === B[i].row.tag) join(A[i], B[i])
    return
  }
  const best = new Float64Array((A.length + 1) * w)
  const sc = new Float64Array(A.length * B.length)
  for (let i = A.length - 1; i >= 0; i--)
    for (let j = B.length - 1; j >= 0; j--) {
      const s = score(A[i], B[j])
      sc[i * B.length + j] = s
      const take = s >= 1.6 ? s + best[(i + 1) * w + j + 1] : -1
      best[i * w + j] = Math.max(take, best[(i + 1) * w + j], best[i * w + j + 1])
    }
  let i = 0
  let j = 0
  while (i < A.length && j < B.length) {
    const s = sc[i * B.length + j]
    if (s >= 1.6 && best[i * w + j] === s + best[(i + 1) * w + j + 1]) {
      join(A[i], B[j])
      i++
      j++
    } else if (best[i * w + j] === best[(i + 1) * w + j]) i++
    else j++
  }
}

function join(a: N, b: N): void {
  if (a.match || b.match) return
  if (a.sig === b.sig) return pairAll(a, b)
  pair(a, b)
  align(a.kids, b.kids)
}

/** Pieces that went to another parent (a new wrapper, another column) are the same pieces. */
function rejoin(as: N[], bs: N[]): void {
  const free = new Map<string, N[]>()
  for (const b of bs) if (!b.match && (b.text || b.kids.length)) free.set(b.sig, [...(free.get(b.sig) ?? []), b])
  for (const a of as) {
    if (a.match) continue
    const hit = free.get(a.sig)?.find((b) => !b.match)
    if (hit) pairAll(a, hit)
  }
}

// ── names in plain words ─────────────────────────────────────────────────────

const cut = (s: string, n = 48) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s)
const q = (s: string) => `“${cut(s)}”`

function firstText(n: N): string {
  if (n.text) return n.text
  for (const k of n.kids) {
    const t = firstText(k)
    if (t) return t
  }
  return ""
}

function headingIn(n: N): string {
  if (/^h[1-6]$/.test(n.row.tag)) return firstText(n)
  for (const k of n.kids) {
    const t = headingIn(k)
    if (t) return t
  }
  return ""
}

/** ` in the part “…”` for things without words of their own */
function place(n: N): string {
  for (let p = n.up; p; p = p.up) {
    if (p.row.tag === "header") return " in the top bar"
    if (p.row.tag === "footer") return " in the footer"
    if (p.row.tag === "body" || p.row.tag === "html") return ""
    const h = headingIn(p) || (p.size < 40 ? firstText(p) : "")
    if (h) return ` at ${q(h)}`
  }
  return ""
}

export function nameOf(n: N): string {
  const { tag, r } = n.row
  const t = firstText(n)
  if (/^h[1-6]$/.test(tag)) return `the heading ${q(t)}`
  const link = tag === "a" || n.up?.row.tag === "a"
  if (tag === "button" || (link && (n.row.bg || n.row.bw) && r[3] <= 80) || [...n.cls].some((c) => /^(btn|button)\b/i.test(c))) return t ? `the button ${q(t)}` : `a button${place(n)}`
  if (tag === "a") return t ? `the link ${q(t)}` : `a link${place(n)}`
  if (tag === "video") return `the video${place(n)}`
  if (tag === "svg" || n.up?.row.tag === "svg" || n.up?.up?.row.tag === "svg") return `${r[2] <= 72 && r[3] <= 72 ? "the icon" : "the drawing"}${place(n)}`
  if (MEDIA.has(tag)) return `the picture${place(n)}`
  if (tag === "input" || tag === "textarea" || tag === "select") return `the field${place(n)}`
  if (tag === "nav") return "the menu"
  if (tag === "header") return "the top bar"
  if (tag === "footer") return "the footer"
  if (tag === "html" || tag === "body") return "the page"
  if (n.text && !n.kids.length) return `the text ${q(n.text)}`
  if (t) return `the ${n.size > 1 ? "block" : "text"} ${q(t)}`
  if (r[3] <= 2 || r[2] <= 2) return `a line${place(n)}`
  return `a box${place(n)}`
}

const cap = (s: string) => s[0].toUpperCase() + s.slice(1)

// ── the comparison ───────────────────────────────────────────────────────────

interface Raw {
  kind: ChangeKind
  /** the same key = the same change in another place */
  key: string
  a?: N
  b?: N
  /** the sentence for one place / for many (count > 1) */
  one: string
  many?: (count: number, first: string) => string
  from?: string
  to?: string
  /** which properties (colour lines name them) */
  what?: string
}

const num = (n: number) => String(Math.round(n * 10) / 10)
const px4 = (v: string | undefined) => {
  const p = (v ?? "0 0 0 0").split(" ")
  return p.every((x) => x === p[0]) ? `${p[0]}` : p[0] === p[2] && p[1] === p[3] ? `${p[0]} ${p[1]}` : p.join(" ")
}
const d = (n: N): Box => {
  const a = n.row.r
  const b = n.match!.row.r
  return [b[0] - a[0], b[1] - a[1], b[2] - a[2], b[3] - a[3]]
}
const flat = (v: number) => Math.abs(v) <= TOL

export function diffFrames(before: DiffSide, after: DiffSide, looks?: LooksDifferent): FrameDiff {
  const A = tree(before)
  const B = tree(after)
  align(A.roots, B.roots)
  rejoin(A.all, B.all)

  const raw: Raw[] = []
  const style = (n: N, kind: ChangeKind, prop: string, from: string, to: string, say: (name: string) => string, many: string) => {
    n.own = true
    raw.push({ kind, key: `${kind}|${prop}|${from}|${to}`, a: n, b: n.match!, one: say(nameOf(n.match!)), many: (c, first) => `${many} went from ${from} to ${to} in ${c} places, first ${first}`, from, to })
  }

  // words, colours, type, shape, spacing, pictures
  for (const n of A.all) {
    const m = n.match
    if (!m) continue
    const a = n.row
    const b = m.row
    if (n.text !== m.text) {
      n.own = true
      const one = !n.text ? `${cap(nameOf(m))} has new words` : !m.text ? `The words ${q(n.text)} are gone` : `${cap(nameOf(n))} now says ${q(m.text)}`
      raw.push({ kind: "text", key: `text|${n.text}|${m.text}`, a: n, b: m, one, many: (c) => `${q(n.text)} now says ${q(m.text)} in ${c} places`, from: n.text, to: m.text })
    }
    const colour = (from: string | undefined, to: string | undefined, what: string) => {
      if (from === to) return
      n.own = true
      const name = nameOf(m)
      const one = from && to ? `The ${what} of ${name} went from ${from} to ${to}` : to ? `${cap(name)} now has a ${what}, ${to}` : `${cap(name)} no longer has its ${what}, ${from}`
      raw.push({ kind: "colour", key: `colour|${from}|${to}`, a: n, b: m, one, many: (c, first) => (from && to ? `${from} became ${to} in ${c} places, first ${first}` : to ? `${to} is new in ${c} places, first ${first}` : `${from} is gone in ${c} places, first ${first}`), from, to, what })
    }
    if (n.text && m.text) colour(a.c, b.c, "text colour")
    colour(a.bg, b.bg, "background")
    colour(a.bc, b.bc, "border")
    colour(a.fill, b.fill, "colour")
    if (a.stroke !== b.stroke) colour(a.stroke, b.stroke, "line colour")
    if (n.text && m.text) {
      if (a.ff !== b.ff) style(n, "type", "font", a.ff ?? "?", b.ff ?? "?", (x) => `The font of ${x} went from ${a.ff} to ${b.ff}`, "The font")
      if (a.fs !== b.fs) style(n, "type", "size", num(a.fs ?? 0), num(b.fs ?? 0), (x) => `The text size of ${x} went from ${num(a.fs ?? 0)} to ${num(b.fs ?? 0)}`, "The text size")
      if (a.fw !== b.fw) style(n, "type", "weight", String(a.fw), String(b.fw), (x) => `The weight of ${x} went from ${a.fw} to ${b.fw}`, "The text weight")
      if (a.fs === b.fs && (a.lh ?? 0) !== (b.lh ?? 0)) style(n, "type", "lines", a.lh ? num(a.lh) : "normal", b.lh ? num(b.lh) : "normal", (x) => `The line height of ${x} went from ${a.lh ?? "normal"} to ${b.lh ?? "normal"}`, "The line height")
      if (a.fs === b.fs && (a.ls ?? 0) !== (b.ls ?? 0)) style(n, "type", "letters", num(a.ls ?? 0), num(b.ls ?? 0), (x) => `The letter spacing of ${x} went from ${num(a.ls ?? 0)} to ${num(b.ls ?? 0)}`, "The letter spacing")
    }
    // a pill's radius follows its height: only a corner that is not "all the way round" counts
    const round = (row: CensusRow) => !!row.rad && Number(row.rad.split(" ")[0]) >= Math.min(row.r[2], row.r[3]) / 2 - 1
    if (a.rad !== b.rad && !(round(a) && round(b))) style(n, "shape", "corners", px4(a.rad), px4(b.rad), (x) => `The corners of ${x} went from ${px4(a.rad)} to ${px4(b.rad)}`, "The corners")
    if ((a.bw ?? 0) !== (b.bw ?? 0) && a.bc && b.bc) style(n, "shape", "border", num(a.bw ?? 0), num(b.bw ?? 0), (x) => `The border of ${x} went from ${num(a.bw ?? 0)} to ${num(b.bw ?? 0)} px`, "The border")
    if (a.sh !== b.sh) style(n, "shape", "shadow", a.sh ?? "none", b.sh ?? "none", (x) => (a.sh && b.sh ? `The shadow of ${x} changed` : b.sh ? `${cap(x)} now has a shadow` : `${cap(x)} no longer has a shadow`), "The shadow")
    if ((a.op ?? 1) !== (b.op ?? 1)) style(n, "shape", "opacity", num((a.op ?? 1) * 100), num((b.op ?? 1) * 100), (x) => `${cap(x)} went from ${num((a.op ?? 1) * 100)}% to ${num((b.op ?? 1) * 100)}% visible`, "The visibility")
    if (a.pad !== b.pad) style(n, "spacing", "inside", px4(a.pad), px4(b.pad), (x) => `The space inside ${x} went from ${px4(a.pad)} to ${px4(b.pad)}`, "The space inside")
    if (a.gap !== b.gap && n.kids.length > 1 && m.kids.length > 1) style(n, "spacing", "between", px4(a.gap ?? "0"), px4(b.gap ?? "0"), (x) => `The space between the items in ${x} went from ${px4(a.gap ?? "0")} to ${px4(b.gap ?? "0")}`, "The space between items")
    const pa = before.pictures?.get(a.id)
    const pb = after.pictures?.get(b.id)
    const media = MEDIA.has(a.tag)
    if (media && pa && pb && pa !== pb) {
      const share = looks ? looks(a, b) : null
      // the same picture served in another size or format looks the same
      if (share === null || share > 0.02) {
        n.own = true
        raw.push({ kind: "picture", key: `picture|${a.id}`, a: n, b: m, one: `${cap(nameOf(m))} is a different one` })
      }
    } else if (looks && !n.own && !n.text && !n.kids.some((k) => k.row.tag !== "path" && !MEDIA.has(a.tag)) && (media || !n.kids.length)) {
      const share = looks(a, b)
      if (share !== null && share > 0.03) {
        n.own = true
        raw.push({ kind: "picture", key: `looks|${a.id}`, a: n, b: m, one: `${cap(nameOf(m))} looks different` })
      }
    }
  }

  // new and gone: the outermost piece only, neighbours of one kind together
  const outer = (all: N[], kind: "added" | "removed") => {
    const tops = all.filter((n) => !n.match && (!n.up || n.up.match) && n.row.tag !== "br")
    const groups = new Map<string, N[]>()
    for (const n of tops) {
      // a wrapper that only moved its content around is not news
      if (n.size > 1 && countUnmatched(n) <= 1 && !n.text) continue
      const key = `${n.up?.row.id ?? ""}|${n.row.tag}|${[...n.cls].join(" ")}`
      groups.set(key, [...(groups.get(key) ?? []), n])
    }
    for (const g of groups.values()) {
      const word = kind === "added" ? "New" : "Gone"
      const names = g.slice(0, 3).map(nameOf)
      const one = g.length === 1 ? `${word}: ${names[0]}` : `${word}: ${g.length} pieces, ${names.join(", ")}${g.length > 3 ? " and others" : ""}`
      const key = `${kind}|${g[0].row.id}`
      for (const n of g) raw.push(kind === "added" ? { kind, key, b: n, one, many: () => one } : { kind, key, a: n, one, many: () => one })
    }
  }
  outer(B.all, "added")
  outer(A.all, "removed")

  // size: bottom-up, only where nothing inside (or the parent) explains it
  const inside = new Map<N, boolean>()
  for (let i = A.all.length - 1; i >= 0; i--) {
    const n = A.all[i]
    const m = n.match
    let below = n.kids.some((k) => !k.match || k.match.up !== m || inside.get(k) || k.own)
    if (m && m.kids.some((k) => !k.match)) below = true
    if (m && !n.own && !below && n.row.tag !== "html" && n.row.tag !== "body") {
      const [, , dw, dh] = d(n)
      const up = n.up?.match ? n.up : null
      const ud = up ? d(up) : ([0, 0, 0, 0] as Box)
      const ratio = up ? near(m.row.r[2] / Math.max(1, n.row.r[2]), up.match!.row.r[2] / Math.max(1, up.row.r[2])) : 1
      const wide = !flat(dw) && !(up && !flat(ud[2]) && (flat(dw - ud[2]) || ratio > 0.985)) && !(n.text && Math.abs(dw) < 4)
      const sibling = up?.kids.some((k) => k !== n && k.match && !flat(d(k)[3]) && flat(d(k)[3] - dh)) ?? false
      const tall = !flat(dh) && !sibling && !(n.text && (!flat(dw) || !flat(ud[2])))
      if (wide || tall) {
        n.own = true
        const s = (r: Box) => `${Math.round(r[2])} × ${Math.round(r[3])}`
        const bigger = m.row.r[2] * m.row.r[3] >= n.row.r[2] * n.row.r[3]
        raw.push({
          kind: "size",
          key: `size|${n.row.tag}|${[...n.cls].join(" ")}|${s(n.row.r)}|${s(m.row.r)}`,
          a: n,
          b: m,
          one: `${cap(nameOf(m))} is ${bigger ? "bigger" : "smaller"}: ${s(m.row.r)}, it was ${s(n.row.r)}`,
          many: (c, first) => `${c} pieces are ${bigger ? "bigger" : "smaller"}: ${s(m.row.r)}, they were ${s(n.row.r)}, first ${first}`,
          from: s(n.row.r),
          to: s(m.row.r),
        })
      }
    }
    inside.set(n, below || n.own)
  }

  // place: top-down, only where the parent, the neighbour before it or an insertion does not explain it
  for (const n of A.all) {
    const m = n.match
    if (!m || n.row.tag === "html" || n.row.tag === "body") continue
    const [dx, dy, dw, dh] = d(n)
    if (flat(dx) && flat(dy)) continue
    const up = n.up && n.up.match === m.up ? n.up : null
    const ud = up ? d(up) : ([0, 0, 0, 0] as Box)
    const sibs = up?.kids ?? A.roots
    const at = sibs.indexOf(n)
    let prev: N | null = null
    let gap = false
    for (let i = at - 1; i >= 0; i--) {
      if (sibs[i].match) {
        prev = sibs[i]
        break
      }
      gap = true
    }
    const msibs = m.up?.kids ?? B.roots
    for (let i = msibs.indexOf(m) - 1; i >= 0 && !msibs[i].match; i--) gap = true
    const restyled = !!up?.own
    const churn = sibs.some((s) => !s.match) || msibs.some((s) => !s.match)
    const pd = prev ? d(prev) : null
    const lo = Math.min(ud[0], ud[0] + ud[2]) - TOL
    const hi = Math.max(ud[0], ud[0] + ud[2]) + TOL
    // text aligned to the middle or the right moves by itself when its words change
    const byWidth = !flat(dw) && (flat(dx - ud[0] + dw / 2) || flat(dx - ud[0] + dw))
    const xOk = flat(dx - ud[0]) || (!flat(ud[2]) && dx >= lo && dx <= hi) || byWidth || (pd && (flat(dx - pd[0]) || flat(dx - pd[0] - pd[2]))) || churn || restyled || flat(dx - ud[0] - (ud[2] - dw) / 2)
    const rowGrew = up ? up.kids.some((k) => k !== n && k.match && !flat(d(k)[3])) : false
    const yOk = flat(dy - ud[1]) || (pd && (flat(dy - pd[1]) || flat(dy - pd[1] - pd[3]))) || gap || restyled || (rowGrew && (flat(dy - ud[1] - (ud[3] - dh) / 2) || flat(dy - ud[1] - ud[3] + dh))) || (n.own && flat(dy - ud[1] + dh / 2))
    if (xOk && yOk) continue
    const rx = xOk ? 0 : Math.round(dx - ud[0])
    const ry = yOk ? 0 : Math.round(dy - ud[1])
    if (!rx && !ry) continue
    // what moved with a neighbour that already counts is the same move
    const way = [ry ? `${Math.abs(ry)} px ${ry > 0 ? "down" : "up"}` : "", rx ? `${Math.abs(rx)} px ${rx > 0 ? "right" : "left"}` : ""].filter(Boolean).join(" and ")
    raw.push({ kind: "moved", key: `moved|${n.up?.row.id}|${rx}|${ry}`, a: n, b: m, one: `${cap(nameOf(m))} moved ${way}`, many: (c, first) => `${c} pieces moved ${way}, first ${first}` })
  }

  return collect(before, after, raw)
}

function countUnmatched(n: N): number {
  return (n.match ? 0 : 1) + n.kids.reduce((s, k) => s + countUnmatched(k), 0)
}

function collect(before: DiffSide, after: DiffSide, raw: Raw[]): FrameDiff {
  const groups = new Map<string, Raw[]>()
  for (const r of raw) groups.set(r.key, [...(groups.get(r.key) ?? []), r])
  const order = (g: Raw[]) => {
    const n = g[0].b ?? g[0].a!
    return n.row.r[1] * 10_000 + n.row.r[0]
  }
  const lines = [...groups.values()].sort((x, y) => order(x) - order(y))
  const boxes = (g: Raw[], side: "a" | "b"): Box[] => {
    const out: Box[] = []
    const seen = new Set<string>()
    for (const r of g) {
      const n = r[side]
      if (!n) continue
      const k = n.row.r.join(",")
      if (seen.has(k)) continue
      seen.add(k)
      out.push(n.row.r)
    }
    return out
  }
  const changes: FrameChange[] = lines.slice(0, MAX_LINES).map((g, i) => {
    const f = g[0]
    const distinct = new Set(g.map((r) => (r.b ?? r.a)!.row.id)).size
    let say = distinct === 1 || !f.many ? f.one : f.many(distinct, nameOf((f.b ?? f.a)!))
    if (f.kind === "colour" && distinct > 1) {
      const what = [...new Set(g.map((r) => r.what))].filter(Boolean)
      say += ` (${what.slice(0, 3).join(", ")})`
    }
    const c: FrameChange = { n: i + 1, kind: f.kind, say, count: distinct, before: boxes(g, "a").slice(0, 120), after: boxes(g, "b").slice(0, 120) }
    if (f.a) c.elBefore = f.a.row.id
    if (f.b) c.elAfter = f.b.row.id
    if (f.from !== undefined) c.from = f.from
    if (f.to !== undefined) c.to = f.to
    return c
  })
  return {
    from: before.id,
    to: after.id,
    changes,
    more: Math.max(0, lines.length - MAX_LINES),
    size: { before: [before.width, before.height], after: [after.width, after.height] },
    words: summary(changes, Math.max(0, lines.length - MAX_LINES), before, after),
  }
}

const KIND_WORDS: [ChangeKind, string, string][] = [
  ["text", "text", "texts"],
  ["colour", "colour", "colours"],
  ["picture", "picture", "pictures"],
  ["type", "type change", "type changes"],
  ["size", "size", "sizes"],
  ["moved", "move", "moves"],
  ["spacing", "spacing", "spacings"],
  ["shape", "shape", "shapes"],
  ["added", "new piece", "new pieces"],
  ["removed", "piece gone", "pieces gone"],
]

/** "3 texts, 1 colour, 2 new pieces · the page is 120 px longer" */
export function summary(changes: readonly FrameChange[], more: number, before: { height: number }, after: { height: number }): string {
  const parts = KIND_WORDS.map(([k, one, many]) => {
    const n = changes.filter((c) => c.kind === k).length
    return n ? `${n} ${n === 1 ? one : many}` : ""
  }).filter(Boolean)
  if (more) parts.push(`${more} more`)
  const dh = Math.round(after.height - before.height)
  const len = Math.abs(dh) > 1 ? `the page is ${Math.abs(dh)} px ${dh > 0 ? "longer" : "shorter"}` : ""
  return [parts.join(", "), len].filter(Boolean).join(" · ")
}
