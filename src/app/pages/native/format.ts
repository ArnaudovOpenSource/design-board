/** Small pure formatting helpers shared by the generated boards and the annotate panels. */

export const fmtInt = (n: number) => Math.round(n).toLocaleString("en-US")

/** "1 frame" / "12 frames" */
export function plural(n: number, one: string, many = one + "s"): string {
  return `${fmtInt(n)} ${n === 1 ? one : many}`
}

/** 11.5 → "11.5", 12 → "12" */
export function fmtNum(n: number, d = 2): string {
  const p = 10 ** d
  const r = Math.round(n * p) / p
  return String(r)
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
const pad2 = (n: number) => (n < 10 ? "0" : "") + n

/** "28 Oct 2026, 21:24" (local time) */
export function fmtDateTime(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}, ${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

/** "28 Oct 2026" */
export function fmtDate(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`
}

/** "just now", "5 min ago", "3 h ago", "yesterday", "4 days ago", "12 Oct", "12 Oct 2025" */
export function relTime(iso: string, now = Date.now()): string {
  const t = new Date(iso).getTime()
  if (Number.isNaN(t)) return ""
  const s = Math.max(0, Math.round((now - t) / 1000))
  if (s < 45) return "just now"
  const m = Math.round(s / 60)
  if (m < 60) return `${m} min ago`
  const h = Math.round(m / 60)
  if (h < 24) return `${h} h ago`
  const d = Math.round(h / 24)
  if (d === 1) return "yesterday"
  if (d < 7) return `${d} days ago`
  const date = new Date(t)
  const same = date.getFullYear() === new Date(now).getFullYear()
  return `${date.getDate()} ${MONTHS[date.getMonth()]}${same ? "" : ` ${date.getFullYear()}`}`
}

// ── fonts ───────────────────────────────────────────────────────────────────

const GENERIC = new Set([
  "serif",
  "sans-serif",
  "monospace",
  "cursive",
  "fantasy",
  "system-ui",
  "ui-serif",
  "ui-sans-serif",
  "ui-monospace",
  "ui-rounded",
  "math",
  "emoji",
  "fangsong",
  "-apple-system",
  "blinkmacsystemfont",
])

/** Readable family name: Next.js hashed families ("__Geist_5b4e3c", "__Source_Serif_4_Fallback_a1b2") → "Geist", "Source Serif 4 (fallback)". */
export function prettyFamily(ff: string): string {
  let s = ff.trim().replace(/^["']|["']$/g, "")
  const hashed = /^__(.+?)_[0-9a-f]{5,8}$/i.exec(s)
  if (hashed) s = hashed[1]
  let fallback = false
  if (/_Fallback$/i.test(s)) {
    fallback = true
    s = s.replace(/_Fallback$/i, "")
  }
  if (s.startsWith("__")) s = s.slice(2)
  s = s.replace(/_/g, " ").trim()
  return fallback ? `${s} (fallback)` : s
}

/** CSS font-family value for a census family (generic keywords stay unquoted). */
export function cssFamily(ff: string): string {
  const s = ff.trim().replace(/^["']|["']$/g, "")
  if (GENERIC.has(s.toLowerCase())) return `${s}, system-ui, sans-serif`
  return `"${s.replace(/"/g, "")}", system-ui, sans-serif`
}

export const WEIGHT_NAMES: Record<number, string> = {
  100: "Thin",
  200: "ExtraLight",
  300: "Light",
  400: "Regular",
  500: "Medium",
  600: "Semibold",
  700: "Bold",
  800: "ExtraBold",
  900: "Black",
}
export const weightName = (w: number) => WEIGHT_NAMES[w] ?? String(w)

// ── colors ──────────────────────────────────────────────────────────────────

export interface HueFamily {
  key: string
  /** "Greens" */
  label: string
  /** "greens" — for sentences ("these 4 greens should be one token") */
  noun: string
  order: number
}

const FAMILIES: (HueFamily & { from: number; to: number })[] = [
  { key: "red", label: "Reds", noun: "reds", order: 1, from: 15, to: 35 },
  { key: "orange", label: "Oranges", noun: "oranges", order: 2, from: 35, to: 65 },
  { key: "yellow", label: "Yellows & ambers", noun: "yellows", order: 3, from: 65, to: 115 },
  { key: "green", label: "Greens", noun: "greens", order: 4, from: 115, to: 175 },
  { key: "teal", label: "Teals & cyans", noun: "teals", order: 5, from: 175, to: 230 },
  { key: "blue", label: "Blues", noun: "blues", order: 6, from: 230, to: 268 },
  { key: "indigo", label: "Indigos & violets", noun: "indigos", order: 7, from: 268, to: 305 },
  { key: "purple", label: "Purples & magentas", noun: "purples", order: 8, from: 305, to: 345 },
]
export const NEUTRAL_FAMILY: HueFamily = { key: "neutral", label: "Neutrals", noun: "grays", order: 0 }
const PINK_FAMILY: HueFamily = { key: "pink", label: "Pinks & roses", noun: "pinks", order: 9 }

/** Hue family of an OKLCh triple [L, C, H°]. Low-chroma colors (incl. slate-like tinted grays) are neutrals. */
export function hueFamily(oklch: [number, number, number]): HueFamily {
  const [l, c, h] = oklch
  if (c < (l > 0.88 ? 0.02 : 0.045)) return NEUTRAL_FAMILY
  const hue = ((h % 360) + 360) % 360
  for (const f of FAMILIES) if (hue >= f.from && hue < f.to) return f
  return PINK_FAMILY
}

export const ALL_FAMILIES: HueFamily[] = [NEUTRAL_FAMILY, ...FAMILIES, PINK_FAMILY]

/** "#4f46e5" → "#4F46E5"? No — keep lowercase hex, but drop a full alpha channel. */
export function shortHex(hex: string): string {
  const h = hex.toLowerCase()
  if (h.length === 9 && h.endsWith("ff")) return h.slice(0, 7)
  return h
}

export function isTranslucentHex(hex: string): boolean {
  return /^#[0-9a-f]{8}$/i.test(hex) && !hex.toLowerCase().endsWith("ff")
}

/** "--brand-600" → "brand-600" */
export const bare = (token: string) => token.replace(/^--/, "")

/** "brand-green" → "Brand green", "semantic" → "Semantic" */
export function groupTitle(group: string): string {
  const s = group.replace(/[-_]+/g, " ").trim()
  return s ? s[0].toUpperCase() + s.slice(1) : group
}

/** Parse "12px" / "12" → 12; NaN when not a px length. */
export function px(v: string): number {
  const m = /^(-?\d*\.?\d+)(px)?$/.exec(v.trim())
  return m ? parseFloat(m[1]) : NaN
}

export function gcd(a: number, b: number): number {
  a = Math.abs(Math.round(a))
  b = Math.abs(Math.round(b))
  while (b) [a, b] = [b, a % b]
  return a
}
