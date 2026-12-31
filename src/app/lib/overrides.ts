/**
 * Token sets → CSS, and token value resolution (isomorphic: the board app and the server use it).
 *
 * Override CSS (what goes into <style id="loupe-token-overrides"> of every live frame and into the
 * server re-renders) is ONE string for all frames, with one block per theme scoped by the frame's own
 * id: frame ids end in `--<theme>--<locale>`, so `html[data-loupe-frame$="--dark--en"]` only matches
 * dark frames (proposals keep their source frame's id). Every declaration is `!important`.
 *   - A theme gets only its own overrides: nothing leaks into the other theme and no captured value is
 *     re-asserted — which also makes projects whose dark mode is a media query (both themes on :root)
 *     work.
 *   - A token whose captured declaration sits on a lower selector (next/font declares --font-x on a
 *     <body> class) is also overridden on that selector inside the scope; a normal declaration lower
 *     in the tree would otherwise beat the inherited !important one.
 *   - Tokens added by the set are declared in the themes they list.
 *   - No comment with the set name: renaming a set must not change the CSS (render cache keys).
 */
import type { TokenEntry, TokenSet, TokensFile } from "../../shared/types"

export interface ThemeSel {
  id: string
  selector: string
}

const BASE_SELECTORS = new Set([":root", "html", ":root, :host", ":host, :root"])

/** Themes in cascade order: base selectors first, then the given order. */
export function themeOrder(themes: Record<string, { selector: string }>, ids?: string[]): ThemeSel[] {
  const order = (ids && ids.length ? ids : Object.keys(themes)).filter((id) => themes[id])
  const list = order.map((id) => ({ id, selector: themes[id].selector || ":root" }))
  return [...list.filter((t) => BASE_SELECTORS.has(t.selector.trim())), ...list.filter((t) => !BASE_SELECTORS.has(t.selector.trim()))]
}

/**
 * Keeps a user-typed value inside its declaration: no `;`, `{`, `}` outside strings, quotes and
 * brackets balanced, no `!important`. Everything else (strings, url(), data: URIs) passes untouched.
 */
export function sanitizeValue(v: string): string {
  const src = v.replace(/!\s*important\s*$/i, "").replace(/[\r\n]+/g, " ")
  let out = ""
  let quote: string | null = null
  const stack: string[] = []
  for (let i = 0; i < src.length; i++) {
    const c = src[i]
    if (quote) {
      if (c === "\\" && i + 1 < src.length) {
        out += c + src[++i]
        continue
      }
      if (c === quote) quote = null
      out += c
      continue
    }
    if (c === '"' || c === "'") quote = c
    else if (c === ";" || c === "{" || c === "}") break
    else if (c === "(" || c === "[") stack.push(c === "(" ? ")" : "]")
    else if (c === ")" || c === "]") {
      if (stack[stack.length - 1] !== c) continue // stray closer
      stack.pop()
    }
    out += c
  }
  if (quote) out += quote
  while (stack.length) out += stack.pop()
  return out.trim()
}

/** "@supports (color: lab(0% 0 0)) :root" → ":root" (tokens.json prefixes the at-rule conditions). */
export function bareSelector(selector: string): string {
  let s = selector.trim()
  while (s.startsWith("@")) {
    let i = s.search(/\s/)
    if (i < 0) return ""
    // the condition: (…) groups, joined by and/or/not, media types and layer/container names
    for (;;) {
      while (i < s.length && /\s/.test(s[i])) i++
      if (s[i] === "(") {
        let depth = 0
        for (; i < s.length; i++) {
          if (s[i] === "(") depth++
          else if (s[i] === ")" && --depth === 0) {
            i++
            break
          }
        }
        continue
      }
      const word = /^(?:and|or|not|only|screen|print|all)\b/i.exec(s.slice(i))
      if (word) {
        i += word[0].length
        continue
      }
      break
    }
    s = s.slice(i).trim()
  }
  return s
}

/** The frames of one theme: `html[data-loupe-frame$="--<theme>--<locale>"]` per locale. */
export function themeScope(theme: string, locales?: string[]): string[] {
  const safe = (x: string) => x.replace(/["\\]/g, "")
  if (locales?.length) return locales.map((l) => `html[data-loupe-frame$="--${safe(theme)}--${safe(l)}"]`)
  return [`html[data-loupe-frame*="--${safe(theme)}--"]`]
}

const ROOT_PART = /^(?::root|html|:host)\b|^:where\(\s*(?::root|html)\b|^:is\(\s*(?::root|html)\b/i

const byNameCache = new WeakMap<TokensFile, Map<string, TokenEntry>>()
export function tokenMap(tokens: TokensFile): Map<string, TokenEntry> {
  let m = byNameCache.get(tokens)
  if (!m) {
    m = new Map(tokens.tokens.map((t) => [t.name, t]))
    byNameCache.set(tokens, m)
  }
  return m
}

/** Names the set changes or adds, in any theme. */
export function setTouched(set: TokenSet): { overridden: string[]; added: string[] } {
  const o = new Set<string>()
  const a = new Set<string>()
  for (const th of Object.keys(set.overrides ?? {})) for (const n of Object.keys(set.overrides[th] ?? {})) o.add(n)
  for (const th of Object.keys(set.added ?? {})) for (const n of Object.keys(set.added?.[th] ?? {})) a.add(n)
  return { overridden: [...o].sort(), added: [...a].filter((n) => !o.has(n)).sort() }
}

/**
 * CSS of a token set for every frame (see the header). `locales` = the manifest's locale ids (the
 * theme scope matches the frame id's `--<theme>--<locale>` suffix exactly).
 */
export function buildOverrideCss(
  set: TokenSet | null | undefined,
  tokens: TokensFile | null | undefined,
  themes: Record<string, { selector: string }> | null | undefined,
  locales?: string[],
): string {
  if (!set || !themes) return ""
  const order = themeOrder(themes, tokens?.themes)
  const map = tokens ? tokenMap(tokens) : new Map<string, TokenEntry>()
  const { overridden, added } = setTouched(set)
  if (!overridden.length && !added.length) return ""
  const blocks: string[] = []
  for (const th of order) {
    const scope = themeScope(th.id, locales)
    const decls: string[] = []
    /** lower selector (inside the scope) → its declarations */
    const lower = new Map<string, string[]>()
    const put = (name: string, value: string) => {
      const v = sanitizeValue(value)
      if (!v) return
      const decl = `${name}: ${v} !important;`
      decls.push(decl)
      const cap = map.get(name)?.values[th.id]
      if (!cap) return
      for (const part of splitSelectorList(bareSelector(cap.selector))) {
        if (!part || ROOT_PART.test(part) || part === th.selector.trim()) continue
        const sel = scope.map((s) => `${s} ${part}`).join(",\n")
        const list = lower.get(sel) ?? []
        list.push(decl)
        lower.set(sel, list)
      }
    }
    for (const name of overridden) {
      const own = set.overrides[th.id]?.[name]
      if (own != null && own.trim() !== "") put(name, own)
      // a stale override (token no longer captured): an added value for this theme still applies
      else if (!map.has(name) && set.added?.[th.id]?.[name]) put(name, set.added[th.id][name])
    }
    for (const name of added) {
      const v = set.added?.[th.id]?.[name]
      if (v != null && v.trim() !== "") put(name, v)
    }
    if (decls.length) blocks.push(`${scope.join(",\n")} {\n  ${decls.join("\n  ")}\n}`)
    for (const [sel, list] of lower) blocks.push(`${sel} {\n  ${list.join("\n  ")}\n}`)
  }
  return blocks.length ? `${blocks.join("\n")}\n` : ""
}

/** "a, b:is(c, d)" → ["a", "b:is(c, d)"] */
function splitSelectorList(s: string): string[] {
  const out: string[] = []
  let depth = 0
  let last = 0
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (c === "\\") {
      i++
      continue
    }
    if (c === "(" || c === "[") depth++
    else if (c === ")" || c === "]") depth--
    else if (c === "," && depth === 0) {
      out.push(s.slice(last, i).trim())
      last = i + 1
    }
  }
  out.push(s.slice(last).trim())
  return out.filter(Boolean)
}

// ── value resolution ─────────────────────────────────────────────────────────────────────────────

/** The value a theme declares for a token under a set: override → added → captured declaration. */
export function declaredValue(name: string, theme: string, tokens: TokensFile | null, set: TokenSet | null): string | undefined {
  const o = set?.overrides?.[theme]?.[name]
  if (o != null && o !== "") return o
  const a = set?.added?.[theme]?.[name]
  if (a != null && a !== "") return a
  return tokens ? tokenMap(tokens).get(name)?.values[theme]?.declared : undefined
}

export function isOverridden(name: string, theme: string, set: TokenSet | null): boolean {
  const o = set?.overrides?.[theme]?.[name]
  const a = set?.added?.[theme]?.[name]
  return (o != null && o !== "") || (a != null && a !== "")
}

/** var(--x) / var(--x, fallback) references in a value (names only, in order, unique). */
export function varRefs(value: string): string[] {
  const out: string[] = []
  const re = /var\(\s*(--[A-Za-z0-9_\-\\]+)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(value))) if (!out.includes(m[1])) out.push(m[1])
  return out
}

/** Find the matching close paren of the "(" at index i. */
function closeParen(s: string, i: number): number {
  let depth = 0
  for (let k = i; k < s.length; k++) {
    const c = s[k]
    if (c === "(") depth++
    else if (c === ")") {
      depth--
      if (depth === 0) return k
    }
  }
  return -1
}

export interface Resolved {
  /** fully substituted text (or the captured resolved value) */
  value: string
  /** an override of the set was used somewhere in the chain */
  changed: boolean
  /** first token of the chain, e.g. --foreground → [--gray-900] */
  chain: string[]
}

/**
 * Resolve a token for a theme under a set by substituting var() references through the token list
 * (string level, no DOM). When no override is involved, the captured `resolved` value is returned
 * (exactly what the browser computed at capture time).
 */
export function resolveToken(name: string, theme: string, tokens: TokensFile | null, set: TokenSet | null): Resolved {
  const map = tokens ? tokenMap(tokens) : new Map<string, TokenEntry>()
  const chain: string[] = []
  let changed = false
  const seen = new Set<string>()

  const subst = (value: string, depth: number): string => {
    if (depth > 12 || !value.includes("var(")) return value
    let out = ""
    let i = 0
    for (;;) {
      const at = value.indexOf("var(", i)
      if (at < 0) break
      out += value.slice(i, at)
      const end = closeParen(value, at + 3)
      if (end < 0) {
        out += value.slice(at)
        i = value.length
        break
      }
      const inner = value.slice(at + 4, end)
      const comma = inner.indexOf(",")
      const ref = (comma >= 0 ? inner.slice(0, comma) : inner).trim()
      const fallback = comma >= 0 ? inner.slice(comma + 1).trim() : undefined
      let rep: string | undefined
      if (!seen.has(ref)) {
        seen.add(ref)
        const d = declaredValue(ref, theme, tokens, set)
        if (d != null) {
          if (isOverridden(ref, theme, set)) changed = true
          if (chain.length < 6) chain.push(ref)
          rep = subst(d, depth + 1)
        }
        seen.delete(ref)
      }
      if (rep == null) rep = fallback != null ? subst(fallback, depth + 1) : value.slice(at, end + 1)
      out += rep
      i = end + 1
    }
    return out + value.slice(i)
  }

  const own = declaredValue(name, theme, tokens, set)
  if (own == null) return { value: "", changed: false, chain }
  if (isOverridden(name, theme, set)) changed = true
  seen.add(name)
  const value = subst(own, 0)
  if (!changed) {
    const cap = map.get(name)?.values[theme]
    if (cap?.resolved) return { value: cap.resolved, changed, chain }
  }
  return { value: value.trim(), changed, chain }
}

// ── semantic contrast pairs ──────────────────────────────────────────────────────────────────────

export interface ContrastPair {
  fg: string
  bg: string
}

/** foreground/background, muted-foreground/background and every --X-foreground with its --X. */
export function contrastPairs(tokens: TokensFile | null, extraNames: string[] = []): ContrastPair[] {
  if (!tokens) return []
  const names = new Set([...tokens.tokens.filter((t) => t.category === "color").map((t) => t.name), ...extraNames])
  const out: ContrastPair[] = []
  const push = (fg: string, bg: string) => {
    if (names.has(fg) && names.has(bg) && !out.some((p) => p.fg === fg && p.bg === bg)) out.push({ fg, bg })
  }
  push("--foreground", "--background")
  push("--muted-foreground", "--background")
  for (const n of [...names].sort()) {
    const m = /^(--.+)-foreground$/.exec(n)
    if (m) push(n, m[1])
  }
  // prefixed design systems: --ds-foreground / --ds-background, --x-fg / --x-bg
  for (const n of [...names].sort()) {
    const m = /^(--.*?)(?:foreground|fg)$/.exec(n)
    if (!m) continue
    for (const bg of [`${m[1]}background`, `${m[1]}bg`]) push(n, bg)
  }
  return out
}

/** The token a color token is usually read against (editor's contrast preview). */
export function counterpart(name: string, tokens: TokensFile | null): { name: string; role: "fg" | "bg" } | null {
  if (!tokens) return null
  const has = (n: string) => tokenMap(tokens).has(n)
  if (name === "--foreground" && has("--background")) return { name: "--background", role: "bg" }
  if (name === "--background" && has("--foreground")) return { name: "--foreground", role: "fg" }
  const m = /^(--.+)-foreground$/.exec(name)
  if (m && has(m[1])) return { name: m[1], role: "bg" }
  if (has(`${name}-foreground`)) return { name: `${name}-foreground`, role: "fg" }
  if (has("--background") && name !== "--background") return { name: "--background", role: "bg" }
  return null
}
