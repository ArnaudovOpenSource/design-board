/** Token values for display under the active set: resolved text, a hex for swatches, and reverse lookups. */
import type { TokenEntry, TokenSet, TokensFile } from "../../../shared/types"
import { useStore } from "../../store"
import { resolveToken, tokenMap } from "../../lib/overrides"
import { cssColorHex } from "../design/ui"

export function useActiveSet(): TokenSet | null {
  return useStore((s) => (s.activeSet ? (s.board.tokenSets.find((t) => t.id === s.activeSet) ?? null) : null))
}

export interface DisplayValue {
  /** substituted value (or the captured resolved value when nothing in the chain changed) */
  value: string
  /** "#rrggbb[aa]" when the value is a color */
  hex: string | null
  /** an override of the set is involved */
  changed: boolean
}

const NO_SET = {} as TokenSet
const cache = new WeakMap<TokensFile, WeakMap<TokenSet, Map<string, DisplayValue>>>()

export function displayValue(name: string, theme: string, tokens: TokensFile | null, set: TokenSet | null): DisplayValue {
  if (!tokens) return { value: "", hex: null, changed: false }
  let bySet = cache.get(tokens)
  if (!bySet) cache.set(tokens, (bySet = new WeakMap()))
  const key = set ?? NO_SET
  let m = bySet.get(key)
  if (!m) bySet.set(key, (m = new Map()))
  const k = `${theme}\u0000${name}`
  const hit = m.get(k)
  if (hit) return hit
  const r = resolveToken(name, theme, tokens, set)
  const entry = tokenMap(tokens).get(name)
  const isColor = !entry || entry.category === "color"
  const out: DisplayValue = { value: r.value, hex: isColor ? cssColorHex(r.value) : null, changed: r.changed }
  m.set(k, out)
  return out
}

/** The captured (no set) display value. */
export function capturedValue(name: string, theme: string, tokens: TokensFile | null): DisplayValue {
  return displayValue(name, theme, tokens, null)
}

const indexCache = new WeakMap<TokensFile, WeakMap<TokenSet, Map<string, Map<string, string[]>>>>()

/** hex (opaque "#rrggbb" or "#rrggbbaa") → color token names resolving to it in a theme. */
export function colorIndex(tokens: TokensFile | null, set: TokenSet | null, theme: string): Map<string, string[]> {
  if (!tokens) return new Map()
  let bySet = indexCache.get(tokens)
  if (!bySet) indexCache.set(tokens, (bySet = new WeakMap()))
  const key = set ?? NO_SET
  let byTheme = bySet.get(key)
  if (!byTheme) bySet.set(key, (byTheme = new Map()))
  const hit = byTheme.get(theme)
  if (hit) return hit
  const idx = new Map<string, string[]>()
  const names = [...tokens.tokens.filter((t) => t.category === "color").map((t) => t.name), ...Object.keys(set?.added?.[theme] ?? {})]
  for (const n of names) {
    const hex = displayValue(n, theme, tokens, set).hex
    if (!hex) continue
    const arr = idx.get(hex)
    if (arr) {
      if (!arr.includes(n)) arr.push(n)
    } else idx.set(hex, [n])
  }
  // semantic names first (shorter, no numeric ramp suffix)
  for (const arr of idx.values()) arr.sort((a, b) => Number(/-\d+$/.test(a)) - Number(/-\d+$/.test(b)) || a.length - b.length)
  byTheme.set(theme, idx)
  return idx
}

export function tokensMatching(hex: string | null, tokens: TokensFile | null, set: TokenSet | null, theme: string): string[] {
  if (!hex) return []
  return colorIndex(tokens, set, theme).get(hex.toLowerCase()) ?? []
}

export function entryOf(tokens: TokensFile | null, name: string): TokenEntry | undefined {
  return tokens ? tokenMap(tokens).get(name) : undefined
}
