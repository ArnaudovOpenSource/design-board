/**
 * Resources of frozen frames: stylesheets, fonts, images and sprites become content-addressed files
 * under `assets/` (sha1 of the bytes), referenced as `/__loupe/data/assets/<file>`.
 *
 * Stylesheets are fetched (the page's own response first, else the capture context's request client
 * with its cookies), `@import`s are inlined, every `url()` is rewritten to an asset, and viewport
 * units are pinned: `Nvh|dvh|svh|lvh` → `calc(var(--loupe-vh) * N)` so a tall full-page frame lays
 * out like the original viewport. A URL is fetched once per run; assets are never deleted here
 * (`design-board gc` cleans).
 */
import { createHash } from "node:crypto"
import { existsSync } from "node:fs"
import { join } from "node:path"
import type { APIRequestContext, Response } from "playwright"
import postcss from "postcss"
import { DATA_URL } from "../shared/types"
import { printableUrl, writeAtomic } from "./fsutil"

export interface FetchContext {
  /** Responses the page received, by URL (bodies are read while the page is still open). */
  responses?: Map<string, Response>
  /** The capture context's request client (shares its cookies). */
  request?: APIRequestContext
  /** Collects frame warnings. */
  warn(message: string): void
  /**
   * Media features that differ between the capture and the board's iframe (hover, pointer,
   * prefers-*, height, orientation …) are evaluated in the live page and baked into the CSS.
   * `key` identifies the media environment (viewport size, touch, color scheme …).
   */
  media?: { key: string; evaluate(groups: string[]): Promise<boolean[]> }
}

export interface AssetRef {
  /** "assets/<sha1>.<ext>" (relative to the data root) */
  file: string
  /** "/__loupe/data/assets/<sha1>.<ext>" */
  url: string
}

type Fetched = { body: Buffer; type: string; finalUrl: string }

const EXT_BY_TYPE: Record<string, string> = {
  "text/css": "css",
  "font/woff2": "woff2",
  "application/font-woff2": "woff2",
  "font/woff": "woff",
  "application/font-woff": "woff",
  "application/x-font-woff": "woff",
  "font/ttf": "ttf",
  "font/sfnt": "ttf",
  "application/x-font-ttf": "ttf",
  "application/x-font-truetype": "ttf",
  "font/otf": "otf",
  "application/x-font-opentype": "otf",
  "application/vnd.ms-fontobject": "eot",
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/webp": "webp",
  "image/avif": "avif",
  "image/gif": "gif",
  "image/svg+xml": "svg",
  "image/x-icon": "ico",
  "image/vnd.microsoft.icon": "ico",
  "image/bmp": "bmp",
  "video/mp4": "mp4",
  "video/webm": "webm",
}

const KNOWN_EXT = new Set(["css", "woff2", "woff", "ttf", "otf", "eot", "png", "jpg", "jpeg", "webp", "avif", "gif", "svg", "ico", "bmp", "mp4", "webm"])

function extensionFor(type: string, url: string, body: Buffer): string {
  const t = type.split(";")[0].trim().toLowerCase()
  if (EXT_BY_TYPE[t]) return EXT_BY_TYPE[t]
  // sniff a few magic numbers (dev servers sometimes answer application/octet-stream)
  const b = body
  if (b.length > 12) {
    if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "png"
    if (b[0] === 0xff && b[1] === 0xd8) return "jpg"
    if (b.toString("ascii", 0, 4) === "wOF2") return "woff2"
    if (b.toString("ascii", 0, 4) === "wOFF") return "woff"
    if (b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WEBP") return "webp"
    if (b.toString("ascii", 4, 12) === "ftypavif") return "avif"
    if (b.toString("ascii", 0, 3) === "GIF") return "gif"
  }
  try {
    const m = /\.([a-z0-9]{2,5})$/i.exec(new URL(url).pathname)
    if (m && KNOWN_EXT.has(m[1].toLowerCase())) return m[1].toLowerCase() === "jpeg" ? "jpg" : m[1].toLowerCase()
  } catch {}
  if (/^\s*</.test(b.toString("utf8", 0, 64)) && b.toString("utf8", 0, 512).includes("<svg")) return "svg"
  return "bin"
}

function sha1(data: string | Buffer): string {
  return createHash("sha1").update(data).digest("hex")
}

// ── CSS scanning ─────────────────────────────────────────────────────────────────────────────────

function isIdentChar(c: string | undefined): boolean {
  return !!c && /[\w\-\\]/.test(c)
}

function scanString(css: string, i: number): number {
  const q = css[i]
  let j = i + 1
  while (j < css.length) {
    const c = css[j]
    if (c === "\\") {
      j += 2
      continue
    }
    if (c === q || c === "\n") return j + 1
    j++
  }
  return j
}

/** From just after "url(": returns the end index (after ")") and the URL inside, unquoted/unescaped. */
function scanUrl(css: string, i: number): { end: number; inner: string } {
  let j = i
  while (j < css.length && /\s/.test(css[j])) j++
  if (css[j] === '"' || css[j] === "'") {
    const e = scanString(css, j)
    const inner = css.slice(j + 1, e - 1).replace(/\\(.)/g, "$1")
    let k = e
    while (k < css.length && css[k] !== ")") k++
    return { end: Math.min(k + 1, css.length), inner }
  }
  let k = j
  let inner = ""
  while (k < css.length && css[k] !== ")") {
    if (css[k] === "\\" && k + 1 < css.length) {
      inner += css[k + 1]
      k += 2
      continue
    }
    inner += css[k]
    k++
  }
  return { end: Math.min(k + 1, css.length), inner: inner.trim() }
}

interface WalkCtx {
  /** At-rule name while inside its prelude ("media", "import" …), else null. */
  at: string | null
  /** No unit pinning here (at-rule preludes, @property blocks). */
  noPin: boolean
}

/**
 * Walks CSS text, keeping comments and strings verbatim, handing `url(...)` tokens and plain code
 * segments to the visitor. Tracks at-rule preludes and the block stack (for @property).
 */
function walkCss(css: string, visit: { url(raw: string, inner: string, ctx: WalkCtx): string; code(text: string, ctx: WalkCtx): string }): string {
  let out = ""
  let i = 0
  let start = 0
  let at: string | null = null
  const stack: string[] = []
  let inProperty = 0
  const ctx = (): WalkCtx => ({ at, noPin: at !== null || inProperty > 0 })
  const flush = (end: number) => {
    if (end > start) out += visit.code(css.slice(start, end), ctx())
    start = end
  }
  const n = css.length
  while (i < n) {
    const c = css[i]
    if (c === "/" && css[i + 1] === "*") {
      flush(i)
      const e = css.indexOf("*/", i + 2)
      const end = e < 0 ? n : e + 2
      out += css.slice(i, end)
      i = start = end
      continue
    }
    if (c === '"' || c === "'") {
      flush(i)
      const end = scanString(css, i)
      out += css.slice(i, end)
      i = start = end
      continue
    }
    if ((c === "u" || c === "U") && css.slice(i, i + 4).toLowerCase() === "url(" && !isIdentChar(css[i - 1])) {
      flush(i)
      const { end, inner } = scanUrl(css, i + 4)
      out += visit.url(css.slice(i, end), inner, ctx())
      i = start = end
      continue
    }
    if (c === "@" && at === null) {
      flush(i)
      const m = /^@([\w-]+)/.exec(css.slice(i, i + 80))
      at = m ? m[1].toLowerCase() : ""
      i += m ? m[0].length : 1
      continue
    }
    if (c === "{") {
      flush(i + 1)
      const kind = at ?? "rule"
      stack.push(kind)
      if (kind === "property") inProperty++
      at = null
      i++
      continue
    }
    if (c === "}") {
      flush(i + 1)
      const kind = stack.pop()
      if (kind === "property") inProperty--
      at = null
      i++
      continue
    }
    if (c === ";" && at !== null) {
      flush(i + 1)
      at = null
      i++
      continue
    }
    i++
  }
  flush(n)
  return out
}

const VU = /(?<![\w.\-#\\])([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)([sld]?(?:vh|vb|vmin|vmax))(?![\w\\-])/gi

/** `100vh` → `calc(var(--loupe-vh) * 100)` (also dvh/svh/lvh/vb; vmin/vmax via min()/max() with 1vw). */
export function pinViewportUnits(s: string): string {
  return s.replace(VU, (m, num: string, unit: string) => {
    let u = unit.toLowerCase()
    if (u.length > 2 && /^[sld]/.test(u) && u !== "vmin" && u !== "vmax") u = u.slice(1)
    if (u === "vh" || u === "vb") return `calc(var(--loupe-vh) * ${num})`
    if (u === "vmin") return `calc(min(1vw, var(--loupe-vh)) * ${num})`
    if (u === "vmax") return `calc(max(1vw, var(--loupe-vh)) * ${num})`
    return m
  })
}

/** `@import` rules at the start of a stylesheet (where they are valid). */
function parseImports(css: string): { start: number; end: number; href: string; layer?: string | true; supports?: string; media?: string }[] {
  const out: { start: number; end: number; href: string; layer?: string | true; supports?: string; media?: string }[] = []
  let i = 0
  const n = css.length
  for (;;) {
    while (i < n && /\s/.test(css[i])) i++
    if (css.startsWith("/*", i)) {
      const e = css.indexOf("*/", i + 2)
      i = e < 0 ? n : e + 2
      continue
    }
    const lower = css.slice(i, i + 10).toLowerCase()
    if (lower.startsWith("@charset") || (lower.startsWith("@layer") && /^@layer[^{;]*;/i.test(css.slice(i, i + 400)))) {
      const e = css.indexOf(";", i)
      if (e < 0) break
      i = e + 1
      continue
    }
    if (!lower.startsWith("@import")) break
    const start = i
    let j = i + 7
    // find the terminating ";" outside strings/parens
    let depth = 0
    while (j < n) {
      const c = css[j]
      if (c === '"' || c === "'") {
        j = scanString(css, j)
        continue
      }
      if (c === "(") depth++
      else if (c === ")") depth--
      else if (c === ";" && depth <= 0) break
      j++
    }
    const prelude = css.slice(i + 7, j).trim()
    const end = Math.min(j + 1, n)
    i = end
    let href = ""
    let rest = prelude
    const sm = /^(["'])((?:\\.|(?!\1).)*)\1/.exec(rest)
    if (sm) {
      href = sm[2]
      rest = rest.slice(sm[0].length)
    } else if (/^url\(/i.test(rest)) {
      const u = scanUrl(rest, 4)
      href = u.inner
      rest = rest.slice(u.end)
    } else continue
    rest = rest.trim()
    const rec: { start: number; end: number; href: string; layer?: string | true; supports?: string; media?: string } = { start, end, href }
    const lm = /^layer(?:\(([^)]*)\))?/i.exec(rest)
    if (lm) {
      rec.layer = lm[1] ? lm[1].trim() : true
      rest = rest.slice(lm[0].length).trim()
    }
    if (/^supports\(/i.test(rest)) {
      let d = 0
      let k = 8
      for (; k < rest.length; k++) {
        if (rest[k] === "(") d++
        else if (rest[k] === ")") {
          d--
          if (d === 0) break
        }
      }
      rec.supports = rest.slice(8, k + 1)
      rest = rest.slice(k + 1).trim()
    }
    if (rest) rec.media = rest
    out.push(rec)
  }
  return out
}

function skipUrl(raw: string): boolean {
  return !raw || /^(data:|#|about:|blob:|javascript:|%23)/i.test(raw.trim())
}

function resolveUrl(raw: string, base: string): { url: string; hash: string } | null {
  if (skipUrl(raw)) return null
  try {
    const u = new URL(raw.trim(), base)
    if (!/^https?:$/.test(u.protocol)) return null
    const hash = u.hash
    u.hash = ""
    return { url: u.href, hash }
  } catch {
    return null
  }
}

// ── media features baked at capture time ─────────────────────────────────────────────────────────
// Width stays live (frame width = viewport width); everything that depends on the device, the
// user's preferences or the viewport height is decided by the capture environment.

const FROZEN_FEATURE =
  /(?<![\w-])(?:(?:any-)?(?:hover|pointer)|prefers-(?:color-scheme|reduced-motion|reduced-transparency|reduced-data|contrast)|forced-colors|inverted-colors|orientation|(?:min-|max-)?(?:device-)?(?:height|aspect-ratio))(?![\w-])/i
const MEDIA_GROUP = /\(([^()]*)\)/g
const MEDIA_TRUE = "(min-width: 0px)"
const MEDIA_FALSE = "(max-width: 0px)"

/** Innermost "( … )" groups of a media prelude that test a frozen feature. */
export function frozenMediaGroups(prelude: string): string[] {
  const out: string[] = []
  MEDIA_GROUP.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = MEDIA_GROUP.exec(prelude))) {
    const g = m[1].trim()
    if (FROZEN_FEATURE.test(g)) out.push(g)
  }
  return out
}

function bakeMediaPrelude(prelude: string, values: Map<string, boolean>): string {
  return prelude.replace(MEDIA_GROUP, (m, inner: string) => {
    const v = values.get(inner.trim())
    return v === undefined ? m : v ? MEDIA_TRUE : MEDIA_FALSE
  })
}

// ── focus, frozen ────────────────────────────────────────────────────────────────────────────────
// The freeze marks the focused element data-loupe-focus("visible") and its ancestors
// data-loupe-focus-within; every selector using :focus / :focus-visible / :focus-within gets an
// alternative with those attributes, so focus rings of a captured state survive. Occurrences inside
// :not() are left alone (the alternative would invert their meaning).

/** The selector with focus pseudo-classes swapped for the freeze attributes, or null. */
export function focusAlternative(sel: string): string | null {
  let out = ""
  let changed = false
  const inNot: boolean[] = []
  for (let i = 0; i < sel.length; i++) {
    const c = sel[i]
    if (c === "\\") {
      out += sel.slice(i, i + 2)
      i++
      continue
    }
    if (c === '"' || c === "'") {
      const end = scanString(sel, i)
      out += sel.slice(i, end)
      i = end - 1
      continue
    }
    if (c === "(") {
      inNot.push(/:not$/i.test(out))
      out += c
      continue
    }
    if (c === ")") {
      inNot.pop()
      out += c
      continue
    }
    if (c === ":" && sel[i + 1] !== ":" && sel[i - 1] !== ":") {
      const m = /^:focus(-visible|-within)?(?![\w-])/i.exec(sel.slice(i, i + 16))
      if (m) {
        if (inNot.some(Boolean)) return null
        const kind = (m[1] ?? "").toLowerCase()
        out += kind === "-visible" ? '[data-loupe-focus="visible"]' : kind === "-within" ? "[data-loupe-focus-within]" : "[data-loupe-focus]"
        i += m[0].length - 1
        changed = true
        continue
      }
    }
    out += c
  }
  return changed ? out : null
}

function addFocusAlternatives(css: string): string {
  if (!/:focus/i.test(css)) return css
  try {
    const root = postcss.parse(css)
    root.walkRules((rule) => {
      if (!/:focus/i.test(rule.selector)) return
      const extra: string[] = []
      for (const sel of rule.selectors) {
        const alt = focusAlternative(sel)
        if (alt) extra.push(alt)
      }
      if (extra.length) rule.selector = `${rule.selector}, ${extra.join(", ")}`
    })
    return root.toString()
  } catch {
    return css
  }
}

// ── the asset store ──────────────────────────────────────────────────────────────────────────────

export class AssetStore {
  private memo = new Map<string, Promise<AssetRef | { error: string }>>()
  private mediaValues = new Map<string, boolean>()
  private active = 0
  private queue: (() => void)[] = []

  constructor(
    private outDir: string,
    private opts: { maxParallel?: number; timeoutMs?: number } = {},
  ) {}

  private async slot<T>(fn: () => Promise<T>): Promise<T> {
    const max = this.opts.maxParallel ?? 12
    if (this.active >= max) await new Promise<void>((r) => this.queue.push(r))
    this.active++
    try {
      return await fn()
    } finally {
      this.active--
      this.queue.shift()?.()
    }
  }

  /** Bytes of a URL: the page's own response, else the context's request client, else plain fetch. */
  async fetch(url: string, fx: FetchContext): Promise<Fetched | null> {
    return this.slot(async () => {
      const timeout = this.opts.timeoutMs ?? 20_000
      const cached = fx.responses?.get(url)
      if (cached) {
        try {
          const status = cached.status()
          if (status >= 200 && status < 300) {
            const body = await cached.body()
            return { body, type: cached.headers()["content-type"] ?? "", finalUrl: url }
          }
        } catch {
          // body evicted or page closed: fall through
        }
      }
      if (fx.request) {
        try {
          const res = await fx.request.get(url, { timeout, failOnStatusCode: false, maxRedirects: 5 })
          if (res.ok()) return { body: await res.body(), type: res.headers()["content-type"] ?? "", finalUrl: res.url() }
        } catch {
          // context closed or network error: fall through
        }
      }
      try {
        const res = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(timeout) })
        if (res.ok) return { body: Buffer.from(await res.arrayBuffer()), type: res.headers.get("content-type") ?? "", finalUrl: res.url || url }
      } catch {}
      return null
    })
  }

  private async store(data: Buffer | string, ext: string): Promise<AssetRef> {
    const name = `${sha1(data)}.${ext}`
    const file = join(this.outDir, "assets", name)
    if (!existsSync(file)) await writeAtomic(file, typeof data === "string" ? data : new Uint8Array(data))
    return { file: `assets/${name}`, url: `${DATA_URL}assets/${name}` }
  }

  /** Memoise successes only: a failure (a 5xx or timeout while the dev server compiles) is retried by
   *  the next frame with its own page and request context instead of poisoning the whole run. */
  private remember(key: string, p: Promise<AssetRef | { error: string }>): Promise<AssetRef | { error: string }> {
    this.memo.set(key, p)
    void p.then(
      (v) => {
        if ("error" in v && this.memo.get(key) === p) this.memo.delete(key)
      },
      () => {
        if (this.memo.get(key) === p) this.memo.delete(key)
      },
    )
    return p
  }

  /** An image, font, sprite … → asset (memoised per URL for the whole run). */
  binary(url: string, fx: FetchContext): Promise<AssetRef | { error: string }> {
    const key = `bin ${url}`
    const hit = this.memo.get(key)
    if (hit) return hit
    return this.remember(
      key,
      (async () => {
        let got = await this.fetch(url, fx)
        if (!got) {
          await new Promise((r) => setTimeout(r, 400)) // one quick retry: compiles finish, sockets reset
          got = await this.fetch(url, fx)
        }
        if (!got) return { error: `could not fetch ${printableUrl(url)}` }
        return this.store(got.body, extensionFor(got.type, got.finalUrl, got.body))
      })(),
    )
  }

  /** A stylesheet → processed CSS asset (imports inlined, url()s rewritten, viewport units pinned). */
  stylesheet(url: string, fx: FetchContext): Promise<AssetRef | { error: string }> {
    const key = `css ${url} ${fx.media?.key ?? ""}`
    const hit = this.memo.get(key)
    if (hit) return hit
    return this.remember(
      key,
      (async () => {
        let got = await this.fetch(url, fx)
        if (!got) {
          await new Promise((r) => setTimeout(r, 400))
          got = await this.fetch(url, fx)
        }
        if (!got) return { error: `could not fetch stylesheet ${printableUrl(url)}` }
        const css = await this.processCss(got.body.toString("utf8"), got.finalUrl || url, fx, new Set([url]))
        return this.store(css, "css")
      })(),
    )
  }

  /** CSS text (a stylesheet or a <style> block) relative to `base`. */
  async processCss(css: string, base: string, fx: FetchContext, seen: Set<string> = new Set()): Promise<string> {
    css = css.replace(/^﻿/, "").replace(/\/\*[#@]\s*sourceMappingURL=[^*]*\*\//g, "")
    const imports = parseImports(css)
    // imports are inlined in place, so leading @charset/@layer order statements keep their position
    const parts: string[] = []
    let pos = 0
    for (const imp of imports) {
      parts.push(await this.rewriteUrls(css.slice(pos, imp.start), base, fx))
      parts.push(await this.inlineImport(imp, base, fx, seen))
      pos = imp.end
    }
    parts.push(await this.rewriteUrls(css.slice(pos), base, fx))
    return addFocusAlternatives(parts.join(""))
  }

  private async inlineImport(
    imp: { href: string; layer?: string | true; supports?: string; media?: string },
    base: string,
    fx: FetchContext,
    seen: Set<string>,
  ): Promise<string> {
    const abs = resolveUrl(imp.href, base)?.url
    let block: string | null = null
    if (abs && !seen.has(abs)) {
      const got = await this.fetch(abs, fx)
      if (got) block = (await this.processCss(got.body.toString("utf8"), got.finalUrl || abs, fx, new Set([...seen, abs]))).replace(/^\s*@charset\s+[^;]+;/i, "")
      else fx.warn(`could not fetch @import ${printableUrl(abs)}`)
    }
    if (block === null) {
      // keep the import, with an absolute URL
      const conds = [imp.layer === true ? "layer" : imp.layer ? `layer(${imp.layer})` : "", imp.supports ? `supports${imp.supports}` : "", imp.media ?? ""].filter(Boolean).join(" ")
      return `@import url("${abs ?? imp.href}")${conds ? " " + conds : ""};`
    }
    if (imp.media) block = `@media ${imp.media} {\n${block}\n}`
    if (imp.supports) block = `@supports ${imp.supports} {\n${block}\n}`
    if (imp.layer) block = imp.layer === true ? `@layer {\n${block}\n}` : `@layer ${imp.layer} {\n${block}\n}`
    return `\n${block}\n`
  }

  /** Evaluate media groups in the live page (memoised per media environment). */
  private async mediaFor(groups: Set<string>, fx: FetchContext): Promise<Map<string, boolean>> {
    const out = new Map<string, boolean>()
    if (!fx.media || !groups.size) return out
    const k = fx.media.key
    const missing = [...groups].filter((g) => !this.mediaValues.has(`${k}\u0000${g}`))
    if (missing.length) {
      try {
        const res = await fx.media.evaluate(missing)
        missing.forEach((g, i) => this.mediaValues.set(`${k}\u0000${g}`, !!res[i]))
      } catch {
        return out // page gone: leave the queries live
      }
    }
    for (const g of groups) {
      const v = this.mediaValues.get(`${k}\u0000${g}`)
      if (v !== undefined) out.set(g, v)
    }
    return out
  }

  /** Rewrite every url() of `css` (relative to `base`) to assets, pin viewport units, bake device media features. */
  async rewriteUrls(css: string, base: string, fx: FetchContext): Promise<string> {
    const wanted = new Map<string, Promise<AssetRef | { error: string }>>()
    const groups = new Set<string>()
    walkCss(css, {
      url: (raw, inner, ctx) => {
        if (ctx.at === "namespace" || ctx.at === "import") return raw
        const r = resolveUrl(inner, base)
        if (r && !wanted.has(r.url)) wanted.set(r.url, this.binary(r.url, fx))
        return raw
      },
      code: (t, ctx) => {
        if (ctx.at === "media") for (const g of frozenMediaGroups(t)) groups.add(g)
        return t
      },
    })
    const resolved = new Map<string, AssetRef | { error: string }>()
    await Promise.all([...wanted].map(async ([u, p]) => resolved.set(u, await p)))
    const media = await this.mediaFor(groups, fx)
    const warned = new Set<string>()
    return walkCss(css, {
      url: (raw, inner, ctx) => {
        if (ctx.at === "namespace" || ctx.at === "import") return raw
        const r = resolveUrl(inner, base)
        if (!r) return raw
        const got = resolved.get(r.url)
        if (got && "url" in got) return `url("${got.url}${r.hash}")`
        if (got && "error" in got && !warned.has(r.url)) {
          warned.add(r.url)
          fx.warn(got.error)
        }
        return `url("${(r.url + r.hash).replace(/"/g, "%22")}")`
      },
      code: (t, ctx) => {
        if (ctx.at === "media" && media.size) return bakeMediaPrelude(t, media)
        return ctx.noPin ? t : pinViewportUnits(t)
      },
    })
  }
}
