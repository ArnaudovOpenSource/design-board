/**
 * Token export for `GET /__loupe/api/export/tokens?set=<id>&format=css|json|dtcg`.
 *   css   one block per theme selector: every captured token where that theme declares it, with
 *         the set's overrides applied and its added tokens appended (a paste-ready theme file)
 *   json  { theme: { "--name": value } } — every token, effective declared value per theme
 *   dtcg  W3C Design Tokens: { group: { token: { $type, $value } } }, the base theme as $value and
 *         the other themes under $extensions.modes; var() aliases become {group.token} references
 */
import type { BoardDoc, TokenEntry, TokenSet, TokensFile } from "../shared/types"
import { normalizeColor, parseColor } from "../shared/color"
import { declaredValue, sanitizeValue, themeOrder, tokenMap } from "../app/lib/overrides"

type Format = "css" | "json" | "dtcg"
type ThemeSel = { id: string; selector: string }

export function exportTokens(tokens: TokensFile, board: BoardDoc, setId: string | null, format: Format, themeSelectors: Record<string, string>): string {
  const set = setId ? (board.tokenSets.find((s) => s.id === setId) ?? null) : null
  const themes: Record<string, { selector: string }> = {}
  const ids = tokens.themes.length ? tokens.themes : Object.keys(themeSelectors)
  for (const id of ids) themes[id] = { selector: themeSelectors[id] ?? (id === ids[0] ? ":root" : `.${id}`) }
  const order = themeOrder(themes, ids)
  const added = addedTokens(set)
  switch (format) {
    case "json":
      return JSON.stringify(toJson(tokens, set, order, added), null, 2) + "\n"
    case "dtcg":
      return JSON.stringify(toDtcg(tokens, set, order, added), null, 2) + "\n"
    default:
      return toCss(tokens, set, order, added)
  }
}

/** Names added by the set (not captured), in first-seen order. */
function addedTokens(set: TokenSet | null): string[] {
  const out: string[] = []
  for (const th of Object.keys(set?.added ?? {})) for (const n of Object.keys(set?.added?.[th] ?? {})) if (!out.includes(n)) out.push(n)
  return out
}

function value(name: string, theme: string, tokens: TokensFile, set: TokenSet | null): string | undefined {
  const v = declaredValue(name, theme, tokens, set)
  return v == null ? undefined : sanitizeValue(v)
}

const changedIn = (set: TokenSet | null, theme: string, name: string) => {
  const v = set?.overrides?.[theme]?.[name]
  return v != null && v !== ""
}

function header(set: TokenSet | null): string {
  const what = set ? `Token set "${set.name.replace(/\*\//g, "")}"` : "Captured tokens"
  return `/* ${what} — exported by Design Board ${new Date().toISOString().slice(0, 10)} */`
}

// ── css ──────────────────────────────────────────────────────────────────────────────────────────

function toCss(tokens: TokensFile, set: TokenSet | null, order: ThemeSel[], added: string[]): string {
  const base = order[0]
  const out: string[] = [header(set)]
  for (const th of order) {
    const lines: string[] = []
    let group = ""
    for (const t of tokens.tokens) {
      const v = value(t.name, th.id, tokens, set)
      if (v == null) continue
      if (base && th.id !== base.id) {
        // a non-base theme only lists what it declares itself, what the set changes, or what differs
        const own = t.values[th.id]
        const declaredHere = !!own && own.selector.trim() === th.selector.trim()
        const differs = v !== value(t.name, base.id, tokens, set)
        if (!declaredHere && !changedIn(set, th.id, t.name) && !differs) continue
      }
      if (t.group !== group) {
        if (lines.length) lines.push("")
        lines.push(`  /* ${t.group} */`)
        group = t.group
      }
      lines.push(`  ${t.name}: ${v};${changedIn(set, th.id, t.name) ? " /* changed */" : ""}`)
    }
    const add = added.filter((n) => set?.added?.[th.id]?.[n] != null)
    if (add.length) {
      if (lines.length) lines.push("")
      lines.push("  /* added */")
      for (const n of add) lines.push(`  ${n}: ${sanitizeValue(set!.added![th.id][n])};`)
    }
    if (lines.length) out.push(`${th.selector} {\n${lines.join("\n")}\n}`)
  }
  return out.join("\n\n") + "\n"
}

// ── json ─────────────────────────────────────────────────────────────────────────────────────────

function toJson(tokens: TokensFile, set: TokenSet | null, order: ThemeSel[], added: string[]): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {}
  for (const th of order) {
    const m: Record<string, string> = {}
    for (const t of tokens.tokens) {
      const v = value(t.name, th.id, tokens, set)
      if (v != null) m[t.name] = v
    }
    for (const n of added) {
      const v = set?.added?.[th.id]?.[n]
      if (v != null) m[n] = sanitizeValue(v)
    }
    out[th.id] = m
  }
  return out
}

// ── dtcg ─────────────────────────────────────────────────────────────────────────────────────────

type Dtcg = Record<string, unknown>

/** DTCG names may not contain ".", "{", "}" or start with "$". */
const key = (s: string) => s.replace(/^--/, "").replace(/[.{}]/g, "-").replace(/^\$/, "_") || "token"

function dtcgType(t: TokenEntry | undefined, v: string): string | undefined {
  const cat = t?.category ?? (parseColor(v) ? "color" : undefined)
  switch (cat) {
    case "color":
      return "color"
    case "shadow":
      return "shadow"
    case "radius":
    case "size":
      return "dimension"
    case "font":
      return "fontFamily"
    case "number":
      return "number"
    default:
      return undefined
  }
}

/** Split on a separator (or any whitespace for " ") outside parentheses and quotes. */
function splitTop(s: string, sep: string): string[] {
  const out: string[] = []
  let depth = 0
  let quote = ""
  let cur = ""
  for (const c of s) {
    if (quote) {
      cur += c
      if (c === quote) quote = ""
      continue
    }
    if (c === '"' || c === "'") quote = c
    else if (c === "(") depth++
    else if (c === ")") depth--
    if (depth === 0 && (sep === " " ? /\s/.test(c) : c === sep)) {
      if (cur.trim()) out.push(cur.trim())
      cur = ""
      continue
    }
    cur += c
  }
  if (cur.trim()) out.push(cur.trim())
  return out
}

function dimension(v: string): string {
  const s = v.trim()
  return /^-?\d*\.?\d+$/.test(s) ? `${parseFloat(s)}px` : s
}

/** "0 1px 2px rgb(…)" → DTCG shadow object(s); anything with var()/calc() stays CSS text. */
function shadowValue(v: string): unknown {
  if (v.trim() === "none") return v
  const parsed: Record<string, unknown>[] = []
  for (const layer of splitTop(v, ",")) {
    let inset = false
    let color: string | undefined
    const lengths: string[] = []
    for (const p of splitTop(layer, " ")) {
      if (p === "inset") inset = true
      else if (/^-?\d*\.?\d+(px|rem|em)?$/.test(p)) lengths.push(p)
      else if (parseColor(p)) color = normalizeColor(p) ?? p
      else return v
    }
    if (lengths.length < 2) return v
    parsed.push({
      color: color ?? "#000000",
      offsetX: dimension(lengths[0]),
      offsetY: dimension(lengths[1]),
      blur: dimension(lengths[2] ?? "0"),
      spread: dimension(lengths[3] ?? "0"),
      ...(inset ? { inset: true } : {}),
    })
  }
  return parsed.length === 1 ? parsed[0] : parsed
}

function toDtcg(tokens: TokensFile, set: TokenSet | null, order: ThemeSel[], added: string[]): Dtcg {
  const map = tokenMap(tokens)
  const groupOf = (name: string) => key(map.get(name)?.group ?? "added")
  const alias = (v: string): string | null => {
    const m = /^var\(\s*(--[A-Za-z0-9_-]+)\s*\)$/.exec(v.trim())
    if (!m || (!map.has(m[1]) && !added.includes(m[1]))) return null
    return `{${groupOf(m[1])}.${key(m[1])}}`
  }
  const convert = (v: string, type: string | undefined): { value: unknown; css?: string } => {
    const a = alias(v)
    if (a) return { value: a }
    switch (type) {
      case "color": {
        const hex = normalizeColor(v)
        if (!hex) return { value: v }
        return hex === v.trim().toLowerCase() ? { value: hex } : { value: hex, css: v }
      }
      case "dimension":
        return { value: dimension(v) }
      case "shadow":
        return { value: shadowValue(v) }
      case "fontFamily":
        return { value: splitTop(v, ",").map((f) => f.replace(/^["']|["']$/g, "")) }
      case "number": {
        const n = Number(v.trim())
        return { value: Number.isFinite(n) && v.trim() !== "" ? n : v }
      }
      default:
        return { value: v }
    }
  }

  const base = order[0]?.id
  const root: Dtcg = {
    $description: `${set ? `Token set "${set.name}"` : "Captured tokens"} — exported by Design Board ${new Date().toISOString().slice(0, 10)}. Base mode "${base}"; other themes under $extensions.modes.`,
  }
  const names = [...tokens.tokens.map((t) => t.name), ...added.filter((n) => !map.has(n))]
  for (const name of names) {
    const t = map.get(name)
    const mainTheme = order.find((th) => value(name, th.id, tokens, set) != null)?.id
    if (!mainTheme) continue
    const main = value(name, mainTheme, tokens, set)!
    const type = dtcgType(t, main)
    const conv = convert(main, type)
    const entry: Dtcg = {}
    if (type) entry.$type = type
    entry.$value = conv.value
    const ext: Dtcg = {}
    const modes: Dtcg = {}
    for (const th of order) {
      if (th.id === mainTheme) continue
      const v = value(name, th.id, tokens, set)
      if (v == null || v === main) continue
      modes[th.id] = convert(v, type).value
    }
    if (Object.keys(modes).length) ext.modes = modes
    const loupe: Dtcg = {}
    if (conv.css) loupe.css = conv.css
    if (!t) loupe.added = true
    else if (order.some((th) => changedIn(set, th.id, name))) loupe.changed = true
    if (Object.keys(loupe).length) ext["dev.loupe"] = loupe
    if (Object.keys(ext).length) entry.$extensions = ext
    const group = (root[groupOf(name)] ??= {}) as Dtcg
    group[key(name)] = entry
  }
  return root
}
