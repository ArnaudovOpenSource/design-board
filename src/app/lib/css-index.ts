/**
 * CSS index of a live frame document (built once per document, cached; rebuilt if its stylesheet
 * list changes).
 *
 * Walks every CSSStyleRule of the frame's own stylesheets — descending into @layer, @media (only the
 * ones that match the iframe window), @supports, @container, @scope, @import and CSS nesting (`&`
 * resolved to `:is(parent)`; CSSNestedDeclarations belong to their parent rule). Design Board's own styles
 * (#loupe-freeze, #loupe-token-overrides, #loupe-inspect) are skipped.
 *
 * Every selector of a rule list is analyzed once: classes (unescaped, so `.hover\:bg-x:hover` is the
 * class "hover:bg-x"), specificity, and a "test" form with user-action pseudo-classes (:hover, :focus…)
 * neutralized and pseudo-elements removed — a rule that matches only that way is a "state rule".
 */

export interface CssDecl {
  prop: string
  value: string
  important: boolean
}

export interface SelPart {
  raw: string
  /** selector for el.matches(): user-action pseudo-classes → :is(*), pseudo-elements removed */
  test: string
  /** user-action pseudo-classes required by this selector (":hover"…), outside :not() */
  state: string[]
  /** pseudo-element of the subject, e.g. "::before" */
  pseudoEl: string | null
  spec: [number, number, number]
  /** classes of the subject compound (depth 0) */
  subject: string[]
  /** every class in the selector */
  classes: string[]
}

export interface CssRule {
  /** source order */
  idx: number
  selector: string
  parts: SelPart[]
  decls: CssDecl[]
  /** enclosing @media / @supports / @container / @scope condition texts */
  conditions: string[]
  layer: string | null
  layerRank: number
  /** short source label: original asset path or "<style>" */
  source: string
}

export interface MatchedRule {
  rule: CssRule
  part: SelPart
  /** non-empty when the rule applies only in a user-action state (":hover"…) */
  state: string[]
  pseudoEl: string | null
}

export interface TokenRef {
  name: string
  /** the property whose value references it ("color", "background-color", "--card" …) */
  prop: string
  /** declared on an ancestor (inherited property) */
  inherited: boolean
  /** "rule" (stylesheet), "inline" (style attribute) */
  via: "rule" | "inline"
}

export interface CssIndex {
  rules: CssRule[]
  /** rules matching the element, winning order first (layer, specificity, source order) */
  matchedRules(el: Element): MatchedRule[]
  /** rules whose selector contains the class — subject position first */
  classRules(cls: string): CssRule[]
  /** var(--…) names used by the element's matched declarations (not state rules) + inline style */
  varsReferenced(el: Element): string[]
  /** token references incl. inherited text properties declared on ancestors */
  tokenRefs(el: Element): TokenRef[]
  /** every class name used by the captured CSS (sorted) */
  availableClasses(): string[]
  hasClass(cls: string): boolean
}

// ── selector analysis ────────────────────────────────────────────────────────────────────────────

const STATE = new Set([
  "hover",
  "active",
  "focus",
  "focus-visible",
  "focus-within",
  "visited",
  "target",
  "target-within",
  "user-invalid",
  "user-valid",
  "autofill",
  "-webkit-autofill",
])
const LEGACY_PSEUDO_EL = new Set(["before", "after", "first-line", "first-letter"])
const SELECTOR_ARG = new Set(["is", "where", "not", "has", "matches", "-webkit-any", "-moz-any"])

const isIdentChar = (c: string) => /[A-Za-z0-9_\-]/.test(c) || c.charCodeAt(0) >= 0x80

/** Read an identifier (with CSS escapes) starting at i → [raw text, unescaped, next index]. */
function readIdent(s: string, i: number): [string, string, number] {
  let raw = ""
  let val = ""
  while (i < s.length) {
    const c = s[i]
    if (c === "\\") {
      const m = /^\\([0-9a-fA-F]{1,6})(\r\n|[ \t\r\n\f])?/.exec(s.slice(i, i + 9))
      if (m) {
        raw += m[0]
        const cp = parseInt(m[1], 16)
        val += cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "�"
        i += m[0].length
      } else if (i + 1 < s.length) {
        raw += s.slice(i, i + 2)
        val += s[i + 1]
        i += 2
      } else {
        raw += c
        i++
      }
      continue
    }
    if (!isIdentChar(c)) break
    raw += c
    val += c
    i++
  }
  return [raw, val, i]
}

/** Index of the char closing the bracket/paren opened at i (respects strings and escapes). */
function closing(s: string, i: number): number {
  const open = s[i]
  const close = open === "(" ? ")" : "]"
  let depth = 0
  let quote = ""
  for (let k = i; k < s.length; k++) {
    const c = s[k]
    if (c === "\\") {
      k++
      continue
    }
    if (quote) {
      if (c === quote) quote = ""
      continue
    }
    if (c === '"' || c === "'") quote = c
    else if (c === open) depth++
    else if (c === close) {
      depth--
      if (depth === 0) return k
    }
  }
  return s.length - 1
}

/** Split a selector list on top-level commas. */
export function splitList(s: string): string[] {
  const out: string[] = []
  let start = 0
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (c === "\\") {
      i++
      continue
    }
    if (c === "(" || c === "[") {
      i = closing(s, i)
      continue
    }
    if (c === '"' || c === "'") {
      const q = c
      for (i++; i < s.length && s[i] !== q; i++) if (s[i] === "\\") i++
      continue
    }
    if (c === ",") {
      out.push(s.slice(start, i).trim())
      start = i + 1
    }
  }
  const last = s.slice(start).trim()
  if (last) out.push(last)
  return out.filter(Boolean)
}

/** Replace unescaped `&` (outside strings/brackets) with :is(parent); a selector without & is relative (descendant). */
export function resolveNesting(sel: string, parent: string | null): string {
  if (!parent) return sel
  const p = `:is(${parent})`
  let out = ""
  let found = false
  for (let i = 0; i < sel.length; i++) {
    const c = sel[i]
    if (c === "\\") {
      out += sel.slice(i, i + 2)
      i++
      continue
    }
    if (c === "[") {
      const j = closing(sel, i)
      out += sel.slice(i, j + 1)
      i = j
      continue
    }
    if (c === "&") {
      out += p
      found = true
      continue
    }
    out += c
  }
  if (found) return out
  // relative selector: "> .x" → ":is(parent) > .x", ".x" → ":is(parent) .x"
  return `${p} ${sel.trim()}`
}

interface Analysis {
  test: string
  state: string[]
  pseudoEl: string | null
  spec: [number, number, number]
  subject: string[]
  classes: string[]
}

const maxSpec = (a: [number, number, number], b: [number, number, number]): [number, number, number] =>
  a[0] !== b[0] ? (a[0] > b[0] ? a : b) : a[1] !== b[1] ? (a[1] > b[1] ? a : b) : a[2] >= b[2] ? a : b

/** Analyze one complex selector (no top-level commas). `inNot`: state pseudos are kept (they negate). */
function analyze(sel: string, inNot = false): Analysis {
  const spec: [number, number, number] = [0, 0, 0]
  const state: string[] = []
  const classes: string[] = []
  let subject: string[] = []
  let pseudoEl: string | null = null
  let test = ""
  let compoundStart = true
  let afterPseudoEl = false
  let i = 0
  const s = sel
  while (i < s.length) {
    const c = s[i]
    // combinators / whitespace
    if (/\s/.test(c) || c === ">" || c === "+" || c === "~") {
      let j = i
      let comb = ""
      while (j < s.length && (/\s/.test(s[j]) || s[j] === ">" || s[j] === "+" || s[j] === "~")) {
        if (!/\s/.test(s[j])) comb += s[j]
        j++
      }
      if (j >= s.length) {
        i = j
        break
      }
      test += comb ? ` ${comb} ` : " "
      subject = []
      compoundStart = true
      afterPseudoEl = false
      i = j
      continue
    }
    if (c === ".") {
      const [raw, val, j] = readIdent(s, i + 1)
      spec[1]++
      classes.push(val)
      subject.push(val)
      if (!afterPseudoEl) test += "." + raw
      compoundStart = false
      i = j
      continue
    }
    if (c === "#") {
      const [raw, , j] = readIdent(s, i + 1)
      spec[0]++
      if (!afterPseudoEl) test += "#" + raw
      compoundStart = false
      i = j
      continue
    }
    if (c === "[") {
      const j = closing(s, i)
      spec[1]++
      if (!afterPseudoEl) test += s.slice(i, j + 1)
      compoundStart = false
      i = j + 1
      continue
    }
    if (c === "*") {
      if (!afterPseudoEl) test += "*"
      compoundStart = false
      i++
      continue
    }
    if (c === "&") {
      // unresolved nesting selector (should not happen after resolveNesting)
      test += "*"
      compoundStart = false
      i++
      continue
    }
    if (c === ":") {
      const dbl = s[i + 1] === ":"
      const [rawName, name0, j0] = readIdent(s, i + (dbl ? 2 : 1))
      const name = name0.toLowerCase()
      let j = j0
      let arg: string | null = null
      if (s[j] === "(") {
        const k = closing(s, j)
        arg = s.slice(j + 1, k)
        j = k + 1
      }
      const text = s.slice(i, j)
      const isPseudoEl = dbl || LEGACY_PSEUDO_EL.has(name)
      if (isPseudoEl) {
        spec[2]++
        pseudoEl = dbl ? `::${name}` : `::${name}`
        afterPseudoEl = true
        // drop it (and whatever follows in this compound) from the test form
        if (compoundStart) test += "*"
      } else if (afterPseudoEl) {
        // pseudo-class on a pseudo-element (::-webkit-scrollbar-thumb:hover): not testable, dropped
        if (STATE.has(name) && !state.includes(`:${name}`)) state.push(`:${name}`)
        spec[1]++
      } else if (!inNot && STATE.has(name)) {
        spec[1]++
        if (!state.includes(`:${name}`)) state.push(`:${name}`)
        test += ":is(*)"
      } else if (arg != null && SELECTOR_ARG.has(name)) {
        const subs = splitList(arg).map((a) => analyze(a, inNot || name === "not"))
        for (const a of subs) {
          for (const cl of a.classes) classes.push(cl)
          for (const st of a.state) if (!state.includes(st)) state.push(st)
        }
        if (name !== "where") {
          let m: [number, number, number] = [0, 0, 0]
          for (const a of subs) m = maxSpec(m, a.spec)
          spec[0] += m[0]
          spec[1] += m[1]
          spec[2] += m[2]
        }
        if (name === "not") test += text
        else test += `:${rawName}(${subs.map((a) => a.test || "*").join(", ")})`
      } else {
        // structural / form-state pseudo-classes: evaluable by matches() as-is
        spec[1]++
        if (/^nth-(last-)?child$/.test(name) && arg && /\bof\b/.test(arg)) {
          const sub = analyze(arg.slice(arg.indexOf(" of ") + 4).trim(), inNot)
          spec[0] += sub.spec[0]
          spec[1] += sub.spec[1]
          spec[2] += sub.spec[2]
        }
        test += text
      }
      compoundStart = false
      i = j
      continue
    }
    if (c === "\\" || isIdentChar(c)) {
      const [raw, , j] = readIdent(s, i)
      if (raw) {
        spec[2]++
        if (!afterPseudoEl) test += raw
        compoundStart = false
        i = j
        continue
      }
    }
    if (c === "|") {
      test += c
      i++
      continue
    }
    // anything else (stray chars): keep
    if (!afterPseudoEl) test += c
    i++
  }
  return { test: test.trim(), state, pseudoEl, spec, subject, classes: [...new Set(classes)] }
}

function analyzePart(raw: string): SelPart {
  const a = analyze(raw)
  return { raw, test: a.test, state: a.state, pseudoEl: a.pseudoEl, spec: a.spec, subject: [...new Set(a.subject)], classes: a.classes }
}

/** "prop: value !important; …" → declarations (shorthands kept as written by the CSSOM). */
function parseDecls(cssText: string): CssDecl[] {
  const out: CssDecl[] = []
  let start = 0
  let depth = 0
  let quote = ""
  const push = (chunk: string) => {
    const k = chunk.indexOf(":")
    if (k <= 0) return
    const prop = chunk.slice(0, k).trim()
    let value = chunk.slice(k + 1).trim()
    let important = false
    const m = /!\s*important\s*$/i.exec(value)
    if (m) {
      important = true
      value = value.slice(0, m.index).trim()
    }
    if (prop) out.push({ prop, value, important })
  }
  for (let i = 0; i < cssText.length; i++) {
    const c = cssText[i]
    if (c === "\\") {
      i++
      continue
    }
    if (quote) {
      if (c === quote) quote = ""
      continue
    }
    if (c === '"' || c === "'") quote = c
    else if (c === "(") depth++
    else if (c === ")") depth--
    else if (c === ";" && depth === 0) {
      push(cssText.slice(start, i))
      start = i + 1
    }
  }
  push(cssText.slice(start))
  return out
}

const VAR_RE = /var\(\s*(--[A-Za-z0-9_\-\\]+)/g
function varsIn(value: string, into: string[]): void {
  VAR_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = VAR_RE.exec(value))) if (!into.includes(m[1])) into.push(m[1])
}

// ── building ─────────────────────────────────────────────────────────────────────────────────────

const INHERITED_TEXT = new Set([
  "color",
  "font",
  "font-family",
  "font-size",
  "font-weight",
  "font-style",
  "line-height",
  "letter-spacing",
  "text-transform",
  "text-align",
  "-webkit-text-fill-color",
])

interface Ctx {
  parent: string | null
  conditions: string[]
  layer: string | null
}

const cache = new WeakMap<Document, { count: number; index: CssIndex }>()

/** Matched-rule results are cached per element until the DOM changes; editors bump the epoch. */
let epoch = 0
export function bumpCssEpoch(): void {
  epoch++
}

function ownSheets(doc: Document): CSSStyleSheet[] {
  const out: CSSStyleSheet[] = []
  for (const sh of Array.from(doc.styleSheets)) {
    const owner = sh.ownerNode as Element | null
    const id = owner && "id" in owner ? (owner as Element).id : ""
    if (id && id.startsWith("loupe-")) continue
    out.push(sh as CSSStyleSheet)
  }
  return out
}

export function cssIndexFor(doc: Document): CssIndex {
  const sheets = ownSheets(doc)
  const hit = cache.get(doc)
  if (hit && hit.count === sheets.length) return hit.index
  const index = build(doc, sheets)
  cache.set(doc, { count: sheets.length, index })
  return index
}

/** Drop a document's cached index (after its stylesheets changed). */
export function invalidateCssIndex(doc: Document): void {
  cache.delete(doc)
}

function sourceLabel(sh: CSSStyleSheet): string {
  const owner = sh.ownerNode as Element | null
  const orig = owner?.getAttribute?.("data-loupe-asset")
  if (orig) return orig.replace(/^https?:\/\/[^/]+/, "")
  if (sh.href) return sh.href.replace(/^https?:\/\/[^/]+/, "").split("/").pop() ?? sh.href
  return "<style>"
}

function build(doc: Document, sheets: CSSStyleSheet[]): CssIndex {
  const win = doc.defaultView
  const rules: CssRule[] = []
  const layerOrder: string[] = []
  const layerRankOf = (name: string | null) => {
    if (name == null) return Number.MAX_SAFE_INTEGER
    let k = layerOrder.indexOf(name)
    if (k < 0) {
      layerOrder.push(name)
      k = layerOrder.length - 1
    }
    return k
  }
  const mediaOk = (text: string) => {
    if (!text || !win) return true
    try {
      return win.matchMedia(text).matches
    } catch {
      return true
    }
  }
  const supportsOk = (text: string) => {
    if (!text || !win) return true
    try {
      return (win as unknown as { CSS: typeof CSS }).CSS.supports(text)
    } catch {
      return true
    }
  }
  const joinLayer = (outer: string | null, inner: string) => (outer ? `${outer}.${inner}` : inner)

  const addRule = (selector: string, style: CSSStyleDeclaration, ctx: Ctx, source: string) => {
    const decls = parseDecls(style.cssText)
    if (!decls.length) return
    rules.push({
      idx: rules.length,
      selector,
      parts: splitList(selector).map(analyzePart),
      decls,
      conditions: ctx.conditions,
      layer: ctx.layer,
      layerRank: layerRankOf(ctx.layer),
      source,
    })
  }

  const walk = (list: CSSRuleList | undefined, ctx: Ctx, source: string, depth: number) => {
    if (!list || depth > 24) return
    for (const rule of Array.from(list)) {
      // iframe rules belong to another realm: dispatch on the interface name, never instanceof
      const type = rule.constructor?.name ?? ""
      try {
        if (type === "CSSStyleRule" || rule.type === 1) {
          const r = rule as CSSStyleRule
          const full = ctx.parent ? splitList(r.selectorText).map((p) => resolveNesting(p, ctx.parent)).join(", ") : r.selectorText
          addRule(full, r.style, ctx, source)
          const nested = (r as unknown as { cssRules?: CSSRuleList }).cssRules
          if (nested && nested.length) walk(nested, { ...ctx, parent: full }, source, depth + 1)
        } else if (type === "CSSNestedDeclarations") {
          const st = (rule as unknown as { style?: CSSStyleDeclaration }).style
          if (st && ctx.parent) addRule(ctx.parent, st, ctx, source)
        } else if (type === "CSSMediaRule" || rule.type === 4) {
          const r = rule as CSSMediaRule
          const text = r.media?.mediaText ?? r.conditionText ?? ""
          if (!mediaOk(text)) continue
          walk(r.cssRules, { ...ctx, conditions: [...ctx.conditions, `@media ${text}`] }, source, depth + 1)
        } else if (type === "CSSSupportsRule" || rule.type === 12) {
          const r = rule as CSSSupportsRule
          if (!supportsOk(r.conditionText)) continue
          walk(r.cssRules, { ...ctx, conditions: [...ctx.conditions, `@supports ${r.conditionText}`] }, source, depth + 1)
        } else if (type === "CSSLayerBlockRule") {
          const r = rule as CSSLayerBlockRule
          const name = joinLayer(ctx.layer, r.name || `anon${rules.length}`)
          layerRankOf(name)
          walk(r.cssRules, { ...ctx, layer: name }, source, depth + 1)
        } else if (type === "CSSLayerStatementRule") {
          for (const n of (rule as CSSLayerStatementRule).nameList) layerRankOf(joinLayer(ctx.layer, n))
        } else if (type === "CSSImportRule" || rule.type === 3) {
          const r = rule as CSSImportRule
          if (r.media && r.media.mediaText && !mediaOk(r.media.mediaText)) continue
          let sub: CSSRuleList | undefined
          try {
            sub = r.styleSheet?.cssRules
          } catch {
            sub = undefined
          }
          const layerName = (r as unknown as { layerName?: string | null }).layerName
          walk(sub, { ...ctx, layer: layerName != null ? joinLayer(ctx.layer, layerName || `anon${rules.length}`) : ctx.layer }, source, depth + 1)
        } else if (type === "CSSContainerRule" || type === "CSSScopeRule" || type === "CSSStartingStyleRule") {
          const r = rule as unknown as { cssRules: CSSRuleList; conditionText?: string; start?: string }
          const label = type === "CSSContainerRule" ? `@container ${r.conditionText ?? ""}` : type === "CSSScopeRule" ? `@scope ${r.start ?? ""}` : "@starting-style"
          if (type === "CSSStartingStyleRule") continue
          walk(r.cssRules, { ...ctx, conditions: [...ctx.conditions, label] }, source, depth + 1)
        }
        // @font-face, @keyframes, @property, @page …: not element styles
      } catch {
        // a single odd rule must not break the index
      }
    }
  }

  for (const sh of sheets) {
    let list: CSSRuleList | undefined
    try {
      list = sh.cssRules
    } catch {
      list = undefined
    }
    if (sh.media && sh.media.mediaText && !mediaOk(sh.media.mediaText)) continue
    walk(list, { parent: null, conditions: [], layer: null }, sourceLabel(sh), 0)
  }
  // layer ranks may have been registered late (statement rules after blocks): recompute
  for (const r of rules) r.layerRank = r.layer == null ? Number.MAX_SAFE_INTEGER : layerOrder.indexOf(r.layer)

  // class → parts
  const bySubject = new Map<string, { rule: CssRule; part: SelPart }[]>()
  const byAny = new Map<string, CssRule[]>()
  const generic: { rule: CssRule; part: SelPart }[] = []
  for (const rule of rules) {
    for (const part of rule.parts) {
      if (part.subject.length) {
        const k = part.subject[0]
        const arr = bySubject.get(k)
        if (arr) arr.push({ rule, part })
        else bySubject.set(k, [{ rule, part }])
      } else generic.push({ rule, part })
      for (const cl of part.classes) {
        const arr = byAny.get(cl)
        if (!arr) byAny.set(cl, [rule])
        else if (arr[arr.length - 1] !== rule) arr.push(rule)
      }
    }
  }
  let classList: string[] | null = null

  const safeMatches = (el: Element, sel: string): boolean => {
    if (!sel) return false
    try {
      return el.matches(sel)
    } catch {
      return false
    }
  }

  const memo = new WeakMap<Element, { epoch: number; out: MatchedRule[] }>()
  const matchedRules = (el: Element): MatchedRule[] => {
    const m = memo.get(el)
    if (m && m.epoch === epoch) return m.out
    const candidates: { rule: CssRule; part: SelPart }[] = [...generic]
    for (const cl of Array.from(el.classList)) {
      const arr = bySubject.get(cl)
      if (arr) candidates.push(...arr)
    }
    const best = new Map<CssRule, MatchedRule>()
    for (const { rule, part } of candidates) {
      let hit: MatchedRule | null = null
      if (!part.pseudoEl && !part.state.length) {
        if (safeMatches(el, part.raw)) hit = { rule, part, state: [], pseudoEl: null }
      } else if (part.state.length && !part.pseudoEl && safeMatches(el, part.raw)) {
        hit = { rule, part, state: [], pseudoEl: null }
      } else if (safeMatches(el, part.test)) {
        hit = { rule, part, state: part.state, pseudoEl: part.pseudoEl }
      }
      if (!hit) continue
      const cur = best.get(rule)
      const plain = (x: MatchedRule) => !x.state.length && !x.pseudoEl
      if (!cur || (plain(hit) && !plain(cur)) || (plain(hit) === plain(cur) && maxSpec(hit.part.spec, cur.part.spec) === hit.part.spec && hit.part.spec !== cur.part.spec)) best.set(rule, hit)
    }
    const out = [...best.values()].sort((a, b) => {
      // pseudo-element rules last, then cascade order: layer (unlayered last = wins), specificity, source order
      if (!!a.pseudoEl !== !!b.pseudoEl) return a.pseudoEl ? 1 : -1
      if (a.rule.layerRank !== b.rule.layerRank) return b.rule.layerRank - a.rule.layerRank
      const sa = a.part.spec
      const sb = b.part.spec
      if (sa[0] !== sb[0]) return sb[0] - sa[0]
      if (sa[1] !== sb[1]) return sb[1] - sa[1]
      if (sa[2] !== sb[2]) return sb[2] - sa[2]
      return b.rule.idx - a.rule.idx
    })
    memo.set(el, { epoch, out })
    return out
  }

  const varsReferenced = (el: Element): string[] => {
    const out: string[] = []
    for (const m of matchedRules(el)) {
      if (m.state.length) continue
      for (const d of m.rule.decls) varsIn(d.value, out)
    }
    varsIn(el.getAttribute("style") ?? "", out)
    return out
  }

  const tokenRefs = (el: Element): TokenRef[] => {
    const out: TokenRef[] = []
    const seen = new Set<string>()
    const add = (name: string, prop: string, inherited: boolean, via: "rule" | "inline") => {
      const k = `${name}|${prop}`
      if (seen.has(k)) return
      seen.add(k)
      out.push({ name, prop, inherited, via })
    }
    const declsOf = (node: Element) => {
      const list: { d: CssDecl; via: "rule" | "inline" }[] = []
      const inline = (node as HTMLElement).style
      if (inline && inline.cssText) for (const d of parseDecls(inline.cssText)) list.push({ d, via: "inline" })
      for (const m of matchedRules(node)) if (!m.state.length && !m.pseudoEl) for (const d of m.rule.decls) list.push({ d, via: "rule" })
      return list
    }
    const own = declsOf(el)
    const ownProps = new Set(own.map((x) => x.d.prop))
    for (const { d, via } of own) {
      const names: string[] = []
      varsIn(d.value, names)
      for (const n of names) add(n, d.prop, false, via)
    }
    // inherited text properties: the nearest ancestor declaring each one
    const pending = new Set([...INHERITED_TEXT].filter((p) => !ownProps.has(p)))
    let node = el.parentElement
    let hops = 0
    while (node && pending.size && hops++ < 30) {
      const list = declsOf(node)
      for (const { d, via } of list) {
        if (!pending.has(d.prop)) continue
        const names: string[] = []
        varsIn(d.value, names)
        for (const n of names) add(n, d.prop, true, via)
      }
      for (const { d } of list) pending.delete(d.prop)
      node = node.parentElement
    }
    return out
  }

  return {
    rules,
    matchedRules,
    classRules: (cls) => {
      const subj = (bySubject.get(cls) ?? []).map((x) => x.rule)
      const rest = (byAny.get(cls) ?? []).filter((r) => !subj.includes(r))
      return [...new Set(subj), ...rest]
    },
    varsReferenced,
    tokenRefs,
    availableClasses: () => (classList ??= [...byAny.keys()].sort((a, b) => a.localeCompare(b))),
    hasClass: (cls) => byAny.has(cls),
  }
}
