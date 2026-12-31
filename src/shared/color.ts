/**
 * Isomorphic color math (used by the capture audit AND the board app — no Node APIs).
 *
 * Everything accepts any CSS color Chrome's getComputedStyle can return — legacy and modern
 * rgb()/rgba(), hsl(), hwb(), color(srgb|srgb-linear|display-p3|rec2020|a98-rgb|prophoto-rgb|xyz…),
 * lab(), lch(), oklab(), oklch() (incl. `none` components), hex and named colors — and works on
 * the sRGB rendition of the color: out-of-gamut colors are clipped per channel, which is what
 * Chrome paints on an sRGB surface. Normalized colors are lowercase "#rrggbb" / "#rrggbbaa".
 *
 * Built on culori/fn with only the CSS color spaces registered, so the board bundle stays small.
 */
import {
  converter,
  modeA98,
  modeHsl,
  modeHwb,
  modeLab,
  modeLch,
  modeLrgb,
  modeOklab,
  modeOklch,
  modeP3,
  modeProphoto,
  modeRec2020,
  modeRgb,
  modeXyz50,
  modeXyz65,
  parse,
  useMode,
} from "culori/fn"

for (const m of [modeRgb, modeHsl, modeHwb, modeLab, modeLch, modeOklab, modeOklch, modeLrgb, modeP3, modeRec2020, modeA98, modeProphoto, modeXyz50, modeXyz65]) {
  useMode(m as Parameters<typeof useMode>[0])
}

const toRgbC = converter("rgb")
const toOklabC = converter("oklab")
const toOklchC = converter("oklch")

/** sRGB channels 0..1 (gamma-encoded, clipped to the gamut) + alpha 0..1. */
export interface RGBA {
  r: number
  g: number
  b: number
  a: number
}

/** OKLab coordinates + alpha: [L 0..1, a, b, alpha]. */
export type Oklab4 = [number, number, number, number]

const clamp01 = (v: number) => (v > 1 ? 1 : v < 0 ? 0 : v)
const finite = (v: number | undefined, d = 0) => (typeof v === "number" && Number.isFinite(v) ? v : d)

// ── parsing (memoized: the audit normalizes the same few hundred values millions of times) ──

const CACHE_MAX = 20000
const rgbaCache = new Map<string, RGBA | null>()

function remember<T>(cache: Map<string, T>, key: string, value: T): T {
  if (cache.size >= CACHE_MAX) cache.clear()
  cache.set(key, value)
  return value
}

const HEX_RE = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/

function parseHexFast(s: string): RGBA | null {
  const m = HEX_RE.exec(s)
  if (!m) return null
  let h = m[1]
  if (h.length <= 4) h = h.replace(/./g, (c) => c + c)
  const n = (i: number) => parseInt(h.slice(i, i + 2), 16) / 255
  return { r: n(0), g: n(2), b: n(4), a: h.length === 8 ? n(6) : 1 }
}

// ── color-mix() (CSS Color 5) ────────────────────────────────────────────────

type AnyColor = NonNullable<ReturnType<typeof parse>>

const MIX_SPACES: Record<string, { mode: string; channels: string[]; hue?: string }> = {
  srgb: { mode: "rgb", channels: ["r", "g", "b"] },
  "srgb-linear": { mode: "lrgb", channels: ["r", "g", "b"] },
  "display-p3": { mode: "p3", channels: ["r", "g", "b"] },
  "a98-rgb": { mode: "a98", channels: ["r", "g", "b"] },
  "prophoto-rgb": { mode: "prophoto", channels: ["r", "g", "b"] },
  rec2020: { mode: "rec2020", channels: ["r", "g", "b"] },
  lab: { mode: "lab", channels: ["l", "a", "b"] },
  oklab: { mode: "oklab", channels: ["l", "a", "b"] },
  xyz: { mode: "xyz65", channels: ["x", "y", "z"] },
  "xyz-d65": { mode: "xyz65", channels: ["x", "y", "z"] },
  "xyz-d50": { mode: "xyz50", channels: ["x", "y", "z"] },
  hsl: { mode: "hsl", channels: ["s", "l"], hue: "h" },
  hwb: { mode: "hwb", channels: ["w", "b"], hue: "h" },
  lch: { mode: "lch", channels: ["l", "c"], hue: "h" },
  oklch: { mode: "oklch", channels: ["l", "c"], hue: "h" },
}

function splitTopLevel(s: string): string[] {
  const out: string[] = []
  let depth = 0
  let cur = ""
  for (const ch of s) {
    if (ch === "(") depth++
    else if (ch === ")") depth--
    if (ch === "," && depth === 0) {
      out.push(cur.trim())
      cur = ""
    } else cur += ch
  }
  out.push(cur.trim())
  return out
}

/** A color as written (wide gamut kept), incl. nested color-mix(); null when unparsable. */
function parseAny(s: string, depth = 0): AnyColor | null {
  if (s.startsWith("color-mix(") && s.endsWith(")")) return depth > 6 ? null : parseColorMix(s.slice(10, -1), depth)
  if (s.includes("var(") || s.includes("currentcolor")) return null
  try {
    return parse(s) ?? null
  } catch {
    return null
  }
}

function parseColorMix(inner: string, depth: number): AnyColor | null {
  const parts = splitTopLevel(inner)
  if (parts.length !== 3) return null
  const m = /^in\s+([a-z0-9-]+)(?:\s+(shorter|longer|increasing|decreasing)\s+hue)?$/.exec(parts[0])
  const space = m ? MIX_SPACES[m[1]] : undefined
  if (!m || !space) return null
  const stop = (p: string): { c: AnyColor; pct: number | null } | null => {
    let pct: number | null = null
    let txt = p
    const tail = /\s+(-?\d*\.?\d+)%$/.exec(txt)
    const head = /^(-?\d*\.?\d+)%\s+/.exec(txt)
    if (tail) {
      pct = parseFloat(tail[1])
      txt = txt.slice(0, tail.index)
    } else if (head) {
      pct = parseFloat(head[1])
      txt = txt.slice(head[0].length)
    }
    const c = parseAny(txt.trim(), depth + 1)
    return c ? { c, pct } : null
  }
  const s1 = stop(parts[1])
  const s2 = stop(parts[2])
  if (!s1 || !s2) return null
  let p1 = s1.pct
  let p2 = s2.pct
  if (p1 == null && p2 == null) p1 = p2 = 50
  else if (p1 == null) p1 = 100 - p2!
  else if (p2 == null) p2 = 100 - p1
  if (p1! < 0 || p2! < 0) return null
  const sum = p1! + p2!
  if (sum <= 0) return null
  const alphaMult = sum < 100 ? sum / 100 : 1
  const t = p2! / sum
  const conv = converter(space.mode as Parameters<typeof converter>[0]) as unknown as (c: AnyColor) => Record<string, number | undefined>
  const a = conv(s1.c)
  const b = conv(s2.c)
  const aA = finite(a.alpha, 1)
  const bA = finite(b.alpha, 1)
  const alpha = aA * (1 - t) + bA * t
  const out: Record<string, number | string> = { mode: space.mode }
  for (const ch of space.channels) {
    // a missing component takes the other color's value
    const x = a[ch] ?? b[ch] ?? 0
    const y = b[ch] ?? a[ch] ?? 0
    const v = x * aA * (1 - t) + y * bA * t
    out[ch] = alpha > 0 ? v / alpha : 0
  }
  if (space.hue) {
    let h1 = a[space.hue]
    let h2 = b[space.hue]
    if (h1 === undefined || Number.isNaN(h1)) h1 = h2
    if (h2 === undefined || Number.isNaN(h2)) h2 = h1
    if (h1 === undefined || h2 === undefined) out[space.hue] = 0
    else {
      h1 = ((h1 % 360) + 360) % 360
      h2 = ((h2 % 360) + 360) % 360
      const method = m[2] ?? "shorter"
      let d = h2 - h1
      if (method === "shorter") d = d > 180 ? d - 360 : d < -180 ? d + 360 : d
      else if (method === "longer") d = d > 0 && d < 180 ? d - 360 : d > -180 && d <= 0 ? d + 360 : d
      else if (method === "increasing") d = d < 0 ? d + 360 : d
      else if (method === "decreasing") d = d > 0 ? d - 360 : d
      out[space.hue] = (((h1 + d * t) % 360) + 360) % 360
    }
  }
  out.alpha = alpha * alphaMult
  return out as unknown as AnyColor
}

/**
 * Parse any CSS color into clipped sRGB + alpha, or null (unparsable, `currentcolor`, `var()`, …).
 * color-mix() is evaluated (premultiplied, CSS Color 5). Fully transparent colors parse (a = 0);
 * only normalizeColor maps them to null.
 */
export function parseColor(css: string): RGBA | null {
  if (typeof css !== "string") return null
  const key = css.trim().toLowerCase()
  if (!key) return null
  const hit = rgbaCache.get(key)
  if (hit !== undefined) return hit
  let out: RGBA | null = key[0] === "#" ? parseHexFast(key) : null
  if (!out && key[0] !== "#") {
    const p = parseAny(key)
    const c = p ? toRgbC(p) : undefined
    if (c) out = { r: clamp01(finite(c.r)), g: clamp01(finite(c.g)), b: clamp01(finite(c.b)), a: clamp01(finite(c.alpha, 1)) }
  }
  return remember(rgbaCache, key, out)
}

const hex2 = (v: number) => {
  const n = Math.round(clamp01(v) * 255)
  return (n < 16 ? "0" : "") + n.toString(16)
}

/** RGBA → "#rrggbb" (opaque) / "#rrggbbaa" (translucent), or null when fully transparent. */
export function rgbaToHex(c: RGBA): string | null {
  const a8 = Math.round(clamp01(c.a) * 255)
  if (a8 === 0) return null
  return "#" + hex2(c.r) + hex2(c.g) + hex2(c.b) + (a8 < 255 ? hex2(c.a) : "")
}

/** Parse any CSS color (hex, rgb(), hsl(), oklch(), oklab(), lab(), lch(), color(srgb|display-p3 …), named) → normalized "#rrggbb" / "#rrggbbaa", or null (unparsable or fully transparent). */
export function normalizeColor(css: string): string | null {
  const c = parseColor(css)
  return c ? rgbaToHex(c) : null
}

/** Alpha 0..1 of a color (0 for unparsable). */
export function alphaOf(css: string): number {
  return parseColor(css)?.a ?? 0
}

export function isOpaque(css: string): boolean {
  const c = parseColor(css)
  return !!c && Math.round(c.a * 255) >= 255
}

/** Same color with its alpha multiplied by `factor` (opacity folding). Null when the result is fully transparent. */
export function scaleAlpha(css: string, factor: number): string | null {
  const c = parseColor(css)
  return c ? rgbaToHex({ ...c, a: c.a * clamp01(factor) }) : null
}

// ── compositing ──────────────────────────────────────────────────────────────

/** Porter-Duff "source over" in gamma-encoded sRGB (what browsers do). Both sides may be translucent. */
export function overRgba(fg: RGBA, bg: RGBA): RGBA {
  const a = fg.a + bg.a * (1 - fg.a)
  if (a <= 0) return { r: 0, g: 0, b: 0, a: 0 }
  const mix = (f: number, b: number) => (f * fg.a + b * bg.a * (1 - fg.a)) / a
  return { r: mix(fg.r, bg.r), g: mix(fg.g, bg.g), b: mix(fg.b, bg.b), a }
}

const WHITE: RGBA = { r: 1, g: 1, b: 1, a: 1 }

/** Composite a (possibly translucent) color over an opaque background → opaque "#rrggbb". A translucent bg is first put on white. */
export function composite(fg: string, bg: string): string {
  let b = parseColor(bg) ?? WHITE
  if (b.a < 1) b = overRgba(b, WHITE)
  const f = parseColor(fg)
  const out = f ? overRgba(f, b) : b
  return rgbaToHex({ ...out, a: 1 }) as string
}

/** General "over" of two possibly translucent colors → "#rrggbb" / "#rrggbbaa", null when both are transparent. */
export function blendOver(fg: string, bg: string): string | null {
  const f = parseColor(fg) ?? { r: 0, g: 0, b: 0, a: 0 }
  const b = parseColor(bg) ?? { r: 0, g: 0, b: 0, a: 0 }
  return rgbaToHex(overRgba(f, b))
}

// ── luminance / contrast ─────────────────────────────────────────────────────

const lin = (c: number) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4))

/** WCAG 2.x relative luminance of an opaque sRGB color. */
export function luminanceRgba(c: RGBA): number {
  return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b)
}

/** WCAG 2.x relative luminance (translucent colors are put on white). 0 for unparsable. */
export function luminance(css: string): number {
  const c = parseColor(css)
  if (!c) return 0
  return luminanceRgba(c.a < 1 ? overRgba(c, WHITE) : c)
}

/** WCAG 2.x ratio of two opaque colors. */
export function contrastRgba(fg: RGBA, bg: RGBA): number {
  const l1 = luminanceRgba(fg)
  const l2 = luminanceRgba(bg)
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}

/**
 * WCAG 2.x contrast ratio between two colors (1..21). A translucent fg is composited over bg; bg is
 * assumed opaque (a translucent bg is put on white first). Unparsable input → 1.
 */
export function contrastRatio(fg: string, bg: string): number {
  const f = parseColor(fg)
  let b = parseColor(bg)
  if (!f || !b) return 1
  if (b.a < 1) b = overRgba(b, WHITE)
  return contrastRgba(f.a < 1 ? overRgba(f, b) : f, b)
}

// ── OKLab / OKLCh ────────────────────────────────────────────────────────────

const round = (v: number, d: number) => {
  const p = 10 ** d
  return Math.round(v * p) / p
}

/** [L 0..1, C, H degrees] of the color as written (not gamut-clipped). Achromatic colors get H = 0. Rounded to 4/4/2 decimals. */
export function toOklch(css: string): [number, number, number] | null {
  if (typeof css !== "string" || !css.trim()) return null
  const key = css.trim().toLowerCase()
  let p: AnyColor | null = parseAny(key)
  if (!p) {
    const c = parseColor(key)
    if (!c) return null
    p = { mode: "rgb", r: c.r, g: c.g, b: c.b, alpha: c.a }
  }
  const o = toOklchC(p)
  if (!o) return null
  const c = finite(o.c)
  return [round(finite(o.l), 4), round(c, 4), c < 1e-4 ? 0 : round(((finite(o.h) % 360) + 360) % 360, 2)]
}

const trimNum = (v: number, d: number) => {
  const s = round(v, d).toFixed(d)
  return s.includes(".") ? s.replace(/0+$/, "").replace(/\.$/, "") : s
}

/** "oklch(L C H)" / "oklch(L C H / a)" string from components (L 0..1). */
export function formatOklch(l: number, c: number, h: number, alpha = 1): string {
  const body = `${trimNum(finite(l), 4)} ${trimNum(finite(c), 4)} ${trimNum(finite(h), 2)}`
  return alpha < 1 ? `oklch(${body} / ${trimNum(clamp01(alpha), 3)})` : `oklch(${body})`
}

/** OKLab of the color's sRGB rendition (clipped), + alpha. */
export function oklabRgba(c: RGBA): Oklab4 {
  const o = toOklabC({ mode: "rgb", r: c.r, g: c.g, b: c.b })
  return [finite(o?.l), finite(o?.a), finite(o?.b), c.a]
}

export function toOklab(css: string): Oklab4 | null {
  const c = parseColor(css)
  return c ? oklabRgba(c) : null
}

/** ΔE between two OKLab4 values: Euclidean on alpha-premultiplied OKLab plus the alpha difference. */
export function deltaEOklab(x: Oklab4, y: Oklab4): number {
  const dl = x[0] * x[3] - y[0] * y[3]
  const da = x[1] * x[3] - y[1] * y[3]
  const db = x[2] * x[3] - y[2] * y[3]
  const dA = x[3] - y[3]
  return Math.sqrt(dl * dl + da * da + db * db + dA * dA)
}

/**
 * Perceptual distance (Euclidean in OKLab, alpha-weighted). ~0.02 ≈ just noticeable.
 * Opaque colors: plain ΔE OK. Translucent colors: coordinates are premultiplied by alpha and the alpha
 * difference counts as a fourth axis, so "#000" vs "#00000080" is far apart (0.5). Unparsable → Infinity.
 */
export function deltaE(a: string, b: string): number {
  const x = toOklab(a)
  const y = toOklab(b)
  if (!x || !y) return Number.POSITIVE_INFINITY
  return deltaEOklab(x, y)
}

// ── strings with colors inside (box-shadow values, gradients) ────────────────

const COLOR_IN_TEXT_RE = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([^()]*\)/g

/** Replace every color literal / color function in a string with its normalized hex ("transparent" when fully transparent). */
export function normalizeColorsIn(text: string): string {
  return text.replace(COLOR_IN_TEXT_RE, (m) => {
    const c = parseColor(m)
    if (!c) return m
    return rgbaToHex(c) ?? "transparent"
  })
}

/** Readable text color (near-black or white) for a swatch of this color. */
export function readableOn(css: string): "#000000" | "#ffffff" {
  const c = parseColor(css)
  if (!c) return "#000000"
  const o = c.a < 1 ? overRgba(c, WHITE) : c
  return contrastRgba({ r: 0, g: 0, b: 0, a: 1 }, o) >= contrastRgba(WHITE, o) ? "#000000" : "#ffffff"
}
