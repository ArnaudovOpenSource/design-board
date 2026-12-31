/**
 * Build tokens.json: every CSS custom property declared in the captured CSS, its declared value per
 * theme (theme.selector — ":root" / ".dark" …), its computed (resolved) value per theme, a category
 * and a group. Uses a probe page per theme (a frozen frame of that theme loaded in `browser`) to
 * resolve values with getComputedStyle.
 *
 * Sources: the CSS assets (and inline <style> blocks) referenced by the manifest's frames, read from
 * outDir — `@import`s of other assets followed — parsed with postcss, descending into
 * @layer/@media/@supports (and nested rules). Nothing is written: the caller writes tokens.json.
 */
import { existsSync } from "node:fs"
import { readdir, readFile } from "node:fs/promises"
import { join } from "node:path"
import postcss from "postcss"
import type { Container, Declaration } from "postcss"
import type { Browser } from "playwright"
import { normalizeColor, parseColor } from "../shared/color"
import { hashString } from "../shared/ids"
import type { FrameMeta, Manifest, ResolvedConfig, TokenCategory, TokenEntry, TokensFile } from "../shared/types"

export interface ExtractTokensInput {
  config: ResolvedConfig
  manifest: Manifest
  browser: Browser
  /** serves the data root; frames load from `${dataBaseURL}frames/<id>.html` */
  dataBaseURL: string
}

const log = (msg: string) => console.log(`[tokens] ${msg}`)

// ─────────────────────────────────────────────────────────────────────────────
// 1. CSS sources
// ─────────────────────────────────────────────────────────────────────────────

export interface CssSource {
  /** asset file name ("3f2a….css") or "inline:<hash>" */
  id: string
  css: string
}

const ASSET_RE = /\/__loupe\/data\/assets\/([A-Za-z0-9._-]+\.css)\b/
const LINK_RE = /<link\b[^>]*>/gi
const STYLE_RE = /<style\b([^>]*)>([\s\S]*?)<\/style>/gi
const IMPORT_RE = /@import\s+(?:url\(\s*)?["']?([^"')\s;]+)["']?\s*\)?[^;]*;/gi

/**
 * Every stylesheet the manifest's frames reference, in first-seen order (an @import-ed asset comes
 * right before the sheet importing it). Falls back to every assets/*.css when no frame can be read.
 */
export async function collectCssSources(outDir: string, manifest: Manifest | null): Promise<CssSource[]> {
  const assetsDir = join(outDir, "assets")
  const frames = manifest?.frames ?? []
  // read in parallel, merge in manifest order (cascade order and token order must not depend on timing)
  const perFrame: ({ assets: string[]; styles: string[] } | null)[] = new Array(frames.length).fill(null)
  let next = 0
  const worker = async () => {
    for (;;) {
      const i = next++
      if (i >= frames.length) return
      const f = frames[i]
      const file = join(outDir, f.html || `frames/${f.id}.html`)
      if (!existsSync(file)) continue
      // the whole document: components may render <style>/<link> inside <body> too
      let html: string
      try {
        html = await readFile(file, "utf8")
      } catch {
        continue
      }
      const found = { assets: [] as string[], styles: [] as string[] }
      for (const m of html.matchAll(LINK_RE)) {
        if (!/\brel\s*=\s*["']?stylesheet/i.test(m[0])) continue
        const a = ASSET_RE.exec(m[0])
        if (a) found.assets.push(a[1])
      }
      for (const m of html.matchAll(STYLE_RE)) {
        if (/\bid\s*=\s*["']?loupe-/i.test(m[1])) continue
        if (m[2].includes("--")) found.styles.push(m[2])
      }
      perFrame[i] = found
    }
  }
  await Promise.all(Array.from({ length: Math.min(8, Math.max(1, frames.length)) }, worker))

  const order: string[] = []
  const inline = new Map<string, string>()
  const seen = new Set<string>()
  let framesRead = 0
  for (const found of perFrame) {
    if (!found) continue
    framesRead++
    for (const a of found.assets) {
      if (seen.has(a)) continue
      seen.add(a)
      order.push(a)
    }
    for (const css of found.styles) {
      const id = `inline:${hashString(css)}`
      if (inline.has(id)) continue
      inline.set(id, css)
      order.push(id)
    }
  }

  if (!framesRead && existsSync(assetsDir)) {
    for (const f of (await readdir(assetsDir)).filter((n) => n.endsWith(".css")).sort()) order.push(f)
  }

  // read assets, following @imports of other assets (imported sheets cascade first)
  const out: CssSource[] = []
  const done = new Set<string>()
  const visit = async (id: string, depth: number): Promise<void> => {
    if (done.has(id) || depth > 8) return
    done.add(id)
    let css: string
    if (id.startsWith("inline:")) css = inline.get(id) ?? ""
    else {
      const file = join(assetsDir, id)
      if (!existsSync(file)) return
      css = await readFile(file, "utf8")
    }
    for (const m of css.matchAll(IMPORT_RE)) {
      const a = ASSET_RE.exec(m[1]) ?? /^([A-Za-z0-9._-]+\.css)$/.exec(m[1])
      if (a) await visit(a[1], depth + 1)
    }
    out.push({ id, css })
  }
  for (const id of order) await visit(id, 0)
  return out
}

// ─────────────────────────────────────────────────────────────────────────────
// 2. Declarations
// ─────────────────────────────────────────────────────────────────────────────

interface Decl {
  name: string
  /** as written, whitespace collapsed, without !important */
  value: string
  important: boolean
  /** the rule's selector list (nesting resolved) */
  selectors: string[]
  /** "@media …" / "@supports …" / "@container …" conditions, outer first */
  conds: string[]
  layered: boolean
  order: number
}

/** Tailwind internals and Design Board's own variables are not design tokens. */
const EXCLUDED = /^--(tw-|loupe-)/

const SKIP_ATRULES = /^(-[a-z]+-)?(keyframes|font-face|property|page|counter-style|font-feature-values|font-palette-values|starting-style|view-transition)$/i

const collapse = (s: string) => s.replace(/\s+/g, " ").trim()

/** Normalize a selector for comparisons: collapsed whitespace, double-quoted attribute values. */
export function normSelector(sel: string): string {
  return collapse(sel)
    .replace(/\s*([>+~])(?!=)\s*/g, " $1 ") // combinators — not the ~= / |= attribute operators
    .replace(/\[\s*([^\]=~|^$*\s]+)\s*([~|^$*]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\]\s]+))\s*\]/g, (_m, a, op, d, s, u) => `[${a}${op}"${d ?? s ?? u}"]`)
}

function combineNested(parents: string[], children: string[]): string[] {
  const out: string[] = []
  for (const p of parents) for (const c of children) out.push(c.includes("&") ? c.replace(/&/g, p) : `${p} ${c}`)
  return out
}

export function parseDeclarations(sources: CssSource[]): { decls: Decl[]; refs: Map<string, number> } {
  const decls: Decl[] = []
  const refs = new Map<string, number>()
  let order = 0
  for (const src of sources) {
    for (const m of src.css.matchAll(/var\(\s*(--[A-Za-z0-9_-]+)/g)) refs.set(m[1], (refs.get(m[1]) ?? 0) + 1)
    if (!src.css.includes("--")) continue
    let root
    try {
      root = postcss.parse(src.css, { from: undefined })
    } catch (e) {
      log(`skipping unparsable stylesheet ${src.id}: ${(e as Error).message.split("\n")[0]}`)
      continue
    }
    root.walkDecls((decl: Declaration) => {
      const name = decl.prop
      if (!name.startsWith("--") || EXCLUDED.test(name)) return
      const conds: string[] = []
      let layered = false
      let selectors: string[] | null = null
      let themeAtRule = false
      let node: Container | undefined = decl.parent as Container | undefined
      const ruleChain: string[][] = []
      while (node && node.type !== "root" && node.type !== "document") {
        if (node.type === "rule") {
          ruleChain.unshift((node as unknown as { selectors: string[] }).selectors)
        } else if (node.type === "atrule") {
          const at = node as unknown as { name: string; params: string }
          const n = at.name.toLowerCase()
          if (SKIP_ATRULES.test(n)) return
          if (n === "layer") layered = true
          else if (n === "theme") themeAtRule = true
          else if (n === "media" || n === "supports" || n === "container" || n === "scope" || n === "document") conds.unshift(`@${n} ${collapse(at.params)}`)
        }
        node = node.parent as Container | undefined
      }
      if (ruleChain.length) {
        selectors = ruleChain[0]
        for (let i = 1; i < ruleChain.length; i++) selectors = combineNested(selectors, ruleChain[i])
      } else if (themeAtRule) {
        selectors = [":root"] // uncompiled Tailwind source: @theme { --x: … }
      }
      if (!selectors) return
      decls.push({
        name,
        value: collapse(decl.value),
        important: !!decl.important,
        selectors: selectors.map(normSelector),
        conds,
        layered,
        order: order++,
      })
    })
  }
  return { decls, refs }
}

// ─────────────────────────────────────────────────────────────────────────────
// 3. Theme mapping
// ─────────────────────────────────────────────────────────────────────────────

interface ThemeMatch {
  id: string
  base: boolean
  forms: Set<string>
}

function themeForms(selector: string, base: boolean): Set<string> {
  const s = normSelector(selector)
  const forms = new Set<string>([s])
  if (base) for (const f of [":root", "html", ":host", "html:root", ":root:root", ":where(:root)", ":where(html)"]) forms.add(f)
  if (s !== ":root" && !s.startsWith(":root") && !s.startsWith("html")) {
    for (const f of [`:root${s}`, `html${s}`, `${s}:root`, `:host(${s})`, `:root:is(${s})`, `:root:where(${s})`, `html:is(${s})`, `:is(${s})`, `:where(${s})`]) forms.add(f)
  }
  return forms
}

export function buildThemeMatchers(config: ResolvedConfig): ThemeMatch[] {
  const ids = Object.keys(config.themes)
  const baseId = ids.find((id) => normSelector(config.themes[id].selector) === ":root") ?? ids[0]
  return ids.map((id) => ({ id, base: id === baseId, forms: themeForms(config.themes[id].selector, id === baseId) }))
}

/** Theme id a single selector declares tokens for, or null (scoped). */
export function themeOfSelector(sel: string, matchers: ThemeMatch[]): string | null {
  for (const m of matchers) if (!m.base && m.forms.has(sel)) return m.id
  for (const m of matchers) if (m.base && m.forms.has(sel)) return m.id
  // ":root:not(.dark)" style: the base theme minus the others
  const stripped = sel.replace(/:not\([^()]*\)/g, "")
  if (stripped !== sel) for (const m of matchers) if (m.base && m.forms.has(stripped)) return m.id
  return null
}

// ─────────────────────────────────────────────────────────────────────────────
// 4. Groups and categories
// ─────────────────────────────────────────────────────────────────────────────

const SEMANTIC = new Set([
  "background", "foreground", "card", "popover", "primary", "secondary", "muted", "accent", "destructive",
  "border", "input", "ring", "radius",
])

const TAILWIND_NS = /^--(color|font|text|radius|shadow|inset-shadow|drop-shadow|text-shadow|spacing|breakpoint|container|blur|perspective|aspect|ease|animate|default|font-weight|tracking|leading)(-|$)/

export function groupOf(name: string): string {
  const bare = name.replace(/^--/, "")
  const segs = bare.split("-").filter(Boolean)
  if (segs[0] === "fm") return segs.slice(0, 2).join("-") || "fm"
  if (bare === "sidebar" || bare.startsWith("sidebar-")) return "sidebar"
  if (bare.startsWith("chart")) return "chart"
  if (SEMANTIC.has(bare) || (bare.endsWith("-foreground") && SEMANTIC.has(bare.slice(0, -"-foreground".length)))) return "semantic"
  if (TAILWIND_NS.test(name)) return "tailwind"
  // first segment, trailing digits folded ("--gray1" … "--gray12" → "gray")
  return (segs[0] ?? "").replace(/(?<=[a-z])\d+$/i, "") || segs[0] || "other"
}

/** What the probe page found for one variable in one theme. */
interface Probe {
  /** var()-substituted value at :root (or <body> when the root has none) */
  v: string
  w: "root" | "body"
  /** computed `color` of a probe with color: var(--x) */
  color?: string
  /** value contains currentColor (a valid color, but context dependent) */
  cur?: 1
  /** computed box-shadow when the value is a valid box-shadow */
  shadow?: string
  /** computed border-top-left-radius when the value is a valid radius */
  radius?: string
  len?: 1
  num?: 1
  font?: 1
  /** declared in the root element's inline style */
  inl?: 1
  /** invalid at the root; resolved by re-declaring it inside <body> */
  ctx?: 1
}

const COLORISH = /#[0-9a-f]{3,8}\b|\b(rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix)\(|\b(black|white|transparent|currentcolor)\b/i
const LENGTH = /^-?(\d+\.?\d*|\.\d+)(px|rem|em|%|vw|vh|dvh|svh|lvh|vmin|vmax|ch|ex|lh|rlh|cqw|cqh|cqi|cqb|pt|pc|in|cm|mm|q)$/i
const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i
const FONT_STACK = /,\s*(["']?)(sans-serif|serif|monospace|system-ui|cursive|fantasy|ui-sans-serif|ui-serif|ui-monospace|ui-rounded|-apple-system|emoji|math)\1\s*(,|$)/i
const HSL_CHANNELS = /^(-?\d+\.?\d*)(deg)?\s+(\d+\.?\d*)%\s+(\d+\.?\d*)%$/

function looksLikeShadow(v: string): boolean {
  return v.split(/,(?![^(]*\))/).every((part) => {
    const lengths = part.match(/(^|\s)-?(\d+\.?\d*|\.\d+)(px|rem|em)?(?=\s|$)/g) ?? []
    return lengths.length >= 2 && COLORISH.test(part)
  })
}

/** Category from the probe result (preferred) or from the value text alone. */
export function categorize(name: string, value: string, p?: Probe): TokenCategory {
  const radiusName = /radius|rounded/i.test(name)
  const fontName = /font|family/i.test(name)
  if (p) {
    if (p.color !== undefined || p.cur || HSL_CHANNELS.test(p.v)) return "color"
    if (p.shadow && p.shadow !== "none" && COLORISH.test(p.v)) return "shadow"
    if (radiusName) return "radius"
    if (fontName || p.font || FONT_STACK.test(p.v)) return "font"
    if (p.num) return "number"
    if (p.len) return "size"
    return "other"
  }
  const v = value.trim()
  if (parseColor(v) || HSL_CHANNELS.test(v) || /^color-mix\(/i.test(v)) return "color"
  if (looksLikeShadow(v)) return "shadow"
  if (radiusName) return "radius"
  if (fontName || FONT_STACK.test(v)) return "font"
  if (NUMBER.test(v)) return "number"
  if (LENGTH.test(v) || /^(calc|min|max|clamp)\(.*\d(px|rem|em|%|vw|vh)/i.test(v)) return "size"
  const ev = evalCalc(v)
  if (ev) return ev.px ? "size" : "number"
  return "other"
}

// ─────────────────────────────────────────────────────────────────────────────
// 5. In-page resolution (plain JS source — never a TS function, see ARCHITECTURE "in-page code")
// ─────────────────────────────────────────────────────────────────────────────

const PROBE_SOURCE = String.raw`(function (arg) {
  var root = document.documentElement;
  var apply = arg.apply;
  if (apply) {
    (apply.removeClass || []).forEach(function (c) { root.classList.remove(c); });
    (apply.addClass || []).forEach(function (c) { root.classList.add(c); });
    (apply.removeAttr || []).forEach(function (a) { root.removeAttribute(a); });
    (apply.setAttr || []).forEach(function (p) { root.setAttribute(p[0], p[1]); });
  }
  var body = document.body || root;
  var cs = getComputedStyle(root);
  var bcs = getComputedStyle(body);
  var host = document.createElement('div');
  host.setAttribute('data-loupe-probe', '');
  host.style.cssText = 'position:absolute;left:-10000px;top:0;width:100px;height:100px;visibility:hidden;pointer-events:none;';
  body.appendChild(host);
  var probe = document.createElement('div');
  host.appendChild(probe);
  var pcs = getComputedStyle(probe);
  // context mode: declarations that are invalid at the root (they reference variables defined lower,
  // e.g. next/font classes on <body>) are re-declared on the probe host and resolved there
  var ctx = arg.context || null;
  if (ctx) for (var k in ctx) host.style.setProperty(k, ctx[k]);
  var hcs = getComputedStyle(host);
  var WIDE = /^(inherit|initial|unset|revert|revert-layer|auto|none)$/i;
  var NUM = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;
  var out = {};
  var names = ctx ? Object.keys(ctx) : arg.names;
  for (var i = 0; i < names.length; i++) {
    var n = names[i];
    var v, w;
    if (ctx) { v = hcs.getPropertyValue(n).trim(); w = 'body'; }
    else {
      v = cs.getPropertyValue(n).trim();
      w = 'root';
      if (!v) { v = bcs.getPropertyValue(n).trim(); w = 'body'; }
    }
    if (!v) continue;
    var r = { v: v, w: w };
    if (ctx) r.ctx = 1;
    else if (root.style.getPropertyValue(n)) r.inl = 1;
    var ref = 'var(' + n + ')';
    if (!WIDE.test(v)) {
      if (CSS.supports('color', v)) {
        if (/currentcolor/i.test(v)) r.cur = 1;
        else { probe.style.color = ref; r.color = pcs.color; probe.style.color = ''; }
      } else {
        if (CSS.supports('box-shadow', v)) { probe.style.boxShadow = ref; r.shadow = pcs.boxShadow; probe.style.boxShadow = ''; }
        if (CSS.supports('border-top-left-radius', v)) { probe.style.borderTopLeftRadius = ref; r.radius = pcs.borderTopLeftRadius; probe.style.borderTopLeftRadius = ''; }
        if (NUM.test(v)) r.num = 1;
        else if (CSS.supports('width', v) || CSS.supports('margin-left', v)) r.len = 1;
        else if (CSS.supports('opacity', v)) r.num = 1;
        if (v.indexOf(',') >= 0 && CSS.supports('font-family', v)) r.font = 1;
      }
    }
    out[n] = r;
  }
  var conds = {};
  (arg.conds || []).forEach(function (c) {
    var ok = false;
    try {
      if (c.indexOf('@media ') === 0) ok = matchMedia(c.slice(7)).matches;
      else if (c.indexOf('@supports ') === 0) ok = CSS.supports(c.slice(10));
    } catch (e) { ok = false; }
    conds[c] = ok;
  });
  var scoped = {};
  (arg.scoped || []).forEach(function (s) {
    var where = '';
    try { where = root.matches(s) ? 'root' : body.matches(s) ? 'body' : ''; } catch (e) { where = ''; }
    if (where) scoped[s] = where;
  });
  host.remove();
  return { tokens: out, conds: conds, scoped: scoped };
})`

interface ProbeResult {
  tokens: Record<string, Probe>
  conds: Record<string, boolean>
  scoped: Record<string, "root" | "body">
}

interface ApplyTheme {
  addClass?: string[]
  removeClass?: string[]
  setAttr?: [string, string][]
  removeAttr?: string[]
}

/** How to turn a frame of another theme into this theme: only for simple class / attribute selectors. */
function applyFor(config: ResolvedConfig, themeId: string): ApplyTheme | null {
  const parse = (sel: string): { cls?: string; attr?: [string, string] } | null => {
    const s = normSelector(sel).replace(/^(:root|html)/, "")
    if (!s) return {}
    let m = /^\.([A-Za-z0-9_-]+)$/.exec(s)
    if (m) return { cls: m[1] }
    m = /^\[([A-Za-z0-9_:-]+)(?:="([^"]*)")?\]$/.exec(s)
    if (m) return { attr: [m[1], m[2] ?? ""] }
    return null
  }
  const out: ApplyTheme = { addClass: [], removeClass: [], setAttr: [], removeAttr: [] }
  for (const [id, t] of Object.entries(config.themes)) {
    const p = parse(t.selector)
    if (!p) return null
    if (id === themeId) {
      if (p.cls) out.addClass!.push(p.cls)
      if (p.attr) out.setAttr!.push(p.attr)
    } else {
      if (p.cls) out.removeClass!.push(p.cls)
      if (p.attr) out.removeAttr!.push(p.attr[0])
    }
  }
  return out
}

function firstLocale(config: ResolvedConfig): string {
  return config.defaults.locales[0] ?? Object.keys(config.locales)[0] ?? ""
}

/** The frame used to resolve a theme: its own theme, desktop-like, first locale, default state. */
function pickFrame(manifest: Manifest, config: ResolvedConfig, themeId: string | null): FrameMeta | undefined {
  const loc = firstLocale(config)
  let best: FrameMeta | undefined
  let bestScore = -1
  for (const f of manifest.frames) {
    if (themeId && f.theme !== themeId) continue
    const vp = manifest.viewports[f.viewport] ?? config.viewports[f.viewport]
    const desktop = vp ? !vp.isMobile && vp.width >= 1024 : false
    const score = (desktop ? 8 : 0) + (f.viewport === "desktop" ? 4 : 0) + (f.locale === loc ? 2 : 0) + (f.state === "default" ? 1 : 0)
    if (score > bestScore) {
      best = f
      bestScore = score
    }
  }
  return best
}

async function probeTheme(
  input: ExtractTokensInput,
  themeId: string,
  names: string[],
  conds: string[],
  scoped: string[],
  /** declared values (given the page's condition results) of names the page left empty — resolved in <body>'s context */
  contextValues: (first: ProbeResult) => Record<string, string>,
): Promise<{ result: ProbeResult; frame: string; contextual: number } | null> {
  const { config, manifest, browser } = input
  let frame = pickFrame(manifest, config, themeId)
  let apply: ApplyTheme | null = null
  if (!frame) {
    frame = pickFrame(manifest, config, null)
    apply = frame ? applyFor(config, themeId) : null
    if (!frame || !apply) return null
  }
  const theme = config.themes[themeId]
  const base = input.dataBaseURL.endsWith("/") ? input.dataBaseURL : input.dataBaseURL + "/"
  const vpHeight = frame.viewportHeight || 900
  const context = await browser.newContext({
    viewport: { width: Math.max(320, frame.width || 1280), height: Math.max(320, vpHeight) },
    colorScheme: theme?.colorScheme ?? "light",
    reducedMotion: "reduce",
    deviceScaleFactor: 1,
  })
  try {
    const page = await context.newPage()
    await page.goto(`${base}${frame.html || `frames/${frame.id}.html`}`, { waitUntil: "load", timeout: 60_000 })
    const result = (await page.evaluate(`${PROBE_SOURCE}(${JSON.stringify({ names, conds, scoped, apply })})`)) as ProbeResult
    const inBody = contextValues(result)
    let contextual = 0
    if (Object.keys(inBody).length) {
      const second = (await page.evaluate(`${PROBE_SOURCE}(${JSON.stringify({ names: [], context: inBody })})`)) as ProbeResult
      for (const [n, r] of Object.entries(second.tokens)) {
        result.tokens[n] = r
        contextual++
      }
    }
    return { result, frame: frame.id + (apply ? ` (re-themed to ${themeId})` : ""), contextual }
  } finally {
    await context.close()
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 6. Assembly
// ─────────────────────────────────────────────────────────────────────────────

/** Substitute var() references from a lookup (Node-side fallback when no probe page is available). */
function substituteVars(value: string, lookup: (name: string) => string | undefined, depth = 0): string {
  if (depth > 12 || !value.includes("var(")) return value
  let out = ""
  let i = 0
  while (i < value.length) {
    const at = value.indexOf("var(", i)
    if (at < 0) {
      out += value.slice(i)
      break
    }
    out += value.slice(i, at)
    // find the matching ")"
    let d = 0
    let j = at + 3
    for (; j < value.length; j++) {
      if (value[j] === "(") d++
      else if (value[j] === ")" && --d === 0) break
    }
    const inner = value.slice(at + 4, j)
    const comma = inner.search(/,/)
    const name = (comma >= 0 ? inner.slice(0, comma) : inner).trim()
    const fallback = comma >= 0 ? inner.slice(comma + 1).trim() : undefined
    const v = lookup(name)
    out += v !== undefined ? substituteVars(v, lookup, depth + 1) : fallback !== undefined ? substituteVars(fallback, lookup, depth + 1) : `var(${inner})`
    i = j + 1
  }
  return out
}

/** Absolute length in px of "12px" / ".75rem" / "calc(.75rem - 4px)" / min()/max() of those (rem = em = 16px); null otherwise. */
export function cssLengthToPx(value: string): number | null {
  const v = evalCalc(value)
  return v && v.px ? v.n : null
}

/** Evaluate a number / absolute length / calc() of those: { n, px } (px = it is a length, in px), null when not static. */
export function evalCalc(value: string): { n: number; px: boolean } | null {
  const s = value.trim().toLowerCase()
  let i = 0
  const ws = () => {
    while (s[i] === " ") i++
  }
  // expr := term (('+'|'-') term)* ; term := factor (('*'|'/') factor)* ; factor := num[unit] | fn( args ) | ( expr )
  type V = { n: number; px: boolean }
  const factor = (): V | null => {
    ws()
    const fn = /^(calc|min|max|clamp)\(/.exec(s.slice(i))
    if (fn || s[i] === "(") {
      i += fn ? fn[0].length : 1
      const args: V[] = []
      for (;;) {
        const v = expr()
        if (!v) return null
        args.push(v)
        ws()
        if (s[i] === ",") {
          i++
          continue
        }
        if (s[i] !== ")") return null
        i++
        break
      }
      const name = fn?.[1] ?? "calc"
      if (name === "calc") return args.length === 1 ? args[0] : null
      if (args.some((a) => a.px !== args[0].px)) return null
      const ns = args.map((a) => a.n)
      const n = name === "min" ? Math.min(...ns) : name === "max" ? Math.max(...ns) : ns.length === 3 ? Math.min(Math.max(ns[0], ns[1]), ns[2]) : NaN
      return Number.isFinite(n) ? { n, px: args[0].px } : null
    }
    const m = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(px|rem|em)?/.exec(s.slice(i))
    if (!m) return null
    i += m[0].length
    const n = parseFloat(m[1])
    return m[2] ? { n: m[2] === "px" ? n : n * 16, px: true } : { n, px: false }
  }
  const term = (): V | null => {
    let a = factor()
    for (;;) {
      ws()
      const op = s[i]
      if (!a || (op !== "*" && op !== "/")) return a
      i++
      const b = factor()
      if (!b) return null
      if (op === "*") a = a.px && b.px ? null : { n: a.n * b.n, px: a.px || b.px }
      else a = b.px || b.n === 0 ? null : { n: a.n / b.n, px: a.px }
    }
  }
  const expr = (): V | null => {
    let a = term()
    for (;;) {
      ws()
      const op = s[i]
      if (!a || (op !== "+" && op !== "-")) return a
      i++
      const b = term()
      if (!b || b.px !== a.px) return null
      a = { n: op === "+" ? a.n + b.n : a.n - b.n, px: a.px }
    }
  }
  const v = expr()
  ws()
  return v && i === s.length && Number.isFinite(v.n) ? { n: Math.round(v.n * 1000) / 1000, px: v.px } : null
}

/**
 * An at-rule condition evaluated without a page (the fallback when no frame could be loaded): @supports
 * holds (the capture browser is a current Chrome); @media understands color scheme, reduced motion
 * (captures run with reduce) and width ranges; anything else does not apply.
 */
export function staticCondition(cond: string, scheme: "light" | "dark", width: number): boolean {
  if (cond.startsWith("@supports ")) return true
  if (!cond.startsWith("@media ")) return false
  const len = (v: string) => cssLengthToPx(v)
  const feature = (f: string): boolean => {
    let m = /^\(\s*prefers-color-scheme\s*:\s*(light|dark)\s*\)$/.exec(f)
    if (m) return m[1] === scheme
    m = /^\(\s*prefers-reduced-motion\s*:\s*(reduce|no-preference)\s*\)$/.exec(f)
    if (m) return m[1] === "reduce"
    m = /^\(\s*(min|max)-width\s*:\s*([^)]+)\)$/.exec(f)
    if (m) {
      const px = len(m[2])
      return px != null && (m[1] === "min" ? width >= px : width <= px)
    }
    m = /^\(\s*width\s*(>=|<=|>|<)\s*([^)]+)\)$/.exec(f)
    if (m) {
      const px = len(m[2])
      if (px == null) return false
      return m[1] === ">=" ? width >= px : m[1] === "<=" ? width <= px : m[1] === ">" ? width > px : width < px
    }
    if (/^\(\s*(hover\s*:\s*hover|pointer\s*:\s*fine|any-hover\s*:\s*hover)\s*\)$/.test(f)) return true
    return false
  }
  return cond
    .slice(7)
    .split(",")
    .some((q) => {
      let query = q.trim().toLowerCase()
      const not = query.startsWith("not ")
      if (not) query = query.slice(4)
      const ok = query
        .split(/\s+and\s+/)
        .map((p) => p.trim())
        .every((p) => (p === "all" || p === "screen" || p === "only screen" ? true : p === "print" ? false : feature(p)))
      return not ? !ok : ok
    })
}

function better(a: Decl, b: Decl): Decl {
  // !important beats normal; unlayered beats layered; then source order
  if (a.important !== b.important) return a.important ? a : b
  if (a.layered !== b.layered) return a.layered ? b : a
  return a.order > b.order ? a : b
}

function condText(d: Decl): string {
  return d.conds.length ? d.conds.join(" ") + " " : ""
}

export async function extractTokens(input: ExtractTokensInput): Promise<TokensFile> {
  const t0 = Date.now()
  const { config, manifest } = input
  const themeIds = Object.keys(config.themes)
  const matchers = buildThemeMatchers(config)
  const baseId = matchers.find((m) => m.base)?.id ?? themeIds[0]

  const sources = await collectCssSources(config.outDir, manifest)
  const { decls, refs } = parseDeclarations(sources)
  log(`${sources.length} stylesheets, ${decls.length} declarations`)

  // per name: theme-level declarations (by theme), base declarations, scoped ones
  interface Bucket {
    first: number
    byTheme: Map<string, Decl[]>
    scoped: { selector: string; sels: string[]; declared: string; conds: string[]; decl: Decl }[]
  }
  const buckets = new Map<string, Bucket>()
  const allConds = new Set<string>()
  const scopedSelectors = new Set<string>()
  for (const d of decls) {
    let b = buckets.get(d.name)
    if (!b) buckets.set(d.name, (b = { first: d.order, byTheme: new Map(), scoped: [] }))
    const nonTheme: string[] = []
    for (const sel of d.selectors) {
      const t = themeOfSelector(sel, matchers)
      if (t) {
        const list = b.byTheme.get(t) ?? []
        list.push(d)
        b.byTheme.set(t, list)
      } else nonTheme.push(sel)
    }
    if (nonTheme.length) {
      const selector = nonTheme.join(", ")
      b.scoped.push({ selector, sels: nonTheme, declared: d.value + (d.important ? " !important" : ""), conds: d.conds, decl: d })
      for (const s of nonTheme) if (!/::|:host|:hover|:focus|:active/.test(s)) scopedSelectors.add(s)
    }
    for (const c of d.conds) allConds.add(c)
  }
  const names = [...buckets.keys()]

  const probes = new Map<string, ProbeResult>()

  // without a probe page, conditions are evaluated statically against the theme and a desktop width
  const widths = new Map<string, number>()
  const staticWidth = (themeId: string) => {
    let w = widths.get(themeId)
    if (w === undefined) {
      w = pickFrame(manifest, config, themeId)?.width ?? Object.values(config.viewports).find((v) => !v.isMobile)?.width ?? 1440
      widths.set(themeId, w)
    }
    return w
  }
  const condOk = (themeId: string, d: Decl) => {
    if (!d.conds.length) return true
    const p = probes.get(themeId)
    if (p) return d.conds.every((c) => p.conds[c] === true)
    const scheme = config.themes[themeId]?.colorScheme ?? "light"
    return d.conds.every((c) => staticCondition(c, scheme, staticWidth(themeId)))
  }

  /** The winning declaration of a name in a theme: theme-level first, then the base theme's. */
  const declaredIn = (b: Bucket, themeId: string): { decl: Decl; selector: string } | null => {
    const pick = (list: Decl[] | undefined, tid: string) => {
      let best: Decl | null = null
      for (const d of list ?? []) if (condOk(themeId, d)) best = best ? better(best, d) : d
      if (!best) return null
      const sel = best.selectors.find((s) => themeOfSelector(s, matchers) === tid) ?? best.selectors[0]
      return { decl: best, selector: condText(best) + sel }
    }
    if (themeId !== baseId) {
      const own = pick(b.byTheme.get(themeId), themeId)
      if (own) return own
    }
    return pick(b.byTheme.get(baseId), baseId)
  }

  // resolve per theme in the browser
  for (const themeId of themeIds) {
    const t1 = Date.now()
    try {
      const contextValues = (first: ProbeResult) => {
        probes.set(themeId, first) // condition results drive declaredIn()
        const out: Record<string, string> = {}
        for (const n of names) {
          if (first.tokens[n]) continue
          const dec = declaredIn(buckets.get(n)!, themeId)
          if (dec && /var\(/.test(dec.decl.value)) out[n] = dec.decl.value
        }
        return out
      }
      const r = await probeTheme(input, themeId, names, [...allConds], [...scopedSelectors], contextValues)
      if (r) {
        probes.set(themeId, r.result)
        log(`${themeId}: ${Object.keys(r.result.tokens).length}/${names.length} resolved in ${r.frame}${r.contextual ? ` (${r.contextual} in <body> context)` : ""} (${((Date.now() - t1) / 1000).toFixed(1)}s)`)
      } else {
        probes.delete(themeId)
        log(`${themeId}: no frame to resolve in — declared values only`)
      }
    } catch (e) {
      probes.delete(themeId)
      log(`${themeId}: resolution failed (${(e as Error).message.split("\n")[0]}) — declared values only`)
    }
  }

  const tokens: (TokenEntry & { _first: number })[] = []
  for (const name of names) {
    const b = buckets.get(name)!
    const baseProbe = probes.get(baseId)?.tokens[name] ?? themeIds.map((t) => probes.get(t)?.tokens[name]).find(Boolean)
    const sampleTheme = themeIds.find((t) => declaredIn(b, t)) ?? baseId
    const sampleRaw = declaredIn(b, sampleTheme)?.decl.value ?? b.scoped[0]?.declared ?? ""
    // without a probe, categorize the value with its var()s substituted from the same theme
    const sampleValue = baseProbe ? sampleRaw : collapse(substituteVars(sampleRaw, (n) => (buckets.has(n) ? declaredIn(buckets.get(n)!, sampleTheme)?.decl.value : undefined)))
    const category = categorize(name, sampleValue, baseProbe)

    const values: TokenEntry["values"] = {}
    for (const themeId of themeIds) {
      const dec = declaredIn(b, themeId)
      const probe = probes.get(themeId)
      const p = probe?.tokens[name]
      let declared = dec ? dec.decl.value + (dec.decl.important ? " !important" : "") : undefined
      let selector = dec?.selector
      if (probe && !p) continue // not defined at the root in this theme
      if (!dec) {
        if (!p) continue
        // defined at root/body but not by a theme selector: a scoped selector matching html/body, or inline
        const hit = b.scoped.find((s) => s.sels.some((sel) => probe?.scoped[sel]))
        if (hit) {
          declared = hit.declared
          selector = condText(hit.decl) + hit.selector
        } else {
          declared = p.v
          selector = p.inl ? "html[style]" : p.w === "body" ? "body" : ":root"
        }
      }
      let resolved: string
      if (p) {
        resolved = resolveFromProbe(category, p)
      } else {
        // no probe page for this theme: substitute var()s from the theme's own declarations
        const lookup = (n: string) => {
          const bb = buckets.get(n)
          return bb ? declaredIn(bb, themeId)?.decl.value : undefined
        }
        const sub = collapse(substituteVars(dec!.decl.value, lookup))
        if (category === "color") resolved = normalizeColor(HSL_CHANNELS.test(sub) ? `hsl(${sub})` : sub) ?? (parseColor(sub) ? "transparent" : sub)
        else if (category === "radius") {
          const px = cssLengthToPx(sub)
          resolved = px == null ? sub : `${px}px`
        } else resolved = sub
      }
      values[themeId] = { declared: declared ?? "", resolved, selector: selector ?? "" }
    }

    const scopedList = b.scoped.map((s) => ({ selector: condText(s.decl) + s.selector, declared: s.declared }))
    // theme declarations behind a condition that held in no theme (e.g. a mobile-only @media value,
    // resolved at desktop width) stay visible as conditional overrides
    for (const [tid, list] of b.byTheme) {
      for (const d of list) {
        if (!d.conds.length || themeIds.some((t) => condOk(t, d))) continue
        const sel = d.selectors.find((x) => themeOfSelector(x, matchers) === tid) ?? d.selectors[0]
        scopedList.push({ selector: condText(d) + sel, declared: d.value + (d.important ? " !important" : "") })
      }
    }
    const scoped = dedupeScoped(scopedList)
    const entry: TokenEntry & { _first: number } = {
      name,
      category,
      group: groupOf(name),
      values,
      refs: refs.get(name) ?? 0,
      _first: b.first,
    }
    if (scoped.length) entry.scoped = scoped
    tokens.push(entry)
  }

  // order: semantic first, then groups by first appearance, tailwind last; tokens by first declaration
  const groupFirst = new Map<string, number>()
  for (const t of tokens) groupFirst.set(t.group, Math.min(groupFirst.get(t.group) ?? Infinity, t._first))
  const groupRank = (g: string) => (g === "semantic" ? -1 : g === "tailwind" ? Number.MAX_SAFE_INTEGER : groupFirst.get(g) ?? 0)
  tokens.sort((a, b) => groupRank(a.group) - groupRank(b.group) || (a.group < b.group ? -1 : a.group > b.group ? 1 : 0) || a._first - b._first)
  const out: TokenEntry[] = tokens.map(({ _first, ...t }) => t)

  // log counts
  const byGroup = new Map<string, number>()
  const byCat = new Map<string, number>()
  for (const t of out) {
    byGroup.set(t.group, (byGroup.get(t.group) ?? 0) + 1)
    byCat.set(t.category, (byCat.get(t.category) ?? 0) + 1)
  }
  log(`${decls.length} declarations, ${out.length} tokens, ${byGroup.size} groups (${((Date.now() - t0) / 1000).toFixed(1)}s)`)
  log(`groups: ${[...byGroup].map(([g, n]) => `${g} ${n}`).join(", ")}`)
  log(`categories: ${[...byCat].map(([c, n]) => `${c} ${n}`).join(", ")}`)
  return { version: 1, themes: themeIds, tokens: out }
}

function resolveFromProbe(category: TokenCategory, p: Probe): string {
  if (category === "color") {
    if (p.cur || p.color === undefined) {
      const sub = p.v
      return HSL_CHANNELS.test(sub) ? normalizeColor(`hsl(${sub})`) ?? sub : sub
    }
    return normalizeColor(p.color) ?? (parseColor(p.color) ? "transparent" : p.color)
  }
  if (category === "shadow" && p.shadow) return p.shadow
  if (category === "radius" && p.radius && !p.v.includes("%")) return p.radius
  return p.v
}

function dedupeScoped(list: { selector: string; declared: string }[]): { selector: string; declared: string }[] {
  const seen = new Set<string>()
  const out: { selector: string; declared: string }[] = []
  for (const s of list) {
    const k = s.selector + "\u0000" + s.declared
    if (seen.has(k)) continue
    seen.add(k)
    out.push(s)
  }
  return out
}
