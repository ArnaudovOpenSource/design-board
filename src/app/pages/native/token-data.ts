/** Token helpers for the generated boards: active token-set overrides, display values, nearest token. */
import type { BoardDoc, TokenEntry, TokenSet, TokensFile } from "../../../shared/types"
import { deltaE, normalizeColor, parseColor, toOklch } from "../../../shared/color"

/** The token set `id` (a person's active set, TokensSlice.activeSet) when it exists on the board. */
export function activeSet(board: BoardDoc, id: string | null): TokenSet | null {
  if (!id) return null
  return board.tokenSets.find((s) => s.id === id) ?? null
}

/** The active set's value for a token in a theme (undefined when the set does not change it). */
export function overrideOf(set: TokenSet | null, theme: string, name: string): string | undefined {
  if (!set) return undefined
  return set.overrides[theme]?.[name] ?? set.added?.[theme]?.[name]
}

/** Tokens the active set adds (not in the capture), as pseudo token entries. */
export function addedTokens(set: TokenSet | null, themes: string[]): TokenEntry[] {
  if (!set?.added) return []
  const names = new Set<string>()
  for (const t of themes) for (const n of Object.keys(set.added[t] ?? {})) names.add(n)
  return [...names].sort().map((name) => {
    const values: TokenEntry["values"] = {}
    for (const t of themes) {
      const v = set.added?.[t]?.[name]
      if (v !== undefined) values[t] = { declared: v, resolved: v, selector: "" }
    }
    const sample = Object.values(values)[0]?.resolved ?? ""
    return { name, category: parseColor(sample) ? "color" : "other", group: "added", values, refs: 0, usage: 0 }
  })
}

/** Color tokens grouped by `group`, groups in first-seen order. */
export function colorGroups(tokens: TokensFile | null): { group: string; tokens: TokenEntry[] }[] {
  const out = new Map<string, TokenEntry[]>()
  for (const t of tokens?.tokens ?? []) {
    if (t.category !== "color") continue
    const list = out.get(t.group)
    if (list) list.push(t)
    else out.set(t.group, [t])
  }
  return [...out.entries()].map(([group, list]) => ({ group, tokens: list }))
}

export const MORE_GROUP = "__more"

/** "brand-green" → "Brand green" */
export function groupLabel(group: string): string {
  const s = group.replace(/[-_]+/g, " ").trim()
  return s ? s[0].toUpperCase() + s.slice(1) : group
}
const MIN_GROUP = 4

/**
 * Boards for the Foundations page: every color group with at least 4 tokens gets its own board; the
 * small ones (some projects have a dozen single-token groups) share one "More color tokens" board.
 */
export function colorBoards(tokens: TokensFile | null): { key: string; title: string; tokens: TokenEntry[]; merged: boolean }[] {
  const groups = colorGroups(tokens)
  const big = groups.filter((g) => g.tokens.length >= MIN_GROUP)
  const small = groups.filter((g) => g.tokens.length < MIN_GROUP)
  const out = big.map((g) => ({ key: g.group, title: g.group, tokens: g.tokens, merged: false }))
  if (small.length === 1 && !big.length) out.push({ key: small[0].group, title: small[0].group, tokens: small[0].tokens, merged: false })
  else if (small.length) out.push({ key: MORE_GROUP, title: "More color tokens", tokens: small.flatMap((g) => g.tokens), merged: true })
  return out
}

/** "var(--gray-900)" → "--gray-900"; null when the declaration is not a plain alias. */
export function aliasOf(declared: string | undefined): string | null {
  if (!declared) return null
  const m = /^var\(\s*(--[\w-]+)\s*(?:,[^)]*)?\)$/.exec(declared.trim())
  return m ? m[1] : null
}

export interface ColorDisplay {
  /** normalized hex for the swatch / label (null when unparsable) */
  hex: string | null
  /** raw CSS value to paint (keeps oklch etc.) */
  css: string
  oklch: [number, number, number] | null
}

export function colorDisplay(value: string | undefined): ColorDisplay {
  const css = (value ?? "").trim()
  return { hex: css ? normalizeColor(css) : null, css, oklch: css ? toOklch(css) : null }
}

export function fmtOklch(o: [number, number, number] | null): string {
  if (!o) return "—"
  const [l, c, h] = o
  return `${l.toFixed(3)} ${c.toFixed(3)} ${Math.round(h)}`
}

export interface NearestToken {
  name: string
  value: string
  delta: number
}

/** Closest color token (by ΔE OK) to a color in a theme. */
export function nearestColorToken(tokens: TokensFile | null, theme: string, color: string): NearestToken | null {
  let best: NearestToken | null = null
  for (const t of tokens?.tokens ?? []) {
    if (t.category !== "color") continue
    const v = t.values[theme]?.resolved
    if (!v) continue
    const d = deltaE(color, v)
    if (!Number.isFinite(d)) continue
    if (!best || d < best.delta) best = { name: t.name, value: normalizeColor(v) ?? v, delta: d }
  }
  return best
}

/** Theme ids in manifest order; the first is treated as the light/default theme. */
export function themeOrder(tokens: TokensFile | null, manifestThemes: string[]): string[] {
  const t = tokens?.themes?.length ? tokens.themes : manifestThemes
  return t.length ? t : ["light"]
}
