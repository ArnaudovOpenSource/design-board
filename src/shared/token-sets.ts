/**
 * Token-set edits shared by the board (Tokens panel) and the server's PATCH /api/token-sets/<id>
 * (the agent's `design-board tokens set`): a captured token goes into `overrides`, an unknown one into
 * `added`, and a value typed back to the captured declaration removes the override. Pure, isomorphic.
 */
import type { TokenChange, TokenSet, TokensFile } from "./types"

/** "  #FFF " ≈ "#fff": an override typed back to the captured value is no override. */
export function sameTokenValue(a: string, b: string): boolean {
  return a.trim().replace(/\s+/g, " ").toLowerCase() === b.trim().replace(/\s+/g, " ").toLowerCase()
}

function dropEmpty(set: TokenSet, field: "overrides" | "added", theme: string): void {
  const bucket = set[field]
  if (bucket?.[theme] && !Object.keys(bucket[theme]).length) delete bucket[theme]
}

/** One theme, one token. Mutates `set`; returns true when it changed. Does not touch updatedAt. */
function applyOne(set: TokenSet, tokens: TokensFile | null, theme: string, name: string, value: string | null): boolean {
  const entry = tokens?.tokens.find((t) => t.name === name)
  const captured = entry?.values[theme]
  if (value != null && captured && sameTokenValue(value, captured.declared)) value = null
  const field: "overrides" | "added" = entry ? "overrides" : "added"
  const before = JSON.stringify([set.overrides?.[theme]?.[name], set.added?.[theme]?.[name]])
  if (value == null) {
    if (set.overrides?.[theme]) {
      delete set.overrides[theme][name]
      dropEmpty(set, "overrides", theme)
    }
    // a captured name may also linger in `added` from before a re-capture
    if (set.added?.[theme]) {
      delete set.added[theme][name]
      dropEmpty(set, "added", theme)
    }
  } else {
    const bucket = (set[field] ??= {}) as Record<string, Record<string, string>>
    ;(bucket[theme] ??= {})[name] = value.trim()
  }
  if (set.added && !Object.keys(set.added).length) delete set.added
  set.overrides ??= {}
  return JSON.stringify([set.overrides?.[theme]?.[name], set.added?.[theme]?.[name]]) !== before
}

/**
 * Applies changes to a token set in place. `theme: "*"` expands to `themes` (the board's theme ids,
 * e.g. Object.keys(manifest.themes) or tokens.themes). Returns true when anything changed; the caller
 * sets updatedAt.
 */
export function applyTokenChanges(set: TokenSet, tokens: TokensFile | null, changes: readonly TokenChange[], themes: readonly string[]): boolean {
  let changed = false
  for (const c of changes) {
    if (!c || typeof c.name !== "string" || !c.name.startsWith("--")) continue
    const list = c.theme === "*" ? themes : [c.theme]
    for (const theme of list) if (applyOne(set, tokens, theme, c.name, c.value)) changed = true
  }
  return changed
}

/** Number of changed tokens in a set (overrides + added, all themes) — "12 changes". */
export function tokenSetChangeCount(set: TokenSet): number {
  let n = 0
  for (const m of Object.values(set.overrides ?? {})) n += Object.keys(m).length
  for (const m of Object.values(set.added ?? {})) n += Object.keys(m).length
  return n
}

/** `name`, or "name 2", "name 3"… when another set (not `except`) already has it: two sets with the
 *  same name are indistinguishable in the set menu and in Compare's pane headers. */
export function uniqueSetName(sets: readonly { id: string; name: string }[], name: string, except?: string): string {
  const taken = new Set(sets.filter((t) => t.id !== except).map((t) => t.name.trim().toLowerCase()))
  const base = name.trim()
  if (!taken.has(base.toLowerCase())) return base
  const stem = base.replace(/\s+\d+$/, "")
  for (let n = 2; ; n++) {
    const candidate = `${stem} ${n}`
    if (!taken.has(candidate.toLowerCase())) return candidate
  }
}
