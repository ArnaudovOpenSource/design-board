/** What the Design panel shows about one element: read from the live frame, or from the census. */
import type { CensusRow, ComponentsIndex, Rect } from "../../../shared/types"
import { contrastRatio, overRgba, parseColor, rgbaToHex, type RGBA } from "../../../shared/color"

export interface BoxSides {
  t: number
  r: number
  b: number
  l: number
}

export interface ElementStyle {
  source: "live" | "census"
  tag: string
  id: string
  classes: string[]
  ownText: string
  rect: Rect
  typography: {
    family: string
    familyFull: string
    size: number
    weight: number
    lineHeight: string
    letterSpacing: string
    color: string | null
    transform?: string
    align?: string
    decoration?: string
    style?: string
  }
  fill: { color: string | null; image: string | null; opacity: number }
  border: { width: BoxSides; style: string; color: string | null; colors: string[]; uniform: boolean } | null
  radius: { tl: number; tr: number; br: number; bl: number; uniform: boolean; raw: string } | null
  shadows: string[]
  layout: {
    display: string
    position: string
    flexDirection?: string
    flexWrap?: string
    alignItems?: string
    justifyContent?: string
    gap?: { row: number; col: number }
    gridTemplate?: string
    padding: BoxSides
    margin: BoxSides
    borderW: BoxSides
    boxSizing: string
    overflow?: string
  }
  contrast: Contrast | null
}

export interface Contrast {
  fg: string
  bg: string
  ratio: number
  large: boolean
  /** a background image/gradient sits behind the text — the ratio uses its fallback color */
  approximate: boolean
}

const WHITE: RGBA = { r: 1, g: 1, b: 1, a: 1 }
const f = (v: string) => {
  const n = parseFloat(v)
  return Number.isFinite(n) ? n : 0
}
const sides = (t: string, r: string, b: string, l: string): BoxSides => ({ t: f(t), r: f(r), b: f(b), l: f(l) })
const firstFamily = (ff: string) => (ff.split(",")[0] ?? "").trim().replace(/^["']|["']$/g, "")

/** Own (non-whitespace) text of an element, not its descendants'. */
export function ownText(el: Element): string {
  let t = ""
  for (const n of Array.from(el.childNodes)) if (n.nodeType === 3) t += n.textContent ?? ""
  return t.replace(/\s+/g, " ").trim()
}

export function isLarge(sizePx: number, weight: number): boolean {
  return sizePx >= 24 || (sizePx >= 18.66 && weight >= 700)
}

/** The opaque color behind an element: its own and its ancestors' backgrounds composited bottom-up. */
export function effectiveBackground(el: Element): { color: string; approximate: boolean } {
  const win = el.ownerDocument.defaultView!
  const layers: RGBA[] = []
  let approximate = false
  let n: Element | null = el
  while (n) {
    const cs = win.getComputedStyle(n)
    if (cs.backgroundImage && cs.backgroundImage !== "none") approximate = true
    const c = parseColor(cs.backgroundColor)
    if (c && c.a > 0) {
      layers.push(c)
      if (c.a >= 0.999) break
    }
    n = n.parentElement
  }
  let acc = WHITE
  for (let i = layers.length - 1; i >= 0; i--) acc = overRgba(layers[i], acc)
  return { color: rgbaToHex({ ...acc, a: 1 }) ?? "#ffffff", approximate }
}

function opacityChain(el: Element): number {
  const win = el.ownerDocument.defaultView!
  let o = 1
  for (let n: Element | null = el; n; n = n.parentElement) o *= f(win.getComputedStyle(n).opacity || "1") || 0
  return o
}

export function readLive(el: Element): ElementStyle {
  const win = el.ownerDocument.defaultView!
  const cs = win.getComputedStyle(el)
  const r = el.getBoundingClientRect()
  const text = ownText(el)
  const color = parseColor(cs.color)
  const colorHex = color ? rgbaToHex(color) : null
  const bgHex = (() => {
    const c = parseColor(cs.backgroundColor)
    return c ? rgbaToHex(c) : null
  })()
  const bw = sides(cs.borderTopWidth, cs.borderRightWidth, cs.borderBottomWidth, cs.borderLeftWidth)
  const styles = [cs.borderTopStyle, cs.borderRightStyle, cs.borderBottomStyle, cs.borderLeftStyle]
  const colors = [cs.borderTopColor, cs.borderRightColor, cs.borderBottomColor, cs.borderLeftColor].map((c) => {
    const p = parseColor(c)
    return p ? (rgbaToHex(p) ?? "transparent") : c
  })
  // a side is a visible stroke when it has width, a style and a non-transparent color
  const visible = [bw.t, bw.r, bw.b, bw.l].map((w, i) => w > 0 && styles[i] !== "none" && styles[i] !== "hidden" && colors[i] !== "transparent")
  const border = visible.some(Boolean)
    ? {
        width: { t: visible[0] ? bw.t : 0, r: visible[1] ? bw.r : 0, b: visible[2] ? bw.b : 0, l: visible[3] ? bw.l : 0 },
        style: styles.find((s, i) => visible[i]) ?? "solid",
        color: colors.find((_, i) => visible[i]) ?? null,
        colors,
        uniform: visible.every(Boolean) && new Set([bw.t, bw.r, bw.b, bw.l]).size === 1 && new Set(colors).size === 1,
      }
    : null
  const rad = [cs.borderTopLeftRadius, cs.borderTopRightRadius, cs.borderBottomRightRadius, cs.borderBottomLeftRadius].map((v) => {
    // "8px" or "50%" (relative to the box) or "8px 4px" (elliptic: take the first)
    const first = v.split(" ")[0]
    if (first.endsWith("%")) return (f(first) / 100) * Math.min(r.width, r.height)
    return f(first)
  })
  const radius = rad.some((v) => v > 0)
    ? { tl: rad[0], tr: rad[1], br: rad[2], bl: rad[3], uniform: new Set(rad).size === 1, raw: cs.borderRadius }
    : null
  const shadows = cs.boxShadow && cs.boxShadow !== "none" ? splitShadows(cs.boxShadow) : []
  const isFlex = /flex/.test(cs.display)
  const isGrid = /grid/.test(cs.display)
  const gapRow = f(cs.rowGap)
  const gapCol = f(cs.columnGap)
  let contrast: Contrast | null = null
  if (text && color) {
    const bg = effectiveBackground(el)
    const o = opacityChain(el)
    const fg = rgbaToHex({ ...color, a: color.a * o }) ?? colorHex ?? "#000000"
    const size = f(cs.fontSize)
    const weight = f(cs.fontWeight) || 400
    contrast = { fg, bg: bg.color, ratio: contrastRatio(fg, bg.color), large: isLarge(size, weight), approximate: bg.approximate }
  }
  return {
    source: "live",
    tag: el.tagName.toLowerCase(),
    id: el.getAttribute("data-loupe-id") ?? "",
    classes: Array.from(el.classList),
    ownText: text,
    rect: { x: r.left + win.scrollX, y: r.top + win.scrollY, w: r.width, h: r.height },
    typography: {
      family: firstFamily(cs.fontFamily),
      familyFull: cs.fontFamily,
      size: f(cs.fontSize),
      weight: f(cs.fontWeight) || 400,
      lineHeight: cs.lineHeight,
      letterSpacing: cs.letterSpacing,
      color: colorHex,
      transform: cs.textTransform !== "none" ? cs.textTransform : undefined,
      align: cs.textAlign !== "start" ? cs.textAlign : undefined,
      decoration: cs.textDecorationLine && cs.textDecorationLine !== "none" ? cs.textDecorationLine : undefined,
      style: cs.fontStyle !== "normal" ? cs.fontStyle : undefined,
    },
    fill: {
      color: bgHex,
      image: cs.backgroundImage && cs.backgroundImage !== "none" ? cs.backgroundImage : null,
      opacity: f(cs.opacity || "1"),
    },
    border,
    radius,
    shadows,
    layout: {
      display: cs.display,
      position: cs.position,
      flexDirection: isFlex ? cs.flexDirection : undefined,
      flexWrap: isFlex && cs.flexWrap !== "nowrap" ? cs.flexWrap : undefined,
      alignItems: isFlex || isGrid ? cs.alignItems : undefined,
      justifyContent: isFlex || isGrid ? cs.justifyContent : undefined,
      gap: (isFlex || isGrid) && (gapRow || gapCol) ? { row: gapRow, col: gapCol } : undefined,
      gridTemplate: isGrid && cs.gridTemplateColumns !== "none" ? cs.gridTemplateColumns : undefined,
      padding: sides(cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft),
      margin: sides(cs.marginTop, cs.marginRight, cs.marginBottom, cs.marginLeft),
      borderW: bw,
      boxSizing: cs.boxSizing,
      overflow: cs.overflow !== "visible" ? cs.overflow : undefined,
    },
    contrast,
  }
}

/** Split a computed box-shadow list on top-level commas. */
export function splitShadows(v: string): string[] {
  const out: string[] = []
  let depth = 0
  let cur = ""
  for (const c of v) {
    if (c === "(") depth++
    else if (c === ")") depth--
    if (c === "," && depth === 0) {
      out.push(cur.trim())
      cur = ""
    } else cur += c
  }
  if (cur.trim()) out.push(cur.trim())
  return out
}

/** One computed box-shadow layer ("rgba(…) 0px 1px 2px 0px [inset]") → parts for display. */
export function parseShadow(s: string): { color: string | null; x: number; y: number; blur: number; spread: number; inset: boolean } {
  const colorMatch = /(rgba?\([^)]*\)|#[0-9a-f]{3,8}\b|(?:oklch|oklab|lab|lch|hsla?|color)\([^)]*\))/i.exec(s)
  const color = colorMatch ? rgbaToHexOrNull(colorMatch[1]) : null
  const rest = colorMatch ? s.replace(colorMatch[1], " ") : s
  const nums = (rest.match(/-?\d*\.?\d+px|-?\d*\.?\d+(?=\s|$)/g) ?? []).map((v) => parseFloat(v))
  return { color, x: nums[0] ?? 0, y: nums[1] ?? 0, blur: nums[2] ?? 0, spread: nums[3] ?? 0, inset: /\binset\b/.test(s) }
}

function rgbaToHexOrNull(c: string): string | null {
  const p = parseColor(c)
  return p ? rgbaToHex(p) : null
}

const parseSides = (s: string | undefined): BoxSides => {
  const p = (s ?? "0 0 0 0").split(" ").map(Number)
  return { t: p[0] || 0, r: p[1] || 0, b: p[2] || 0, l: p[3] || 0 }
}

/** Fallback when the frame is not live: what the capture census recorded. */
export function readCensus(row: CensusRow, rows: Map<string, CensusRow>): ElementStyle {
  const rad = row.rad ? row.rad.split(" ").map(Number) : null
  let contrast: Contrast | null = null
  if (row.t && row.c) {
    // nearest opaque background up the census parent chain
    const layers: RGBA[] = []
    for (let n: CensusRow | undefined = row; n; n = n.p ? rows.get(n.p) : undefined) {
      const c = n.bg ? parseColor(n.bg) : null
      if (c && c.a > 0) {
        layers.push(c)
        if (c.a >= 0.999) break
      }
    }
    let acc = WHITE
    for (let i = layers.length - 1; i >= 0; i--) acc = overRgba(layers[i], acc)
    const bg = rgbaToHex({ ...acc, a: 1 }) ?? "#ffffff"
    contrast = { fg: row.c, bg, ratio: contrastRatio(row.c, bg), large: isLarge(row.fs ?? 16, row.fw ?? 400), approximate: false }
  }
  const pad = parseSides(row.pad)
  const [gr, gc] = (row.gap ?? "").split(" ").map(Number)
  return {
    source: "census",
    tag: row.tag,
    id: row.id,
    classes: (row.cls ?? "").split(/\s+/).filter(Boolean),
    ownText: row.tx ?? "",
    rect: { x: row.r[0], y: row.r[1], w: row.r[2], h: row.r[3] },
    typography: {
      family: row.ff ?? "",
      familyFull: row.ff ?? "",
      size: row.fs ?? 0,
      weight: row.fw ?? 400,
      lineHeight: row.lh == null ? "normal" : `${row.lh}px`,
      letterSpacing: `${row.ls ?? 0}px`,
      color: row.c ?? null,
    },
    fill: { color: row.bg ?? null, image: null, opacity: row.op ?? 1 },
    border: row.bc && row.bw ? { width: { t: row.bw, r: row.bw, b: row.bw, l: row.bw }, style: "solid", color: row.bc, colors: [row.bc], uniform: true } : null,
    radius: rad ? { tl: rad[0], tr: rad[1], br: rad[2], bl: rad[3], uniform: new Set(rad).size === 1, raw: row.rad ?? "" } : null,
    shadows: row.sh ? splitShadows(row.sh) : [],
    layout: {
      display: "",
      position: "",
      gap: gr || gc ? { row: gr || 0, col: gc || 0 } : undefined,
      padding: pad,
      margin: { t: 0, r: 0, b: 0, l: 0 },
      borderW: { t: row.bw ?? 0, r: row.bw ?? 0, b: row.bw ?? 0, l: row.bw ?? 0 },
      boxSizing: "",
    },
    contrast,
  }
}

export interface ChainItem {
  name: string
  /** the instance root element in the DOM (null: not a DOM ancestor, e.g. rendered through a portal) */
  root: Element | null
  files: string[]
  kind?: string
}

/** Component chain of an element: the closest instance root's data-loupe-chain, matched to DOM roots. */
export function componentChain(el: Element, components: ComponentsIndex | null): ChainItem[] {
  const closest = el.closest("[data-loupe-inst]")
  if (!closest) return []
  const names = (closest.getAttribute("data-loupe-chain") ?? closest.getAttribute("data-loupe-cmp") ?? "").split(">").map((s) => s.trim()).filter(Boolean)
  const roots: Element[] = []
  for (let n: Element | null = closest; n; n = n.parentElement?.closest("[data-loupe-inst]") ?? null) roots.push(n)
  const out: ChainItem[] = []
  let ri = 0
  for (let i = names.length - 1; i >= 0; i--) {
    let found: Element | null = null
    for (let k = ri; k < roots.length; k++) {
      if (roots[k].getAttribute("data-loupe-cmp") === names[i]) {
        found = roots[k]
        ri = k + 1
        break
      }
    }
    // two components may share a name: the root's data-loupe-file says which one this is
    const file = found?.getAttribute("data-loupe-file") ?? undefined
    const named = (components?.components ?? []).filter((c) => (c.component ?? c.name) === names[i])
    const entry = (file ? named.find((c) => c.files.includes(file)) : undefined) ?? named[0]
    out.unshift({ name: names[i], root: found, files: file ? [file] : (entry?.files ?? []), kind: entry?.kind })
  }
  return out
}

/** "WCAG AA/AAA" verdicts for a ratio and the large-text rule. */
export function wcag(ratio: number, large: boolean) {
  const aa = large ? 3 : 4.5
  const aaa = large ? 4.5 : 7
  return { aa: ratio >= aa, aaa: ratio >= aaa, aaNeeds: aa, aaaNeeds: aaa }
}
