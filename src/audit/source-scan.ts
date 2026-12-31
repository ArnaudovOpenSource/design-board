/**
 * Static source audit: hard-coded colors, arbitrary Tailwind values, inline styles and !important in
 * the project's source (config.audit.sourceGlobs minus ignoreGlobs, under projectRoot).
 *
 * TS/TSX/JS: line scan with comments stripped (block comments tracked across lines, `//` to the end
 * of the line outside strings); comment-only lines are skipped. Class-like tokens with an arbitrary
 * value (`bg-[#fff]`, `text-[13px]`, `p-[3px]`, `bg-(--x)`) are categorized first and masked, so a hex
 * inside an arbitrary class counts once (as arbitrary-color), not twice.
 * CSS: parsed with postcss — custom-property declarations are token definitions, not findings; every
 * other declaration's value is checked, `!important` flagged, and `@apply` params scanned as classes.
 */
import { readFile } from "node:fs/promises"
import { extname, join } from "node:path"
import postcss from "postcss"
import { glob } from "tinyglobby"
import type { ResolvedConfig, SourceAudit, SourceFinding, SourceRule } from "../shared/types"

const log = (msg: string) => console.log(`[audit] ${msg}`)

export const MAX_SOURCE_FINDINGS = 2000

/** Most relevant first: what the findings list is ordered (and capped) by. */
export const RULE_ORDER: SourceRule[] = [
  "hex-literal",
  "rgb-literal",
  "hsl-literal",
  "oklch-literal",
  "arbitrary-color",
  "arbitrary-text-size",
  "arbitrary-radius",
  "arbitrary-spacing",
  "inline-style",
  "important",
  "arbitrary-other",
]

const DEFAULT_GLOBS = ["**/*.{tsx,jsx,ts,js,mjs,css}"]
const ALWAYS_IGNORE = ["**/node_modules/**", "**/.next/**", "**/dist/**", "**/build/**", "**/out/**", "**/.loupe/**", "**/coverage/**", "**/*.d.ts", "**/*.min.*"]

interface Hit {
  rule: SourceRule
  line: number
  text: string
}

// ── literal rules ────────────────────────────────────────────────────────────

const HEX_RE = /(^|[\s"'`(,:=\[{])#([0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})(?![0-9A-Za-z_-])/g
/** Hex-looking strings that are anchors/ids, not colors: href="#add", to="#bad" */
const ANCHOR_BEFORE = /(href|to|id|htmlFor|hash|anchor|target)\s*[=:]\s*\{?\s*["'`]$/i
const LITERAL_RULES: [SourceRule, RegExp][] = [
  ["rgb-literal", /\brgba?\(\s*[-\d.]/gi],
  ["hsl-literal", /\bhsla?\(\s*[-\d.]/gi],
  ["oklch-literal", /\bokl(?:ch|ab)\(\s*[-\d.]/gi],
]

function literalHits(text: string, line: number, original: string, hits: Hit[]): void {
  for (const m of text.matchAll(HEX_RE)) {
    const at = (m.index ?? 0) + m[1].length
    if (ANCHOR_BEFORE.test(text.slice(Math.max(0, at - 24), at))) continue
    hits.push({ rule: "hex-literal", line, text: original })
  }
  for (const [rule, re] of LITERAL_RULES) for (const _ of text.matchAll(re)) hits.push({ rule, line, text: original })
}

// ── arbitrary Tailwind values ────────────────────────────────────────────────

const COLOR_UTILS = /^(bg|text|border(-[xytrblse])?|outline|ring|ring-offset|fill|stroke|from|via|to|decoration|accent|caret|divide|placeholder|shadow|inset-shadow|drop-shadow|text-shadow)$/
const SHADOW_UTILS = /^(shadow|inset-shadow|drop-shadow|text-shadow)$/
const SPACING_UTILS = /^(p|px|py|pt|pr|pb|pl|ps|pe|m|mx|my|mt|mr|mb|ml|ms|me|gap|gap-x|gap-y|space-x|space-y)$/
const RADIUS_UTILS = /^rounded(-(t|r|b|l|tl|tr|br|bl|s|e|ss|se|es|ee))?$/
const COLOR_LITERAL = /^(#[0-9a-f]{3,8}|(rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix)\(.*\)|transparent|currentcolor|black|white)$/i
const LENGTH_VALUE = /^(-?(\d*\.?\d+)(px|rem|em|%|vh|vw|dvh|svh|lvh|ch|ex|lh|pt)?|(calc|min|max|clamp)\(.*\))$/i
const UTILITY = /^(-?)([a-z][a-z0-9]*(?:-[a-z0-9]+)*?)-(?:\[(.+)\]|\(((?:[a-z-]+:)?--[A-Za-z0-9_-]+)\))(\/[\w.%\[\]-]+)?$/
const SINGLE_WORD_UTILS = /^(hidden|block|inline|flex|grid|contents|table|underline|truncate|italic|uppercase|lowercase|capitalize|absolute|relative|fixed|sticky|static|visible|invisible|border|rounded|shadow|outline|ring|grow|shrink|container|antialiased|transform|transition|filter|blur|resize)$/

function categorizeArbitrary(name: string, raw: string): SourceRule {
  const hint = /^([a-z-]+):(.+)$/i.exec(raw)
  const type = hint && !/^(var|calc)$/i.test(hint[1]) ? hint[1].toLowerCase() : null
  const v = (hint && type ? hint[2] : raw).replace(/_/g, " ").trim()
  const isVar = /^var\(/i.test(v) || /^--/.test(v)
  const isColor = type === "color" || COLOR_LITERAL.test(v)
  const isLength = type === "length" || type === "percentage" || type === "absolute-size" || type === "relative-size" || (!type && LENGTH_VALUE.test(v))
  if (name === "text") {
    if (isColor || (isVar && !type)) return "arbitrary-color"
    if (isLength) return "arbitrary-text-size"
    return "arbitrary-other"
  }
  if (COLOR_UTILS.test(name)) {
    if (isColor) return "arbitrary-color"
    if (isVar && !type && !SHADOW_UTILS.test(name)) return "arbitrary-color"
  }
  if (RADIUS_UTILS.test(name)) return "arbitrary-radius"
  if (SPACING_UTILS.test(name)) return "arbitrary-spacing"
  return "arbitrary-other"
}

/** Split a class token at variant colons that are not inside [] or (). */
function splitVariants(tok: string): string[] {
  const out: string[] = []
  let depth = 0
  let cur = ""
  for (const ch of tok) {
    if (ch === "[" || ch === "(") depth++
    else if (ch === "]" || ch === ")") depth = Math.max(0, depth - 1)
    if (ch === ":" && depth === 0) {
      out.push(cur)
      cur = ""
    } else cur += ch
  }
  out.push(cur)
  return out
}

interface ClassTok {
  tok: string
  start: number
  end: number
}

/** Class-like tokens of a line: whitespace/quote/brace delimited, brackets kept whole. */
function classTokens(line: string): ClassTok[] {
  const out: ClassTok[] = []
  let cur = ""
  let start = 0
  let depth = 0
  const flush = (end: number) => {
    if (cur) out.push({ tok: cur, start, end })
    cur = ""
    depth = 0
  }
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (/\s/.test(ch)) {
      flush(i)
      continue
    }
    if (depth > 0) {
      cur += ch
      if (ch === "[" || ch === "(") depth++
      else if (ch === "]" || ch === ")") depth--
      continue
    }
    if (/["'`{}(),;]/.test(ch) && !(ch === "(" && cur.endsWith("-"))) {
      flush(i)
      continue
    }
    if (!cur) start = i
    cur += ch
    if (ch === "[" || ch === "(") depth++
  }
  flush(line.length)
  return out
}

/** Odd number of unescaped quotes before `pos` → inside a string literal (single-line heuristic). */
function inString(line: string, pos: number): boolean {
  let d = 0
  let s = 0
  let b = 0
  for (let i = 0; i < pos; i++) {
    const ch = line[i]
    if (ch === "\\") {
      i++
      continue
    }
    if (ch === '"' && !s && !b) d ^= 1
    else if (ch === "'" && !d && !b) s ^= 1
    else if (ch === "`" && !d && !s) b ^= 1
  }
  return !!(d || s || b)
}

/**
 * Arbitrary-value and important findings in class-like tokens; returns the line with those tokens
 * masked. `allClasses`: every token is a class (CSS @apply) — otherwise `!` tokens only count inside
 * strings or behind a variant, since "!x" in code is a JS negation and "x!" a TS non-null assertion.
 */
function classHits(text: string, line: number, original: string, hits: Hit[], allClasses: boolean): string {
  let masked = text
  for (const t of classTokens(text)) {
    if (!/[\[!(]/.test(t.tok)) continue
    const parts = splitVariants(t.tok)
    const hasVariant = parts.length > 1
    let util = parts[parts.length - 1]
    let important = false
    if (util.startsWith("!")) {
      important = true
      util = util.slice(1)
    }
    if (util.endsWith("!")) {
      important = true
      util = util.slice(0, -1)
    }
    let arbitrary: SourceRule | null = null
    const m = UTILITY.exec(util)
    // v4 shorthand bg-(--x) / text-(length:--x) = bg-[var(--x)] / text-[length:var(--x)]
    if (m) arbitrary = categorizeArbitrary(m[2], m[3] ?? m[4].replace(/(--[A-Za-z0-9_-]+)$/, "var($1)"))
    else if (/^\[[a-z-]+:[^\]]+\]$/i.test(util) || /^\[--[\w-]+:[^\]]+\]$/.test(util)) arbitrary = "arbitrary-other" // arbitrary property
    const quoted = allClasses || inString(text, t.start)
    if (arbitrary) {
      hits.push({ rule: arbitrary, line, text: original })
      // an arbitrary color is already a color finding: hide it from the literal rules; other values
      // (shadows, gradients) keep their colors visible to them, with "_" read as the space it stands for
      const span = arbitrary === "arbitrary-color" ? " ".repeat(t.end - t.start) : masked.slice(t.start, t.end).replace(/_/g, " ")
      masked = masked.slice(0, t.start) + span + masked.slice(t.end)
    }
    if (important) {
      const utilLike = !!m || /^-?[a-z][a-z0-9]*(-[a-z0-9.\/\[\]%]+)+$/i.test(util) || SINGLE_WORD_UTILS.test(util)
      const prefix = t.tok.startsWith("!") || (hasVariant && parts[parts.length - 1].startsWith("!"))
      if (utilLike && (quoted || (prefix && hasVariant))) hits.push({ rule: "important", line, text: original })
    }
  }
  return masked
}

// ── comments ─────────────────────────────────────────────────────────────────

/** Strip comments from one line; `state.block` carries an open block comment to the next line. */
function stripComments(line: string, state: { block: boolean }): string {
  let out = ""
  let quote: string | null = null
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (state.block) {
      const end = line.indexOf("*/", i)
      if (end < 0) return out
      state.block = false
      i = end + 1
      continue
    }
    if (quote) {
      out += ch
      if (ch === "\\" && i + 1 < line.length) out += line[++i]
      else if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch
      out += ch
      continue
    }
    if (ch === "/" && line[i + 1] === "*") {
      state.block = true
      i++
      continue
    }
    if (ch === "/" && line[i + 1] === "/" && line[i - 1] !== ":") break
    out += ch
  }
  return out
}

// ── per file ─────────────────────────────────────────────────────────────────

const clip = (s: string) => {
  const t = s.trim().replace(/\s+/g, " ")
  return t.length > 200 ? t.slice(0, 199) + "…" : t
}

function scanScript(src: string, jsx: boolean): Hit[] {
  const hits: Hit[] = []
  const state = { block: false }
  const lines = src.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const code = stripComments(lines[i], state)
    if (!code.trim() || /^[\s{}()\[\],;]*$/.test(code)) continue // blank or comment-only
    const original = clip(lines[i])
    const ln = i + 1
    const masked = classHits(code, ln, original, hits, false)
    literalHits(masked, ln, original, hits)
    if (jsx) for (const _ of code.matchAll(/\bstyle=\{\s*\{/g)) hits.push({ rule: "inline-style", line: ln, text: original })
    for (const _ of code.matchAll(/!important\b/g)) hits.push({ rule: "important", line: ln, text: original })
  }
  return hits
}

function scanCss(src: string): Hit[] {
  const hits: Hit[] = []
  let root
  try {
    root = postcss.parse(src)
  } catch {
    return scanScript(src, false) // unparsable: fall back to the line scan
  }
  root.walk((node) => {
    if (node.type === "decl") {
      if (node.prop.startsWith("--")) return // token definition
      const line = node.source?.start?.line ?? 0
      const text = clip(`${node.prop}: ${node.value}${node.important ? " !important" : ""}`)
      literalHits(node.value, line, text, hits)
      if (node.important) hits.push({ rule: "important", line, text })
    } else if (node.type === "atrule" && node.name === "apply") {
      const line = node.source?.start?.line ?? 0
      const text = clip(`@apply ${node.params}`)
      classHits(node.params, line, text, hits, true)
      if (/!important\b/.test(node.params)) hits.push({ rule: "important", line, text })
    }
  })
  return hits
}

// ── public ───────────────────────────────────────────────────────────────────

export async function scanSource(config: ResolvedConfig): Promise<SourceAudit> {
  const t0 = Date.now()
  const root = config.projectRoot
  const globs = config.audit?.sourceGlobs?.length ? config.audit.sourceGlobs : DEFAULT_GLOBS
  const ignore = [...ALWAYS_IGNORE, ...(config.audit?.ignoreGlobs ?? [])]
  const files = (await glob(globs, { cwd: root, ignore, absolute: false, dot: false, onlyFiles: true })).map((f) => f.split("\\").join("/")).sort()

  const byRule: Partial<Record<SourceRule, number>> = {}
  const perFile = new Map<string, { count: number; byRule: Partial<Record<SourceRule, number>> }>()
  const findings = new Map<string, SourceFinding>()
  const queue = files.slice()
  const worker = async () => {
    for (;;) {
      const file = queue.shift()
      if (!file) return
      let src: string
      try {
        src = await readFile(join(root, file), "utf8")
      } catch {
        continue
      }
      const ext = extname(file).toLowerCase()
      const hits = ext === ".css" || ext === ".pcss" || ext === ".scss" ? scanCss(src) : scanScript(src, ext === ".tsx" || ext === ".jsx" || ext === ".js")
      if (!hits.length) continue
      const pf = { count: 0, byRule: {} as Partial<Record<SourceRule, number>> }
      for (const h of hits) {
        byRule[h.rule] = (byRule[h.rule] ?? 0) + 1
        pf.byRule[h.rule] = (pf.byRule[h.rule] ?? 0) + 1
        pf.count++
        const key = `${h.rule}\u0000${file}\u0000${h.line}`
        if (!findings.has(key)) findings.set(key, { rule: h.rule, file, line: h.line, text: h.text })
      }
      perFile.set(file, pf)
    }
  }
  await Promise.all(Array.from({ length: 8 }, worker))

  const topFiles = [...perFile]
    .map(([file, v]) => ({ file, count: v.count, byRule: v.byRule }))
    .sort((a, b) => b.count - a.count || (a.file < b.file ? -1 : 1))
    .slice(0, 40)

  const all = [...findings.values()]
  const capped = capFindings(all)
  const total = Object.values(byRule).reduce((a, b) => a + (b ?? 0), 0)
  log(
    `source: ${files.length} files, ${total} findings (${RULE_ORDER.filter((r) => byRule[r]).map((r) => `${r} ${byRule[r]}`).join(", ")})` +
      (capped.length < all.length ? `, listing ${capped.length} of ${all.length} lines` : "") +
      ` (${((Date.now() - t0) / 1000).toFixed(1)} s)`,
  )
  return { files: files.length, byRule, topFiles, findings: capped }
}

/**
 * Cap the list at MAX_SOURCE_FINDINGS, color rules first — but every rule keeps a fair share
 * (up to 150 lines each) so one noisy rule cannot hide the others.
 */
function capFindings(all: SourceFinding[]): SourceFinding[] {
  const rank = (r: SourceRule) => RULE_ORDER.indexOf(r)
  const sorted = all.sort((a, b) => rank(a.rule) - rank(b.rule) || (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line))
  if (sorted.length <= MAX_SOURCE_FINDINGS) return sorted
  const share = 150
  const taken = new Set<SourceFinding>()
  const perRule = new Map<SourceRule, number>()
  for (const f of sorted) {
    const n = perRule.get(f.rule) ?? 0
    if (n < share) {
      taken.add(f)
      perRule.set(f.rule, n + 1)
    }
  }
  for (const f of sorted) {
    if (taken.size >= MAX_SOURCE_FINDINGS) break
    taken.add(f)
  }
  return sorted.filter((f) => taken.has(f)).slice(0, MAX_SOURCE_FINDINGS)
}
