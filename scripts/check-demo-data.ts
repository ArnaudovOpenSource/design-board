/**
 * check-demo-data — validates a Design Board data root against the contracts in src/shared/types.ts.
 * Written for the synthetic fixture, but it only reads the config + outDir, so it works on real
 * capture output too.
 *
 *   pnpm exec tsx scripts/check-demo-data.ts [config]
 *   (default config: fixtures/demo.config.mjs)
 */
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import sharp from "sharp"
import { loadConfig } from "../src/cli/config"
import { frameId, parseFrameId, slug } from "../src/shared/ids"
import type {
  AuditReport,
  BoardDoc,
  Census,
  CensusRow,
  ComponentsIndex,
  FrameMeta,
  InstanceRecord,
  Manifest,
  PageKind,
  SourceRule,
  TokenCategory,
  TokensFile,
} from "../src/shared/types"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const configPath = resolve(process.argv[2] ?? join(ROOT, "fixtures/demo.config.mjs"))

const errors: string[] = []
let checks = 0
function ok(cond: unknown, msg: string): boolean {
  checks++
  if (!cond) errors.push(msg)
  return Boolean(cond)
}
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v)
const isStr = (v: unknown): v is string => typeof v === "string"
const HEX = /^#[0-9a-f]{6}([0-9a-f]{2})?$/
const PAGE_KINDS: PageKind[] = ["overview", "foundations", "components", "screens", "audit", "references", "proposals"]
const TOKEN_CATS: TokenCategory[] = ["color", "shadow", "radius", "size", "font", "number", "other"]
const SOURCE_RULES: SourceRule[] = ["hex-literal", "rgb-literal", "hsl-literal", "oklch-literal", "arbitrary-color", "arbitrary-text-size", "arbitrary-radius", "arbitrary-spacing", "arbitrary-other", "inline-style", "important"]

/** Start tags with their attributes (attribute values may contain ">"). */
const START_TAG = /<([a-zA-Z][\w-]*)((?:\s+[^\s"'>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*\/?>/g
const ATTR = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g
/** CSS without selectors and at-rule preludes (what precedes each "{"). */
function declarationsOnly(css: string): string {
  return css.replace(/[^{};]+\{/g, "{")
}
function decodeEntities(v: string): string {
  return v.replace(/&(gt|lt|quot|#39|amp);/g, (_, e: string) => ({ gt: ">", lt: "<", quot: '"', "#39": "'", amp: "&" })[e] ?? _)
}
function startTags(html: string): { tag: string; attrs: Record<string, string> }[] {
  const out: { tag: string; attrs: Record<string, string> }[] = []
  for (const m of html.matchAll(START_TAG)) {
    const attrs: Record<string, string> = {}
    // values as the DOM sees them (Chrome serializes ">" in attribute values as "&gt;")
    for (const a of (m[2] ?? "").matchAll(ATTR)) attrs[a[1].toLowerCase()] = decodeEntities(a[2] ?? a[3] ?? a[4] ?? "")
    out.push({ tag: m[1].toLowerCase(), attrs })
  }
  return out
}

const readJson = <T>(p: string): T => JSON.parse(readFileSync(p, "utf8")) as T

async function main() {
  const config = await loadConfig(configPath)
  const out = config.outDir
  ok(existsSync(join(out, "manifest.json")), `manifest.json missing in ${out}`)
  const manifest = readJson<Manifest>(join(out, "manifest.json"))

  // ── manifest ──
  ok(manifest.version === 1, "manifest.version !== 1")
  ok(isStr(manifest.project) && isStr(manifest.capturedAt) && !Number.isNaN(Date.parse(manifest.capturedAt)), "manifest project/capturedAt")
  ok(manifest.baseURL === config.baseURL, "manifest.baseURL differs from config")
  ok(Object.keys(manifest.viewports).join() === Object.keys(config.viewports).join(), "manifest.viewports keys")
  for (const [k, v] of Object.entries(manifest.viewports)) ok(!("userAgent" in v) && isNum(v.width) && isNum(v.height), `viewport ${k} shape`)
  for (const [k, v] of Object.entries(manifest.themes)) ok(isStr(v.label) && (v.colorScheme === "light" || v.colorScheme === "dark") && isStr(v.selector), `theme ${k} shape`)
  for (const [k, v] of Object.entries(manifest.locales)) ok(isStr(v.label) && isStr(v.prefix), `locale ${k} shape`)
  for (const p of manifest.pages) ok(isStr(p.id) && isStr(p.title) && PAGE_KINDS.includes(p.kind), `page ${p.id} shape`)
  for (const kind of PAGE_KINDS) ok(manifest.pages.some((p) => p.kind === kind), `no page of kind ${kind}`)
  ok(Array.isArray(manifest.errors) && isNum(manifest.stats.frames) && isNum(manifest.stats.failed) && isNum(manifest.stats.durationMs), "manifest stats/errors")
  ok(manifest.stats.frames === manifest.frames.length, "stats.frames !== frames.length")

  // expected frame matrix
  let expected = 0
  for (const t of config.targets) {
    const states = [...(t.skipDefault ? [] : [{ id: "default" } as { id: string; viewports?: string[]; themes?: string[]; locales?: string[] }]), ...(t.states ?? [])]
    const tm = manifest.targets.find((x) => x.id === t.id)
    if (!ok(tm, `target ${t.id} missing from manifest`)) continue
    ok(tm!.states.map((s) => s.id).join() === states.map((s) => s.id).join(), `target ${t.id} states order`)
    ok(manifest.pages.some((p) => p.id === t.page && (p.kind === "screens" || p.kind === "components")), `target ${t.id} page ${t.page} not a screens/components page`)
    for (const s of states)
      expected +=
        (s.viewports ?? t.viewports ?? config.defaults.viewports).length * (s.themes ?? t.themes ?? config.defaults.themes).length * (s.locales ?? t.locales ?? config.defaults.locales).length
  }
  ok(manifest.frames.length === expected, `frames: ${manifest.frames.length}, expected ${expected}`)

  // ── frames ──
  const instancesByFrame = new Map<string, InstanceRecord[]>()
  const censusByFrame = new Map<string, Map<string, CensusRow>>()
  const ids = new Set<string>()
  let scrolled = 0
  const assets = new Set<string>()
  for (const f of manifest.frames as FrameMeta[]) {
    const tag = `[${f.id}]`
    ok(!ids.has(f.id), `${tag} duplicate frame id`)
    ids.add(f.id)
    ok(f.id === frameId(f) && parseFrameId(f.id) !== null, `${tag} id does not match its parts`)
    const target = manifest.targets.find((t) => t.id === f.target)
    ok(target?.states.some((s) => s.id === f.state), `${tag} unknown target/state`)
    const vp = manifest.viewports[f.viewport]
    ok(vp && manifest.themes[f.theme] && manifest.locales[f.locale], `${tag} unknown viewport/theme/locale`)
    ok(vp && f.width === vp.width && f.viewportHeight === vp.height, `${tag} width/viewportHeight vs viewport`)
    ok(isNum(f.height) && f.height >= f.viewportHeight && f.height <= config.defaults.maxFrameHeight, `${tag} height ${f.height}`)
    ok(!f.fullPage || f.height > f.viewportHeight, `${tag} fullPage frame is not taller than the viewport`)
    ok(f.url.startsWith(manifest.locales[f.locale]?.prefix ?? "?"), `${tag} url ${f.url} lacks locale prefix`)
    ok(isStr(f.title) && isStr(f.capturedAt) && isNum(f.instanceCount) && (f.fidelity === undefined || (f.fidelity >= 0 && f.fidelity <= 1)), `${tag} scalar fields`)
    for (const p of [f.html, f.thumb, f.thumbSmall, f.original, f.census, f.instances]) ok(p && existsSync(join(out, p)), `${tag} missing file ${p}`)

    // images
    const thumb = await sharp(join(out, f.thumb)).metadata()
    // thumbs are 2x for narrow frames (FrameMeta.thumbScale)
    const ts = f.thumbScale ?? 1
    ok(thumb.width === f.width * ts && thumb.height === f.height * ts, `${tag} thumb ${thumb.width}x${thumb.height} != ${f.width * ts}x${f.height * ts}`)
    const small = await sharp(join(out, f.thumbSmall)).metadata()
    ok(small.format === "webp" && small.width === Math.min(480, f.width), `${tag} small thumb ${small.format} ${small.width}`)
    if (f.original) {
      const orig = await sharp(join(out, f.original)).metadata()
      ok(orig.width === f.width && orig.height === f.viewportHeight, `${tag} original ${orig.width}x${orig.height}`)
    }

    // HTML contract
    const html = readFileSync(join(out, f.html), "utf8")
    ok(/^<!DOCTYPE html>/i.test(html), `${tag} no doctype`)
    ok(!/<script[\s>]/i.test(html), `${tag} has <script>`)
    ok(!/<base[\s>]/i.test(html), `${tag} has <base>`)
    const tags = startTags(html)
    const root = tags[0]
    ok(root?.tag === "html" && root.attrs["data-loupe-frame"] === f.id && root.attrs["data-loupe-vh"] === String(f.viewportHeight), `${tag} <html> frame/vh attributes`)
    const themeSel = manifest.themes[f.theme]?.selector ?? ""
    if (themeSel.startsWith(".")) ok((root?.attrs.class ?? "").split(/\s+/).includes(themeSel.slice(1)), `${tag} <html> lacks class ${themeSel}`)
    const head = html.slice(0, html.indexOf("</head>"))
    const lastStyle = head.lastIndexOf("<style")
    ok(lastStyle >= 0 && head.slice(lastStyle).startsWith('<style id="loupe-freeze"'), `${tag} #loupe-freeze is not the last <style> in <head>`)
    ok(head.includes(`--loupe-vh:${f.viewportHeight / 100}px`), `${tag} --loupe-vh not declared`)
    const seenIds = new Set<string>()
    const instRoots = new Map<string, string[]>()
    let n = 0
    // Design Board's own nodes carry no data-loupe-id by design: #loupe-freeze, serialized adopted sheets, and
    // the content of declarative shadow roots (<template shadowrootmode>)
    let inTemplate = 0
    for (const t of tags) {
      if (t.tag === "template" && t.attrs.shadowrootmode !== undefined) {
        inTemplate++
        continue
      }
      if (t.attrs["data-loupe-id"] === undefined && (t.attrs.id === "loupe-freeze" || t.attrs["data-loupe-adopted"] !== undefined || inTemplate)) continue
      const id = t.attrs["data-loupe-id"]
      ok(id === (n++).toString(36), `${tag} <${t.tag}> data-loupe-id ${id} out of sequence`)
      seenIds.add(id)
      for (const a of Object.keys(t.attrs)) ok(!/^on[a-z]+$/.test(a), `${tag} event handler attribute ${a}`)
      if (t.tag === "link") ok(!/\b(preload|prefetch|modulepreload)\b/.test(t.attrs.rel ?? ""), `${tag} preload/prefetch link`)
      if (t.attrs["data-loupe-scroll"] !== undefined) {
        scrolled++
        ok(/^-?\d+(\.\d+)?,-?\d+(\.\d+)?$/.test(t.attrs["data-loupe-scroll"]), `${tag} bad data-loupe-scroll`)
      }
      for (const v of [t.attrs.href, t.attrs.src]) {
        const m = v && /^\/__loupe\/data\/assets\/([^?#]+)/.exec(v)
        if (m) assets.add(m[1])
      }
      const inst = t.attrs["data-loupe-inst"]
      if (inst !== undefined) {
        const chain = (t.attrs["data-loupe-chain"] ?? "").split(">")
        ok(t.attrs["data-loupe-cmp"] && chain.length <= 6 && chain[chain.length - 1] === t.attrs["data-loupe-cmp"], `${tag} instance ${inst} cmp/chain`)
        instRoots.set(inst, [...(instRoots.get(inst) ?? []), id])
      }
    }
    // declarations only: class names ("min-h-[60vh]") and escaped selectors carry the unit as text
    const frameDecls = html
      .replace(/data-loupe-vh="\d+"/, "")
      .replace(/\sclass="[^"]*"/g, "")
      .replace(/(<style[^>]*>)([\s\S]*?)(<\/style>)/g, (_m, a: string, c: string, b: string) => a + declarationsOnly(c) + b)
    ok(!/\d(?:\.\d+)?(?:vh|dvh|svh|lvh)\b/.test(frameDecls), `${tag} unpinned vh unit in frame`)

    // instances
    const instances = readJson<InstanceRecord[]>(join(out, f.instances!))
    instancesByFrame.set(f.id, instances)
    ok(f.instanceCount === instances.length, `${tag} instanceCount ${f.instanceCount} != ${instances.length}`)
    // only the INNERMOST instance starting at an element is written on it (frame contract): an outer
    // instance sharing its root element (IconButton around Button) has no attribute of its own
    ok(instances.length >= instRoots.size, `${tag} instances.json (${instances.length}) vs data-loupe-inst in html (${instRoots.size})`)
    const idsInHtml = new Set(instRoots.keys())
    for (const i of instances) {
      ok(/^i\d+$/.test(i.id) && i.frame === f.id && isStr(i.cmp) && isStr(i.sig), `${tag} instance ${i.id} scalars`)
      ok(i.chain.length >= 1 && i.chain.length <= 6 && i.chain[i.chain.length - 1] === i.cmp, `${tag} instance ${i.id} chain`)
      const own = instRoots.get(i.id) ?? []
      ok(i.root === i.roots[0] && own.every((r) => i.roots.includes(r)) && (idsInHtml.has(i.id) || i.roots.length > 0), `${tag} instance ${i.id} roots vs html`)
      // 0 × 0 = in the DOM but not rendered (display:none responsive twins): allowed, never an exemplar
      ok(isNum(i.rect.x) && isNum(i.rect.y) && i.rect.w >= 0 && i.rect.h >= 0, `${tag} instance ${i.id} rect ${JSON.stringify(i.rect)}`)
    }

    // census
    const census = readJson<Census>(join(out, f.census!))
    ok(census.frame === f.id && census.rows.length > 0, `${tag} census frame/rows`)
    const rows = new Map<string, CensusRow>()
    for (const r of census.rows) {
      rows.set(r.id, r)
      ok(seenIds.has(r.id), `${tag} census row ${r.id} not in html`)
      ok(r.tag === "html" ? r.p === null : isStr(r.p) && seenIds.has(r.p), `${tag} census row ${r.id} parent`)
      ok(r.r.length === 4 && r.r.every(isNum), `${tag} census row ${r.id} rect`)
      for (const k of ["c", "bg", "bc", "fill", "stroke"] as const) if (r[k] !== undefined) ok(HEX.test(r[k]!), `${tag} census row ${r.id} ${k}=${r[k]}`)
      if (r.t !== undefined) ok(r.t === 1 && isStr(r.tx) && r.tx.length <= 60, `${tag} census row ${r.id} text`)
      if (r.rad !== undefined) ok(/^[\d.]+ [\d.]+ [\d.]+ [\d.]+$/.test(r.rad), `${tag} census row ${r.id} rad`)
      if (r.pad !== undefined) ok(/^[\d.]+ [\d.]+ [\d.]+ [\d.]+$/.test(r.pad), `${tag} census row ${r.id} pad`)
      if (r.gap !== undefined) ok(/^[\d.]+ [\d.]+$/.test(r.gap), `${tag} census row ${r.id} gap`)
      ok(r.lh === undefined || r.lh === null || isNum(r.lh), `${tag} census row ${r.id} lh`)
    }
    censusByFrame.set(f.id, rows)
  }
  ok(scrolled > 0, "no data-loupe-scroll container in any frame")
  for (const a of assets) ok(existsSync(join(out, "assets", a)), `asset ${a} referenced but missing`)
  for (const a of readdirSync(join(out, "assets")).filter((x) => x.endsWith(".css"))) {
    const css = readFileSync(join(out, "assets", a), "utf8")
    ok(!/\d(?:\.\d+)?(?:vh|dvh|svh|lvh)\b/.test(declarationsOnly(css)), `asset ${a} has unpinned vh units`)
  }

  // ── components.json ──
  const components = readJson<ComponentsIndex>(join(out, "components.json"))
  ok(components.version === 1 && components.components.length > 0, "components.json version/empty")
  const instIn = (frame: string, id: string) => instancesByFrame.get(frame)?.find((i) => i.id === id)
  for (const c of components.components) {
    const tag = `[component ${c.name}]`
    ok(["primitive", "composite", "specimen"].includes(c.kind) && Array.isArray(c.files), `${tag} kind/files`)
    // variants are capped (maxVariants): the dropped ones still count in instanceCount
    ok(c.instanceCount >= c.variants.reduce((s, v) => s + v.count, 0), `${tag} instanceCount < Σ variant counts`)
    ok(c.variants.every((v, i, a) => i === 0 || a[i - 1].count >= v.count), `${tag} variants not sorted by count`)
    for (const v of c.variants) {
      const ex = instIn(v.exemplar.frame, v.exemplar.instance)
      // `name` is "Button · ui/button" when two components share a name (`component` is the bare one)
      ok(ex && ex.cmp === (c.component ?? c.name) && ex.sig === v.sig && JSON.stringify(ex.rect) === JSON.stringify(v.exemplar.rect) && v.exemplar.rect.w > 0, `${tag} exemplar ${v.exemplar.frame}/${v.exemplar.instance}`)
      for (const [th, x] of Object.entries(v.themed ?? {})) {
        const ti = instIn(x.frame, x.instance)
        ok(ti && ti.sig === v.sig && parseFrameId(x.frame)?.theme === th, `${tag} themed[${th}] ${x.frame}/${x.instance}`)
      }
      ok(v.frames.length > 0 && v.frames.every((fr) => ids.has(fr)), `${tag} variant frames`)
    }
  }

  // ── tokens.json ──
  const tokens = readJson<TokensFile>(join(out, "tokens.json"))
  ok(tokens.version === 1 && tokens.themes.join() === Object.keys(manifest.themes).join(), "tokens.json version/themes")
  for (const t of tokens.tokens) {
    ok(t.name.startsWith("--") && TOKEN_CATS.includes(t.category) && isStr(t.group) && isNum(t.refs), `[token ${t.name}] scalars`)
    // a token declared only inside component scopes has no theme values (its `scoped` list says where)
    const scopedOnly = !Object.keys(t.values).length && !!t.scoped?.length
    // a theme may not declare the token at all (dark-only tokens); the ones it declares must be complete
    for (const th of scopedOnly ? [] : tokens.themes.filter((x) => t.values[x] !== undefined)) {
      const v = t.values[th]
      ok(v && isStr(v.declared) && isStr(v.resolved) && isStr(v.selector), `[token ${t.name}] values.${th}`)
    }
  }

  // ── audit.json ──
  const audit = readJson<AuditReport>(join(out, "audit.json"))
  ok(audit.version === 1 && !Number.isNaN(Date.parse(audit.generatedAt)), "audit version/generatedAt")
  for (const [k, v] of Object.entries(audit.summary)) ok(isNum(v), `audit.summary.${k}`)
  ok(audit.summary.frames === manifest.frames.length, "audit.summary.frames")
  ok(audit.summary.distinctColors === audit.colors.length && audit.summary.contrastFailures === audit.contrast.length && audit.summary.nearDuplicateClusters === audit.colorClusters.length, "audit summary vs lists")
  const occOk = (o: { frame: string; el: string }) => censusByFrame.get(o.frame)?.has(o.el) ?? false
  for (const c of audit.colors) {
    ok(HEX.test(c.value) && c.oklch.length === 3 && c.oklch.every(isNum) && c.count >= c.frames, `[color ${c.value}] shape`)
    ok(c.samples.every(occOk), `[color ${c.value}] samples point at census rows`)
  }
  const colorSet = new Set(audit.colors.map((c) => c.value))
  for (const cl of audit.colorClusters) ok(cl.values.length > 1 && cl.values.every((v) => colorSet.has(v)) && isNum(cl.maxDelta), `[cluster ${cl.values.join(",")}]`)
  for (const t of audit.type) ok(isStr(t.family) && isNum(t.size) && isNum(t.weight) && t.samples.every(occOk), `[type ${t.family} ${t.size}]`)
  for (const list of [audit.radii, audit.shadows, audit.spacing]) for (const v of list) ok(isStr(v.value) && isNum(v.count) && v.samples.every(occOk), `[value ${v.value}]`)
  for (const c of audit.contrast) ok(occOk(c) && c.ratio < c.required && HEX.test(c.fg) && HEX.test(c.bg), `[contrast ${c.frame}/${c.el}]`)
  for (const k of Object.keys(audit.perFrame)) ok(ids.has(k), `audit.perFrame unknown frame ${k}`)
  for (const fd of audit.source.findings) {
    ok(SOURCE_RULES.includes(fd.rule) && fd.line >= 1, `[finding ${fd.file}:${fd.line}] shape`)
    const file = join(config.projectRoot, fd.file)
    if (existsSync(file)) {
      // a declaration spread over several lines is reported joined, starting on its first line
      const src = readFileSync(file, "utf8").split("\n")[fd.line - 1]?.trim() ?? ""
      // (and a one-line rule "sel { decl }" is reported as the declaration alone)
      ok(src.includes(fd.text.slice(0, 40)) || (src.length > 0 && fd.text.startsWith(src)), `[finding ${fd.file}:${fd.line}] text does not match the source line`)
    }
  }

  // ── references ──
  for (const spec of config.references ?? []) ok(manifest.references.some((g) => g.spec === spec.id), `no reference groups for spec ${spec.id}`)
  for (const g of manifest.references) {
    ok(g.id.startsWith(`${g.spec}--`) && g.id === `${g.spec}--${slug(g.id.slice(g.spec.length + 2))}`, `[ref ${g.id}] id`)
    ok(manifest.pages.some((p) => p.id === g.page && p.kind === "references") && isNum(g.width) && g.images.length > 0, `[ref ${g.id}] page/width/images`)
    for (const img of g.images) {
      ok(existsSync(join(out, img.file)) && existsSync(join(out, img.small)), `[ref ${g.id}] missing ${img.file}`)
      const meta = await sharp(join(out, img.file)).metadata()
      // the webp is 2x the display size (1x when the source was smaller)
      ok((meta.width === img.width * 2 && meta.height === img.height * 2) || (meta.width === img.width && meta.height === img.height), `[ref ${g.id}] ${img.file} size`)
    }
  }

  // ── board document (optional) ──
  if (existsSync(config.boardFile)) {
    const board = readJson<BoardDoc>(config.boardFile)
    const pageIds = new Set(manifest.pages.map((p) => p.id))
    ok(board.version === 1 && Array.isArray(board.notes) && Array.isArray(board.comments) && Array.isArray(board.tokenSets) && Array.isArray(board.proposals), "board doc shape")
    for (const n of board.notes) ok(pageIds.has(n.page) && [n.x, n.y, n.w, n.h].every(isNum) && isStr(n.text), `[note ${n.id}]`)
    for (const c of board.comments) {
      ok(pageIds.has(c.page) && c.messages.length > 0, `[comment ${c.id}] page/messages`)
      if (c.anchor.kind === "frame") ok(ids.has(c.anchor.frame) && c.anchor.node === `frame:${c.anchor.frame}` && (!c.anchor.el || censusByFrame.get(c.anchor.frame)?.has(c.anchor.el)), `[comment ${c.id}] frame anchor`)
    }
    const tokenNames = new Set(tokens.tokens.map((t) => t.name))
    for (const ts of board.tokenSets)
      for (const [th, o] of Object.entries(ts.overrides)) ok(th in manifest.themes && Object.keys(o).every((k) => tokenNames.has(k)), `[token set ${ts.id}] overrides.${th}`)
    ok(board.activeTokenSet === null || board.tokenSets.some((t) => t.id === board.activeTokenSet), "board.activeTokenSet")
  }

  const sum = audit.summary
  console.log(
    `[check] ${checks} checks · ${manifest.frames.length} frames · ${tokens.tokens.length} tokens · ${components.components.length} components · ${manifest.references.length} reference groups\n` +
      `[check] audit: ${sum.distinctColors} colors (${audit.colors.filter((c) => c.tokens.length).length} on-token, ${sum.offTokenColors} off-token), ${sum.nearDuplicateClusters} clusters, ${sum.contrastFailures} contrast failures, ${sum.sourceFindings} source findings`,
  )
  if (errors.length) {
    console.error(`[check] ${errors.length} problem(s):`)
    for (const e of errors.slice(0, 50)) console.error(`  - ${e}`)
    process.exit(1)
  }
  console.log("[check] OK")
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
