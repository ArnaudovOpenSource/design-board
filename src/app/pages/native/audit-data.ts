/** Pure derivations of audit.json shared by the Audit page layout, its boards and the Audit panel. */
import type { AuditReport, ColorUsage, ContrastIssue, Manifest, SourceRule } from "../../../shared/types"
import { ALL_FAMILIES, hueFamily, type HueFamily } from "./format"

// ── contrast groups ─────────────────────────────────────────────────────────

export interface ContrastGroup {
  key: string
  fg: string
  bg: string
  required: number
  /** lowest ratio in the group */
  ratio: number
  size: number
  weight: number
  count: number
  frames: number
  issues: ContrastIssue[]
  exemplar: ContrastIssue
  texts: string[]
}

/** Frame preference for exemplars: default locale, first viewport, first theme. */
export function framePreference(manifest: Manifest | null): (frame: string) => number {
  if (!manifest) return () => 0
  const vp = Object.keys(manifest.viewports)
  const th = Object.keys(manifest.themes)
  const lc = Object.keys(manifest.locales)
  const meta = new Map(manifest.frames.map((f) => [f.id, f]))
  return (frame) => {
    const f = meta.get(frame)
    if (!f) return 1e6
    return lc.indexOf(f.locale) * 100 + vp.indexOf(f.viewport) * 10 + th.indexOf(f.theme)
  }
}

export function contrastGroups(audit: AuditReport | null, manifest: Manifest | null): ContrastGroup[] {
  const pref = framePreference(manifest)
  const map = new Map<string, ContrastIssue[]>()
  for (const c of audit?.contrast ?? []) {
    const k = `${c.fg}|${c.bg}|${c.required}`
    const list = map.get(k)
    if (list) list.push(c)
    else map.set(k, [c])
  }
  const out: ContrastGroup[] = []
  for (const [key, issues] of map) {
    const sorted = [...issues].sort((a, b) => pref(a.frame) - pref(b.frame))
    const ex = sorted[0]
    out.push({
      key,
      fg: ex.fg,
      bg: ex.bg,
      required: ex.required,
      ratio: Math.min(...issues.map((i) => i.ratio)),
      size: ex.size,
      weight: ex.weight,
      count: issues.length,
      frames: new Set(issues.map((i) => i.frame)).size,
      issues: sorted,
      exemplar: ex,
      texts: [...new Set(sorted.map((i) => i.text.trim()).filter(Boolean))].slice(0, 4),
    })
  }
  return out.sort((a, b) => a.ratio - b.ratio || b.count - a.count)
}

// ── color census ────────────────────────────────────────────────────────────

export interface FamilyColors {
  family: HueFamily
  colors: ColorUsage[]
}

export function colorFamilies(audit: AuditReport | null): FamilyColors[] {
  const by = new Map<string, ColorUsage[]>()
  for (const c of audit?.colors ?? []) {
    const f = hueFamily(c.oklch)
    const list = by.get(f.key)
    if (list) list.push(c)
    else by.set(f.key, [c])
  }
  return ALL_FAMILIES.filter((f) => by.has(f.key)).map((family) => ({
    family,
    colors: (by.get(family.key) ?? []).sort((a, b) => b.oklch[0] - a.oklch[0] || b.count - a.count),
  }))
}

export const isOffToken = (c: ColorUsage) => c.tokens.length === 0

export function colorByValue(audit: AuditReport | null): Map<string, ColorUsage> {
  return new Map((audit?.colors ?? []).map((c) => [c.value, c]))
}

// ── source rules ────────────────────────────────────────────────────────────

export const RULE_INFO: Record<SourceRule, { label: string; hue: string }> = {
  "hex-literal": { label: "Hex color literal", hue: "#f24822" },
  "rgb-literal": { label: "rgb() literal", hue: "#ff7262" },
  "hsl-literal": { label: "hsl() literal", hue: "#ff8a65" },
  "oklch-literal": { label: "oklch() literal", hue: "#ffab91" },
  "arbitrary-color": { label: "Arbitrary color class", hue: "#e5484d" },
  "arbitrary-text-size": { label: "Arbitrary text size", hue: "#9747ff" },
  "arbitrary-radius": { label: "Arbitrary radius", hue: "#0fa958" },
  "arbitrary-spacing": { label: "Arbitrary spacing", hue: "#0d99ff" },
  "arbitrary-other": { label: "Other arbitrary value", hue: "#8a8a8a" },
  "inline-style": { label: "Inline style", hue: "#ffa629" },
  important: { label: "!important", hue: "#ffcd29" },
}

export const RULE_ORDER = Object.keys(RULE_INFO) as SourceRule[]

/** Nice name for a contrast requirement */
export const levelLabel = (required: number) => (required <= 3 ? "AA large text (3:1)" : "AA normal text (4.5:1)")
