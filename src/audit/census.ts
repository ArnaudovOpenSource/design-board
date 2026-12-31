/**
 * The computed-style half of the audit: streams census/<frame>.json files and aggregates colors,
 * near-duplicate color clusters, type styles, radii, shadows, spacing and text contrast — matching
 * every value against the tokens resolved in the frame's own theme.
 */
import { existsSync } from "node:fs"
import { readdir, readFile } from "node:fs/promises"
import { join } from "node:path"
import {
  contrastRgba,
  deltaEOklab,
  normalizeColor,
  normalizeColorsIn,
  oklabRgba,
  overRgba,
  parseColor,
  rgbaToHex,
  toOklch,
  type Oklab4,
  type RGBA,
} from "../shared/color"
import { parseFrameId } from "../shared/ids"
import type {
  AuditReport,
  Census,
  CensusRow,
  ColorCluster,
  ColorUsage,
  ContrastIssue,
  Manifest,
  Occurrence,
  ResolvedConfig,
  TokensFile,
  TypeUsage,
  ValueUsage,
} from "../shared/types"

const log = (msg: string) => console.log(`[audit] ${msg}`)

/** ΔE OK at or below which a census color "is" a token (rounding noise). */
export const TOKEN_MATCH_DELTA = 0.004
/** ΔE OK at or below which two distinct colors count as near-duplicates. */
export const CLUSTER_DELTA = 0.02
export const MAX_CONTRAST_ISSUES = 1500
const MAX_SAMPLES = 12
const TEXT_TAGS = new Set(["text", "tspan", "textpath", "input", "textarea", "select"])

// ── samples: ≤ 12 occurrences spread across frames (deterministic reservoir over frames) ──

class Samples {
  private list: Occurrence[] = []
  private frames = new Set<string>()
  private extra: Occurrence[] = []
  private seenFrames = 0
  private rnd: () => number
  constructor(seed: string) {
    let h = 2166136261
    for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619)
    let s = h >>> 0
    this.rnd = () => {
      s = (s + 0x6d2b79f5) >>> 0
      let t = s
      t = Math.imul(t ^ (t >>> 15), t | 1)
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
  }
  add(frame: string, el: string): void {
    if (this.frames.has(frame)) {
      if (this.extra.length < MAX_SAMPLES) this.extra.push({ frame, el })
      return
    }
    this.frames.add(frame)
    this.seenFrames++
    if (this.list.length < MAX_SAMPLES) {
      this.list.push({ frame, el })
      return
    }
    // reservoir over distinct frames: every frame has the same chance to be represented
    const j = Math.floor(this.rnd() * this.seenFrames)
    if (j < MAX_SAMPLES) this.list[j] = { frame, el }
  }
  result(frameOrder: Map<string, number>): Occurrence[] {
    const out = this.list.slice()
    for (const e of this.extra) {
      if (out.length >= MAX_SAMPLES) break
      if (!out.some((o) => o.frame === e.frame && o.el === e.el)) out.push(e)
    }
    return out.sort((a, b) => (frameOrder.get(a.frame) ?? 0) - (frameOrder.get(b.frame) ?? 0))
  }
}

// ── token indexes per theme ──────────────────────────────────────────────────

interface ThemeIndex {
  colors: { name: string; hex: string; lab: Oklab4 }[]
  byHex: Map<string, string[]>
  radius: Map<string, string[]>
  shadow: Map<string, string[]>
  canvas: RGBA
}

const WHITE: RGBA = { r: 1, g: 1, b: 1, a: 1 }
const BLACK: RGBA = { r: 0, g: 0, b: 0, a: 1 }
const CLEAR: RGBA = { r: 0, g: 0, b: 0, a: 0 }

function push<K, V>(m: Map<K, V[]>, k: K, v: V) {
  const l = m.get(k)
  if (l) {
    if (!l.includes(v)) l.push(v)
  } else m.set(k, [v])
}

function buildThemeIndexes(tokens: TokensFile | null, manifest: Manifest | null, config: ResolvedConfig): Map<string, ThemeIndex> {
  const themeIds = new Set<string>([...(tokens?.themes ?? []), ...Object.keys(config.themes), ...Object.keys(manifest?.themes ?? {})])
  const out = new Map<string, ThemeIndex>()
  for (const theme of themeIds) {
    const scheme = manifest?.themes[theme]?.colorScheme ?? config.themes[theme]?.colorScheme ?? "light"
    const idx: ThemeIndex = { colors: [], byHex: new Map(), radius: new Map(), shadow: new Map(), canvas: scheme === "dark" ? BLACK : WHITE }
    for (const t of tokens?.tokens ?? []) {
      const v = t.values[theme]
      if (!v) continue
      if (t.category === "color") {
        const c = parseColor(v.resolved)
        const hex = c ? rgbaToHex(c) : null
        if (!c || !hex) continue
        idx.colors.push({ name: t.name, hex, lab: oklabRgba(c) })
        push(idx.byHex, hex, t.name)
        if (t.name === "--background" && c.a >= 0.999) idx.canvas = c
      } else if (t.category === "radius") {
        const r = radiusValue(v.resolved)
        if (r) push(idx.radius, r, t.name)
      } else if (t.category === "shadow") {
        const s = canonicalShadow(v.resolved)
        if (s) push(idx.shadow, s, t.name)
      }
    }
    out.set(theme, idx)
  }
  return out
}

// ── value canonicalization ───────────────────────────────────────────────────

const r2 = (n: number) => Math.round(n * 100) / 100
const px = (n: number) => `${r2(n)}px`

/** Split on a separator outside parentheses. */
function splitTop(s: string, sep: string): string[] {
  const out: string[] = []
  let depth = 0
  let cur = ""
  for (const ch of s) {
    if (ch === "(") depth++
    else if (ch === ")") depth--
    if (ch === sep && depth === 0) {
      out.push(cur)
      cur = ""
    } else cur += ch
  }
  out.push(cur)
  return out
}

const FULL_RADIUS = 999

/** Pill radii (rounded-full: 9999px, calc(infinity * 1px) = 3.4e7px) collapse to one value that is still valid CSS. */
const FULL = "9999px"

/** A single radius token value → "12px" / "9999px"; null for percentages and non-lengths. */
function radiusValue(v: string): string | null {
  const m = /^(-?\d*\.?\d+(?:e[+-]?\d+)?)(px)?$/i.exec(v.trim())
  if (!m) {
    if (/^calc\(\s*infinity/i.test(v.trim())) return FULL
    return null
  }
  const n = parseFloat(m[1])
  return n >= FULL_RADIUS ? FULL : px(n)
}

/** Census "tl tr br bl" → "8px" (equal corners) / "8px 8px 0px 0px" (pills: 9999px); null when all zero. Also returns the one non-zero corner value (for token matching). */
function collapseRadius(rad: string): { value: string; corner: string | null; sort: number } | null {
  const parts = rad.trim().split(/\s+/).map((p) => parseFloat(p))
  if (!parts.length || parts.some((n) => !Number.isFinite(n))) return null
  while (parts.length < 4) parts.push(parts[parts.length === 3 ? 1 : 0])
  if (parts.every((n) => n === 0)) return null
  const fmt = (n: number) => (n >= FULL_RADIUS ? FULL : px(n))
  const uniq = [...new Set(parts.map(fmt))]
  const nonZero = [...new Set(parts.filter((n) => n > 0).map(fmt))]
  const value = uniq.length === 1 ? uniq[0] : parts.map(fmt).join(" ")
  const sort = Math.min(Math.max(...parts), FULL_RADIUS)
  return { value, corner: nonZero.length === 1 ? nonZero[0] : null, sort }
}

/**
 * Canonical box-shadow: layers as "inset? x y blur spread #color" with colors normalized; invisible
 * layers (transparent, or all-zero offsets/blur/spread) dropped — Tailwind stacks four of those.
 * Accepts Chrome's computed form (color first) and declared forms (color last). Null when nothing is visible.
 */
export function canonicalShadow(sh: string | undefined | null): string | null {
  if (!sh || sh === "none") return null
  const layers: string[] = []
  for (const raw of splitTop(normalizeColorsIn(sh), ",")) {
    const parts = raw.trim().split(/\s+/).filter(Boolean)
    if (!parts.length) continue
    let inset = false
    let color = "#000000"
    let colorSeen = false
    const lens: number[] = []
    for (const p of parts) {
      if (p === "inset") inset = true
      else if (/^-?(\d*\.?\d+)(px|rem|em)?$/i.test(p)) {
        const n = parseFloat(p)
        lens.push(/rem|em/i.test(p) ? n * 16 : n)
      } else {
        const c = normalizeColor(p)
        color = c ?? "transparent"
        colorSeen = true
      }
    }
    if (!colorSeen) color = "currentcolor"
    while (lens.length < 4) lens.push(0)
    if (color === "transparent") continue
    if (lens.every((n) => n === 0)) continue
    layers.push(`${inset ? "inset " : ""}${lens.slice(0, 4).map(px).join(" ")} ${color}`)
  }
  return layers.length ? layers.join(", ") : null
}

// ── aggregation ──────────────────────────────────────────────────────────────

type ColorProp = "color" | "bg" | "border" | "fill" | "stroke"

interface ColorAgg {
  value: string
  count: number
  frames: Set<number>
  props: Partial<Record<ColorProp, number>>
  tokens: Set<string>
  samples: Samples
}

interface ValueAgg {
  value: string
  count: number
  frames: Set<number>
  samples: Samples
  tokens: Set<string>
  sort: number
}

interface TypeAgg {
  family: string
  size: number
  weight: number
  lineHeight: number | null
  letterSpacing: number
  count: number
  frames: Set<number>
  samples: Samples
}

export interface CensusAudit {
  frames: number
  elements: number
  colors: ColorUsage[]
  colorClusters: ColorCluster[]
  offTokenColors: number
  type: TypeUsage[]
  fontSizes: { px: number; count: number; frames: number }[]
  radii: ValueUsage[]
  shadows: ValueUsage[]
  spacing: ValueUsage[]
  spacingOffScale: number
  contrast: ContrastIssue[]
  contrastFailures: number
  perFrame: AuditReport["perFrame"]
  /** token name → census elements matching it */
  usage: Map<string, number>
  /** token name → census elements that paint from it (rule/inline references through aliases) and their frames */
  refUsage: Map<string, { elements: number; frames: number }>
}

interface FrameRef {
  id: string
  theme: string
  file: string
}

async function listFrames(outDir: string, manifest: Manifest | null): Promise<FrameRef[]> {
  if (manifest?.frames?.length) {
    return manifest.frames.map((f) => ({ id: f.id, theme: f.theme, file: join(outDir, f.census ?? `census/${f.id}.json`) }))
  }
  const dir = join(outDir, "census")
  if (!existsSync(dir)) return []
  const out: FrameRef[] = []
  for (const name of (await readdir(dir)).filter((n) => n.endsWith(".json")).sort()) {
    const id = name.slice(0, -5)
    out.push({ id, theme: parseFrameId(id)?.theme ?? "", file: join(dir, name) })
  }
  return out
}

export async function auditCensus(config: ResolvedConfig, manifest: Manifest | null, tokens: TokensFile | null): Promise<CensusAudit> {
  const t0 = Date.now()
  const spacingBase = config.audit?.spacingBase ?? 4
  const themes = buildThemeIndexes(tokens, manifest, config)
  const frameRefs = await listFrames(config.outDir, manifest)
  const frameOrder = new Map(frameRefs.map((f, i) => [f.id, i]))

  const colors = new Map<string, ColorAgg>()
  const types = new Map<string, TypeAgg>()
  const fontSizes = new Map<number, { count: number; frames: Set<number> }>()
  const radii = new Map<string, ValueAgg>()
  const shadows = new Map<string, ValueAgg>()
  const spacing = new Map<string, ValueAgg>()
  const usage = new Map<string, number>()
  // real usage: tokens referenced by the element's matching rules / inline style, expanded through
  // token aliases of the frame's theme (--color-primary: var(--primary) → both are used)
  const refAgg = new Map<string, { elements: number; frames: Set<number> }>()
  const aliasMaps = new Map<string, Map<string, string[]>>()
  const aliasOf = (theme: string): Map<string, string[]> => {
    let m = aliasMaps.get(theme)
    if (!m) {
      m = new Map()
      for (const t of tokens?.tokens ?? []) {
        const v = t.values[theme] ?? Object.values(t.values)[0]
        if (!v?.declared?.includes("var(")) continue
        const refs: string[] = []
        const re = /var\(\s*(--[\w-]+)/g
        let mm: RegExpExecArray | null
        while ((mm = re.exec(v.declared))) if (!refs.includes(mm[1])) refs.push(mm[1])
        m.set(t.name, refs)
      }
      aliasMaps.set(theme, m)
    }
    return m
  }
  const closureMemo = new Map<string, string[]>()
  const closure = (theme: string, name: string): string[] => {
    const key = theme + "\u0000" + name
    const hit = closureMemo.get(key)
    if (hit) return hit
    const aliases = aliasOf(theme)
    const out: string[] = []
    const stack = [name]
    while (stack.length && out.length < 32) {
      const n = stack.pop()!
      if (out.includes(n)) continue
      out.push(n)
      for (const r of aliases.get(n) ?? []) if (!out.includes(r)) stack.push(r)
    }
    closureMemo.set(key, out)
    return out
  }
  const perFrame: AuditReport["perFrame"] = {}
  let contrast: ContrastIssue[] = []
  let contrastFailures = 0
  let elements = 0
  let framesDone = 0
  let missing = 0

  /** tokens matched by the current element (usage counts elements, not properties) */
  const matched = new Set<string>()
  const matchMemo = new Map<string, string[]>()
  const matchColor = (theme: string, hex: string, c: RGBA): string[] => {
    const key = theme + "\u0000" + hex
    const hit = matchMemo.get(key)
    if (hit) return hit
    const idx = themes.get(theme)
    let names: string[] = []
    if (idx) {
      const exact = idx.byHex.get(hex)
      const lab = oklabRgba(c)
      names = exact ? exact.slice() : []
      for (const t of idx.colors) if (!names.includes(t.name) && deltaEOklab(lab, t.lab) <= TOKEN_MATCH_DELTA) names.push(t.name)
      // a token at reduced opacity (Tailwind "bg-x/45" = color-mix(in oklab, x 45%, transparent) keeps
      // the token's RGB): a translucent value with no exact match matches the opaque tokens of its RGB
      if (!names.length && c.a < 1) {
        const opaque = oklabRgba({ ...c, a: 1 })
        for (const t of idx.colors) if (t.lab[3] >= 0.999 && deltaEOklab(opaque, t.lab) <= TOKEN_MATCH_DELTA) names.push(t.name)
      }
    }
    matchMemo.set(key, names)
    return names
  }

  const valueAgg = (m: Map<string, ValueAgg>, value: string, sort: number): ValueAgg => {
    let a = m.get(value)
    if (!a) m.set(value, (a = { value, count: 0, frames: new Set(), samples: new Samples(value), tokens: new Set(), sort }))
    return a
  }

  // prefetch the next census file while the current one is aggregated
  const read = (f: FrameRef) => (existsSync(f.file) ? readFile(f.file, "utf8").catch(() => null) : Promise.resolve(null))
  let next: Promise<string | null> | null = frameRefs.length ? read(frameRefs[0]) : null

  for (let fi = 0; fi < frameRefs.length; fi++) {
    const f = frameRefs[fi]
    const text = await next
    next = fi + 1 < frameRefs.length ? read(frameRefs[fi + 1]) : null
    if (!text) {
      missing++
      continue
    }
    let census: Census
    try {
      census = JSON.parse(text) as Census
    } catch {
      log(`unreadable census for ${f.id}`)
      missing++
      continue
    }
    const rows = census.rows ?? []
    const idx = themes.get(f.theme)
    const canvas = idx?.canvas ?? WHITE
    const tree = new FrameTree(rows)
    let frameContrast = 0
    let frameOff = 0
    framesDone++
    elements += rows.length

    for (const row of rows) {
      matched.clear()
      const addMatched = (names: Iterable<string>) => {
        for (const n of names) matched.add(n)
      }

      // colors
      const addColor = (raw: string | undefined, prop: ColorProp) => {
        if (!raw) return
        const c = parseColor(raw)
        const hex = c ? rgbaToHex(c) : null
        if (!c || !hex) return
        let a = colors.get(hex)
        if (!a) colors.set(hex, (a = { value: hex, count: 0, frames: new Set(), props: {}, tokens: new Set(), samples: new Samples(hex) }))
        a.count++
        a.frames.add(fi)
        a.props[prop] = (a.props[prop] ?? 0) + 1
        a.samples.add(f.id, row.id)
        const names = matchColor(f.theme, hex, c)
        if (names.length) {
          for (const n of names) a.tokens.add(n)
          addMatched(names)
        } else frameOff++
      }
      // text color only where text is painted: own text, SVG text, form controls (the census sets `c` for those)
      if (row.c && (row.t === 1 || TEXT_TAGS.has(row.tag))) addColor(row.c, "color")
      addColor(row.bg, "bg")
      if (row.bc && (row.bw ?? 0) > 0) addColor(row.bc, "border")
      addColor(row.fill, "fill")
      addColor(row.stroke, "stroke")

      // type
      if (row.t === 1 && row.fs) {
        const family = row.ff ?? ""
        const size = r2(row.fs)
        const weight = Math.round(row.fw ?? 400)
        const lineHeight = row.lh == null ? null : r2(row.lh)
        const letterSpacing = r2(row.ls ?? 0)
        const key = `${family}|${size}|${weight}|${lineHeight}|${letterSpacing}`
        let ta = types.get(key)
        if (!ta) types.set(key, (ta = { family, size, weight, lineHeight, letterSpacing, count: 0, frames: new Set(), samples: new Samples(key) }))
        ta.count++
        ta.frames.add(fi)
        ta.samples.add(f.id, row.id)
        let fs = fontSizes.get(size)
        if (!fs) fontSizes.set(size, (fs = { count: 0, frames: new Set() }))
        fs.count++
        fs.frames.add(fi)
      }

      // radius
      if (row.rad) {
        const r = collapseRadius(row.rad)
        if (r) {
          const a = valueAgg(radii, r.value, r.sort)
          a.count++
          a.frames.add(fi)
          a.samples.add(f.id, row.id)
          const names = r.corner ? idx?.radius.get(r.corner) : undefined
          if (names) {
            for (const n of names) a.tokens.add(n)
            addMatched(names)
          }
        }
      }

      // shadow
      if (row.sh) {
        const s = canonicalShadow(row.sh)
        if (s) {
          const a = valueAgg(shadows, s, 0)
          a.count++
          a.frames.add(fi)
          a.samples.add(f.id, row.id)
          const names = idx?.shadow.get(s)
          if (names) {
            for (const n of names) a.tokens.add(n)
            addMatched(names)
          }
        }
      }

      // spacing: distinct non-zero padding / gap values per element
      if (row.pad || row.gap) {
        const vals = new Set<number>()
        for (const part of `${row.pad ?? ""} ${row.gap ?? ""}`.trim().split(/\s+/)) {
          const n = parseFloat(part)
          if (Number.isFinite(n) && n > 0) vals.add(r2(n))
        }
        for (const n of vals) {
          const a = valueAgg(spacing, px(n), n)
          a.count++
          a.frames.add(fi)
          a.samples.add(f.id, row.id)
        }
      }

      // contrast
      if (row.t === 1 && row.c) {
        const res = textContrast(row, tree, canvas)
        if (res) {
          const size = row.fs ?? 16
          const weight = row.fw ?? 400
          const required = size >= 24 || (size >= 18.66 && weight >= 700) ? 3 : 4.5
          if (res.ratio < required - 1e-9) {
            contrastFailures++
            frameContrast++
            contrast.push({ frame: f.id, el: row.id, fg: res.fg, bg: res.bg, ratio: r2(res.ratio), size: r2(size), weight, required, text: (row.tx ?? "").slice(0, 60) })
            if (contrast.length > MAX_CONTRAST_ISSUES * 4) contrast = trimContrast(contrast)
          }
        }
      }

      for (const n of matched) usage.set(n, (usage.get(n) ?? 0) + 1)

      if (row.tv || row.iv) {
        const used = new Set<string>()
        for (const direct of [...(row.tv ?? []), ...(row.iv ?? [])]) for (const n of closure(f.theme, direct)) used.add(n)
        for (const n of used) {
          let a = refAgg.get(n)
          if (!a) refAgg.set(n, (a = { elements: 0, frames: new Set() }))
          a.elements++
          a.frames.add(fi)
        }
      }
    }
    perFrame[f.id] = { contrast: frameContrast, offToken: frameOff }
  }

  // ── finalize ──
  const colorList: ColorUsage[] = [...colors.values()]
    .sort((a, b) => b.count - a.count || (a.value < b.value ? -1 : 1))
    .map((a) => ({
      value: a.value,
      oklch: toOklch(a.value) ?? [0, 0, 0],
      count: a.count,
      frames: a.frames.size,
      props: a.props,
      tokens: [...a.tokens].sort(),
      samples: a.samples.result(frameOrder),
    }))
  const offTokenColors = colorList.filter((c) => !c.tokens.length).length
  const colorClusters = clusterColors(colorList)

  const typeList: TypeUsage[] = [...types.values()]
    .sort((a, b) => b.count - a.count)
    .map((t) => ({
      family: t.family,
      size: t.size,
      weight: t.weight,
      lineHeight: t.lineHeight,
      letterSpacing: t.letterSpacing,
      count: t.count,
      frames: t.frames.size,
      samples: t.samples.result(frameOrder),
    }))
  const fontSizeList = [...fontSizes].map(([p, v]) => ({ px: p, count: v.count, frames: v.frames.size })).sort((a, b) => a.px - b.px)

  const finishValues = (m: Map<string, ValueAgg>, opts: { sort: "value" | "count"; onScale?: (a: ValueAgg) => boolean; tokens: boolean }): ValueUsage[] =>
    [...m.values()]
      .sort((a, b) => (opts.sort === "value" ? a.sort - b.sort || (a.value < b.value ? -1 : 1) : b.count - a.count || a.sort - b.sort))
      .map((a) => {
        const v: ValueUsage = { value: a.value, count: a.count, frames: a.frames.size, samples: a.samples.result(frameOrder) }
        if (opts.onScale) v.onScale = opts.onScale(a)
        if (opts.tokens) v.tokens = [...a.tokens].sort()
        return v
      })
  const onSpacingScale = (n: number) => Math.abs(n / spacingBase - Math.round(n / spacingBase)) < 1e-6
  // every census list is most-used first (the board sorts by value where it wants a scale)
  const radiiList = finishValues(radii, { sort: "count", onScale: (a) => a.tokens.size > 0, tokens: true })
  const shadowList = finishValues(shadows, { sort: "count", onScale: (a) => a.tokens.size > 0, tokens: true })
  const spacingList = finishValues(spacing, { sort: "count", onScale: (a) => onSpacingScale(a.sort), tokens: false })

  const before = contrast.length
  contrast = trimContrast(contrast)
  if (contrastFailures > contrast.length) log(`contrast: kept the worst ${contrast.length} of ${contrastFailures} failures`)
  else if (before !== contrast.length) log(`contrast: ${contrast.length} failures`)

  log(
    `${framesDone} frames, ${(elements / 1000).toFixed(1)}k elements, ${colorList.length} colors (${offTokenColors} off-token, ${colorClusters.length} near-duplicate clusters), ` +
      `${typeList.length} type styles, ${radiiList.length} radii, ${shadowList.length} shadows, ${contrastFailures} contrast failures` +
      (missing ? `, ${missing} frames without census` : "") +
      ` (${((Date.now() - t0) / 1000).toFixed(1)} s)`,
  )

  return {
    frames: framesDone,
    elements,
    colors: colorList,
    colorClusters,
    offTokenColors,
    type: typeList,
    fontSizes: fontSizeList,
    radii: radiiList,
    shadows: shadowList,
    spacing: spacingList,
    spacingOffScale: spacingList.filter((s) => !s.onScale).length,
    contrast,
    contrastFailures,
    perFrame,
    usage,
    refUsage: new Map([...refAgg].map(([k, v]) => [k, { elements: v.elements, frames: v.frames.size }])),
  }
}

/** Worst first (ratio relative to the requirement), capped. */
function trimContrast(list: ContrastIssue[]): ContrastIssue[] {
  return list.sort((a, b) => a.ratio / a.required - b.ratio / b.required || a.ratio - b.ratio).slice(0, MAX_CONTRAST_ISSUES)
}

/**
 * Parent lookup over one frame's rows. The census skips invisible / zero-size elements (display:
 * contents wrappers, collapsed containers), so a row's `p` may be missing; data-loupe-ids are a
 * pre-order counter, so the missing element's ancestors precede it — the nearest earlier row whose
 * box contains the child's box stands in for it (it is what paints behind the child).
 */
class FrameTree {
  private byId = new Map<string, number>()
  private nums: number[]
  private stand = new Map<string, CensusRow | null>()
  constructor(private rows: CensusRow[]) {
    rows.forEach((r, i) => this.byId.set(r.id, i))
    this.nums = rows.map((r) => parseInt(r.id, 36))
  }
  parent(row: CensusRow): CensusRow | undefined {
    if (row.p == null) return undefined
    const i = this.byId.get(row.p)
    if (i !== undefined) return this.rows[i]
    const hit = this.stand.get(row.p)
    if (hit !== undefined) return hit ?? undefined
    const found = this.standIn(row.p, row.r)
    this.stand.set(row.p, found)
    return found ?? undefined
  }
  private standIn(missing: string, r: CensusRow["r"]): CensusRow | null {
    const x = parseInt(missing, 36)
    if (!Number.isFinite(x) || !r) return null
    // last row with id < x (rows are in document order)
    let lo = 0
    let hi = this.nums.length - 1
    let at = -1
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      if (this.nums[mid] < x) {
        at = mid
        lo = mid + 1
      } else hi = mid - 1
    }
    const [cx, cy, cw, ch] = r
    for (let i = at, n = 0; i >= 0 && n < 600; i--, n++) {
      const q = this.rows[i].r
      if (q && q[0] <= cx + 1 && q[1] <= cy + 1 && q[0] + q[2] >= cx + cw - 1 && q[1] + q[3] >= cy + ch - 1) return this.rows[i]
    }
    return null
  }
}

/**
 * Effective text/background pair of a text element: its own background, then every ancestor's
 * background composited underneath (translucent layers blend), opacity groups applied (the element's
 * own `op` and its ancestors'), finally the page canvas. Null when the text is effectively invisible.
 */
function textContrast(row: CensusRow, tree: FrameTree, canvas: RGBA): { ratio: number; fg: string; bg: string } | null {
  const c = parseColor(row.c ?? "")
  if (!c || c.a <= 0) return null
  const [, , w, h] = row.r ?? [0, 0, 0, 0]
  if (w < 2 || h < 2 || (row.cls && /\bsr-only\b/.test(row.cls))) return null
  const own = row.bg ? parseColor(row.bg) : null
  let text: RGBA = own && own.a > 0 ? overRgba(c, own) : { ...c }
  let back: RGBA = own && own.a > 0 ? { ...own } : { ...CLEAR }
  let fade = 1
  const applyOpacity = (op: number | undefined) => {
    if (op == null || op >= 1) return
    const o = Math.max(0, op)
    text = { ...text, a: text.a * o }
    back = { ...back, a: back.a * o }
    fade *= o
  }
  applyOpacity(row.op)
  let cur = tree.parent(row)
  for (let guard = 0; cur && guard < 400; guard++) {
    if (cur.bg) {
      const b = parseColor(cur.bg)
      if (b && b.a > 0) {
        text = overRgba(text, b)
        back = overRgba(back, b)
      }
    }
    applyOpacity(cur.op)
    cur = tree.parent(cur)
  }
  if (fade < 0.05) return null
  text = overRgba(text, canvas)
  back = overRgba(back, canvas)
  return { ratio: contrastRgba(text, back), fg: rgbaToHex({ ...text, a: 1 })!, bg: rgbaToHex({ ...back, a: 1 })! }
}

/**
 * Near-duplicate clusters: union-find over the pairs within CLUSTER_DELTA (alpha-weighted OKLab),
 * closest pairs first, merging two clusters only while every cross pair stays within CLUSTER_DELTA
 * (a complete-linkage guard — plain single-link chaining turns a dense palette of creams into one
 * meaningless "cluster" spanning ΔE 0.1+). Clusters of ≥ 2 values, most used first.
 */
function clusterColors(colors: ColorUsage[]): ColorCluster[] {
  const labs = colors.map((c) => oklabRgba(parseColor(c.value)!))
  const order = labs.map((lab, i) => ({ i, key: lab[0] * lab[3] })).sort((a, b) => a.key - b.key)
  const pairs: [number, number, number][] = []
  for (let a = 0; a < order.length; a++) {
    for (let b = a + 1; b < order.length; b++) {
      if (order[b].key - order[a].key > CLUSTER_DELTA) break
      const d = deltaEOklab(labs[order[a].i], labs[order[b].i])
      if (d <= CLUSTER_DELTA) pairs.push([d, order[a].i, order[b].i])
    }
  }
  pairs.sort((x, y) => x[0] - y[0])
  const parent = colors.map((_, i) => i)
  const members = colors.map((_, i) => [i])
  const find = (x: number): number => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]]
      x = parent[x]
    }
    return x
  }
  for (const [, x, y] of pairs) {
    const rx = find(x)
    const ry = find(y)
    if (rx === ry) continue
    let ok = true
    for (const p of members[rx]) {
      for (const q of members[ry]) if (deltaEOklab(labs[p], labs[q]) > CLUSTER_DELTA) {
        ok = false
        break
      }
      if (!ok) break
    }
    if (!ok) continue
    parent[rx] = ry
    members[ry] = members[ry].concat(members[rx])
    members[rx] = []
  }
  const groups = new Map<number, number[]>()
  for (let i = 0; i < colors.length; i++) {
    const r = find(i)
    const g = groups.get(r)
    if (g) g.push(i)
    else groups.set(r, [i])
  }
  const out: ColorCluster[] = []
  for (const group of groups.values()) {
    if (group.length < 2) continue
    group.sort((a, b) => colors[b].count - colors[a].count)
    let maxDelta = 0
    for (let x = 0; x < group.length; x++)
      for (let y = x + 1; y < group.length; y++) maxDelta = Math.max(maxDelta, deltaEOklab(labs[group[x]], labs[group[y]]))
    const tokens = new Set<string>()
    let count = 0
    for (const m of group) {
      count += colors[m].count
      for (const t of colors[m].tokens) tokens.add(t)
    }
    out.push({ values: group.map((m) => colors[m].value), maxDelta: Math.round(maxDelta * 10000) / 10000, tokens: [...tokens].sort(), count })
  }
  return out.sort((a, b) => b.count - a.count)
}
