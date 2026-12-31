/**
 * `design-board capture`: every target × state × viewport × theme × locale of the running app becomes a
 * frozen, script-free frame (frames/<id>.html) plus a live screenshot, a 1x render, instance rects,
 * a census and a fidelity score. Then components.json, tokens.json, references, audit.json and the
 * manifest (written atomically, merged with earlier frames when the run was filtered).
 */
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs"
import { mkdir, readFile, readdir, stat, unlink } from "node:fs/promises"
import { join } from "node:path"
import type { Browser, Page } from "playwright"
import { runAudit } from "../audit/index"
import { frameId, isValidId } from "../shared/ids"
import type {
  CaptureError,
  FrameMeta,
  InstanceRecord,
  Manifest,
  ResolvedConfig,
  StateSpec,
  StepContext,
  TargetMeta,
  TargetSpec,
} from "../shared/types"
import { errorMessage, launchBrowser, NetworkTracker, newCaptureContext, runInpage, Sessions, settle, withTimeout } from "./browser"
import { buildComponentsIndex, globToRegExp } from "./components-index"
import { scanComponents } from "./components-scan"
import { written, writeAtomic, writeJsonAtomic } from "./fsutil"
import { ingestReferences } from "./references"
import { renderPass } from "./render"
import { AssetStore, type FetchContext } from "./resources"
import { startStaticServer, type StaticServer } from "./static-server"
import { extractTokens } from "./tokens"
import { allFrames, dropStash, mutateExtras, putBack, readExtras, settleStash, stashFrame, type Stash } from "../versions/index"

export interface CaptureOptions {
  /** Target ids, "target:state", globs ("plan*"). */
  only?: string[]
  viewports?: string[]
  themes?: string[]
  locales?: string[]
  concurrency?: number
  /** Default true: thumbnails, census, instance rects, fidelity. */
  render?: boolean
  /** Default true: audit.json at the end. */
  audit?: boolean
  log?: (msg: string) => void
}

/** The default state of every target (frozen right after navigation + prepare). */
interface StateLike {
  id: string
  title: string
  run?: StateSpec["run"]
  viewports?: string[]
  themes?: string[]
  locales?: string[]
  fullPage?: boolean | "inner"
  scroller?: string
  settleMs?: number
  chain?: boolean
  notes?: string
}

interface Step {
  state: StateLike
  /** false: replayed only to reach a chained state */
  capture: boolean
  id: string
}

/** One navigation: a fresh context and page, then the steps in order (chained states continue). */
interface Unit {
  key: string
  target: TargetSpec
  session: string
  viewport: string
  theme: string
  locale: string
  steps: Step[]
}

interface FreezeResult {
  html: string
  baseURL: string
  resources: { token: string; url: string; kind: "css" | "bin"; ctx: "attr" | "css"; hash: string }[]
  styles: { token: string; css: string; svg?: boolean }[]
  instances: InstanceRecord[]
  fullPage: boolean
  scrolls: boolean
  height: number
  /** uncapped height the content needs */
  contentHeight: number
  /** the frame grew by an inner scroller */
  expanded: boolean
  documentTitle: string
  elements: number
  fibers: boolean
  ownerMode?: boolean
  warnings: string[]
}

/** shape.js: the live page before capture */
interface PageShape {
  scrolls: boolean
  /** description of a fixed box covering the viewport, or null */
  overlay: string | null
  height: number
}

const DATA_DIRS = ["frames", "assets", "originals", "thumbs", "census", "instances", "errors"]
const DEFAULT_STATE_TITLE = "Default"
/** DESIGNS_JOB_SECONDS: more time for a page that draws 3D without a graphics card */
const JOB_TIMEOUT_MS = (Number(process.env.DESIGNS_JOB_SECONDS) || 90) * 1000

// ── manifest helpers (also used by the CLI) ──────────────────────────────────────────────────────

/** One capture per data root at a time: parallel runs would overwrite each other's manifest.
 *  Waits for a live holder; takes over a lock left by a dead process. `wait: false` throws instead. */
export async function acquireCaptureLock(out: string, log: (m: string) => void, opts: { wait?: boolean } = {}): Promise<() => void> {
  const file = join(out, ".capture.lock")
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0)
      return true
    } catch (err) {
      return (err as NodeJS.ErrnoException).code === "EPERM"
    }
  }
  let announced = false
  for (;;) {
    try {
      writeFileSync(file, String(process.pid), { flag: "wx" })
      const release = () => {
        try {
          if (readFileSync(file, "utf8") === String(process.pid)) unlinkSync(file)
        } catch {}
      }
      process.once("exit", release)
      return release
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err
    }
    let holder = 0
    try {
      holder = Number(readFileSync(file, "utf8").trim())
    } catch {
      continue
    }
    if (!holder || !alive(holder)) {
      try {
        unlinkSync(file)
      } catch {}
      continue
    }
    if (opts.wait === false) throw new Error("a capture is running — try again when it has finished")
    if (!announced) log(`[capture] another capture (pid ${holder}) is writing ${out} — waiting for it to finish`)
    announced = true
    await new Promise((r) => setTimeout(r, 3000))
  }
}

export async function readManifest(outDir: string): Promise<Manifest | null> {
  const file = join(outDir, "manifest.json")
  if (!existsSync(file)) return null
  try {
    const m = JSON.parse(await readFile(file, "utf8")) as Manifest
    return m && m.version === 1 && Array.isArray(m.frames) ? m : null
  } catch {
    return null
  }
}

export async function writeManifest(outDir: string, m: Manifest): Promise<void> {
  await writeJsonAtomic(join(outDir, "manifest.json"), m, true)
}

function allStates(t: TargetSpec): StateLike[] {
  return [{ id: "default", title: DEFAULT_STATE_TITLE }, ...(t.states ?? [])]
}

export function targetsMeta(config: ResolvedConfig): TargetMeta[] {
  return config.targets.map((t) => {
    const states = (t.skipDefault ? [] : [{ id: "default", title: DEFAULT_STATE_TITLE } as StateLike]).concat(t.states ?? [])
    const meta: TargetMeta = {
      id: t.id,
      page: t.page,
      section: t.section,
      title: t.title,
      path: t.path,
      states: states.map((s) => (s.notes ? { id: s.id, title: s.title, notes: s.notes } : { id: s.id, title: s.title })),
    }
    if (t.notes) meta.notes = t.notes
    if (t.tags?.length) meta.tags = t.tags
    if (t.tokenSet) meta.tokenSet = t.tokenSet
    if (t.column) meta.column = t.column
    return meta
  })
}

/** A manifest shell from the config (no frames). */
export function manifestFromConfig(config: ResolvedConfig, prev?: Manifest | null): Manifest {
  const viewports: Manifest["viewports"] = {}
  for (const [id, v] of Object.entries(config.viewports)) {
    const { userAgent: _ua, ...rest } = v
    viewports[id] = rest
  }
  const themes: Manifest["themes"] = {}
  for (const [id, t] of Object.entries(config.themes)) themes[id] = { label: t.label ?? id, colorScheme: t.colorScheme, selector: t.selector }
  const locales: Manifest["locales"] = {}
  for (const [id, l] of Object.entries(config.locales)) locales[id] = { label: l.label ?? id, prefix: l.prefix }
  return {
    version: 1,
    project: config.name,
    capturedAt: prev?.capturedAt ?? new Date().toISOString(),
    baseURL: config.baseURL,
    viewports,
    themes,
    locales,
    pages: config.pages,
    targets: targetsMeta(config),
    frames: prev?.frames ?? [],
    references: prev?.references ?? [],
    stats: prev?.stats ?? { frames: prev?.frames.length ?? 0, failed: prev?.errors.length ?? 0, durationMs: 0 },
    errors: prev?.errors ?? [],
  }
}

/** Frames in board order: config target order, then state, viewport, theme, locale order. */
function sortFrames(config: ResolvedConfig, frames: FrameMeta[]): FrameMeta[] {
  const tIdx = new Map(config.targets.map((t, i) => [t.id, i]))
  const sIdx = new Map<string, number>()
  for (const t of config.targets) allStates(t).forEach((s, i) => sIdx.set(`${t.id}:${s.id}`, i))
  const order = (ids: string[]) => new Map(ids.map((id, i) => [id, i]))
  const v = order(Object.keys(config.viewports))
  const th = order(Object.keys(config.themes))
  const l = order(Object.keys(config.locales))
  const key = (f: FrameMeta) => [tIdx.get(f.target) ?? 999, sIdx.get(`${f.target}:${f.state}`) ?? 999, v.get(f.viewport) ?? 99, th.get(f.theme) ?? 99, l.get(f.locale) ?? 99]
  return [...frames].sort((a, b) => {
    const ka = key(a)
    const kb = key(b)
    for (let i = 0; i < ka.length; i++) if (ka[i] !== kb[i]) return ka[i] - kb[i]
    return a.id.localeCompare(b.id)
  })
}

// ── planning ─────────────────────────────────────────────────────────────────────────────────────

function checkIds(kind: string, wanted: string[] | undefined, known: string[]): void {
  for (const w of wanted ?? []) if (!known.includes(w)) throw new Error(`unknown ${kind} "${w}" (known: ${known.join(", ")})`)
}

function onlyMatcher(only: string[] | undefined): (target: string, state: string) => boolean {
  if (!only?.length) return () => true
  const rules = only.map((s) => {
    const [t, st] = s.split(":")
    return { t: globToRegExp(t), s: st ? globToRegExp(st) : null }
  })
  return (target, state) => rules.some((r) => r.t.test(target) && (!r.s || r.s.test(state)))
}

/** Frame ids are `target--state--viewport--theme--locale`: every part must be a plain kebab-case id. */
export function validateIds(config: ResolvedConfig): void {
  const bad: string[] = []
  const check = (kind: string, id: string) => {
    if (!isValidId(id)) bad.push(`${kind} "${id}"`)
  }
  for (const v of Object.keys(config.viewports)) check("viewport", v)
  for (const t of Object.keys(config.themes)) check("theme", t)
  for (const l of Object.keys(config.locales)) check("locale", l)
  const seen = new Set<string>()
  for (const t of config.targets) {
    check("target", t.id)
    if (seen.has(t.id)) bad.push(`duplicate target "${t.id}"`)
    seen.add(t.id)
    for (const s of t.states ?? []) {
      check(`state of ${t.id}`, s.id)
      if (s.id === "default") bad.push(`state "default" of ${t.id} is reserved`)
    }
  }
  if (bad.length) throw new Error(`invalid ids in the config (lowercase kebab-case, no "--"): ${bad.join(", ")}`)
}

export function planUnits(config: ResolvedConfig, opts: CaptureOptions): { units: Unit[]; total: number } {
  validateIds(config)
  checkIds("viewport", opts.viewports, Object.keys(config.viewports))
  checkIds("theme", opts.themes, Object.keys(config.themes))
  checkIds("locale", opts.locales, Object.keys(config.locales))
  const match = onlyMatcher(opts.only)
  for (const o of opts.only ?? []) {
    const [t] = o.split(":")
    if (!config.targets.some((x) => globToRegExp(t).test(x.id))) throw new Error(`--only: no target matches "${o}" (targets: ${config.targets.map((x) => x.id).join(", ")})`)
  }
  const pick = (own: string[] | undefined, cli: string[] | undefined, defaults: string[]) => {
    const base = own ?? cli ?? defaults
    return cli ? base.filter((x) => cli.includes(x)) : base
  }
  const units: Unit[] = []
  let total = 0
  for (const target of config.targets) {
    const session = target.session ?? config.defaults.session
    if (!config.sessions[session]) throw new Error(`target "${target.id}": unknown session "${session}"`)
    const states = allStates(target)
    const ids = new Set<string>()
    for (const s of states) {
      if (ids.has(s.id)) throw new Error(`target "${target.id}": duplicate state "${s.id}"`)
      ids.add(s.id)
    }
    for (const viewport of pick(target.viewports, opts.viewports, config.defaults.viewports))
      for (const theme of pick(target.themes, opts.themes, config.defaults.themes))
        for (const locale of pick(target.locales, opts.locales, config.defaults.locales)) {
          if (!config.viewports[viewport] || !config.themes[theme] || !config.locales[locale]) throw new Error(`target "${target.id}": unknown variant ${viewport}/${theme}/${locale}`)
          let chain: StateLike[] = []
          let unit: Unit | null = null
          for (const s of states) {
            if (!s.chain) {
              chain = [s]
              unit = null
            } else chain.push(s)
            const selected =
              (s.id !== "default" || !target.skipDefault) &&
              match(target.id, s.id) &&
              (!s.viewports || s.viewports.includes(viewport)) &&
              (!s.themes || s.themes.includes(theme)) &&
              (!s.locales || s.locales.includes(locale))
            if (!selected) continue
            const id = frameId({ target: target.id, state: s.id, viewport, theme, locale })
            total++
            if (unit) {
              for (let k = unit.steps.length; k < chain.length - 1; k++) unit.steps.push({ state: chain[k], capture: false, id: frameId({ target: target.id, state: chain[k].id, viewport, theme, locale }) })
              unit.steps.push({ state: s, capture: true, id })
            } else {
              unit = {
                key: id,
                target,
                session,
                viewport,
                theme,
                locale,
                steps: chain.slice(0, -1).map((c) => ({ state: c, capture: false, id: frameId({ target: target.id, state: c.id, viewport, theme, locale }) })).concat([{ state: s, capture: true, id }]),
              }
              units.push(unit)
            }
          }
        }
  }
  return { units, total }
}

// ── capture ──────────────────────────────────────────────────────────────────────────────────────

function escAttr(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;")
}

function escText(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
}

/** Live screenshots at these extra window offsets (k · 0.9 · viewport) feed the multi-offset fidelity. */
const FIDELITY_OFFSETS = 3

function fmtSecs(ms: number): string {
  return `${(ms / 1000).toFixed(1)}s`
}

function fmtDuration(ms: number): string {
  const s = Math.round(ms / 1000)
  return s >= 60 ? `${Math.floor(s / 60)}m${String(s % 60).padStart(2, "0")}s` : `${s}s`
}

class FrameAborted extends Error {}

export async function runCapture(config: ResolvedConfig, opts: CaptureOptions = {}): Promise<Manifest> {
  const t0 = Date.now()
  const log = opts.log ?? ((m: string) => console.log(m))
  const out = config.outDir
  const render = opts.render !== false
  const bytesAtStart = written.bytes
  for (const d of DATA_DIRS) await mkdir(join(out, d), { recursive: true })
  const releaseLock = await acquireCaptureLock(out, log)

  const plan = planUnits(config, opts)
  if (!plan.total) throw new Error("nothing to capture (check --only and the variant filters)")
  const merging = !!(opts.only?.length || opts.viewports?.length || opts.themes?.length || opts.locales?.length)
  const concurrency = Math.max(1, opts.concurrency ?? config.defaults.concurrency)

  const scan = await scanComponents(config)
  const componentFiles: Record<string, string[]> = Object.fromEntries(scan)
  log(`[capture] ${config.name}: ${plan.total} frames in ${plan.units.length} jobs · ${scan.size} project components · concurrency ${concurrency}`)

  const browser = await launchBrowser()
  const server = await startStaticServer(out)
  const sessions = new Sessions(config, browser, log)
  const assets = new AssetStore(out)
  const results = new Map<string, FrameMeta>()
  const instancesByFrame = new Map<string, InstanceRecord[]>()
  const errors: CaptureError[] = []
  let done = 0
  // versions: what this run is about to write over is kept as it was (src/versions)
  const before = await readManifest(out)
  const keeper: Keeper = { run: new Date(t0).toISOString(), frames: new Map((before?.frames ?? []).map((f) => [f.id, f])), stashes: new Map() }
  let kept = 0
  /** a job that ran out of time may still be comparing: the manifest waits for it */
  const settling: Promise<string>[] = []

  try {
    // 1. sessions — one login per (session, locale) in use, sequentially
    const pairs = [...new Set(plan.units.map((u) => `${u.session}\u0000${u.locale}`))].map((k) => k.split("\u0000"))
    for (const [session, locale] of pairs) {
      try {
        await sessions.get(session, locale)
      } catch (err) {
        log(`[capture] ! ${errorMessage(err)}`)
      }
    }

    // 2. warm-up — Turbopack/webpack compile a route on its first hit; visit each path once
    await warmUp(config, browser, sessions, plan.units, log)

    // 3. jobs
    const queue = [...plan.units]
    const ctx: JobEnv = { config, opts, browser, server, sessions, assets, componentFiles, render, log, results, instancesByFrame, keeper }
    const onFrame = async (meta: FrameMeta, ms: number) => {
      done++
      const comparing = settleVersion(meta)
      settling.push(comparing)
      const changed = await comparing
      log(`[capture] ${done}/${plan.total} ${meta.id} ${fmtSecs(ms)}${meta.fidelity !== undefined ? ` fidelity ${meta.fidelity.toFixed(3)}` : ""}${meta.warnings?.length ? ` (${meta.warnings.length} warning${meta.warnings.length > 1 ? "s" : ""})` : ""}${changed}`)
    }
    /** the frame is captured: its previous picture stays as a version when something on it changed */
    const settleVersion = async (meta: FrameMeta): Promise<string> => {
      const s = keeper.stashes.get(meta.id)
      keeper.stashes.delete(meta.id)
      if (!s) return ""
      try {
        const { kept: isKept, diff } = await settleStash(out, s, meta)
        if (isKept) kept++
        return isKept ? ` changed: ${diff.words}` : " same as before"
      } catch (err) {
        // never lose the earlier picture because the comparison failed
        await mutateExtras(out, (x) => {
          x.frames = [...x.frames.filter((f) => f.id !== s.version.id), s.version]
        })
        kept++
        return ` kept the previous one (not compared: ${errorMessage(err)})`
      }
    }
    await Promise.all(
      Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
        for (;;) {
          const unit = queue.shift()
          if (!unit) return
          const failed = await runUnitWithRetry(ctx, unit, onFrame)
          for (const e of failed) {
            // a failed capture leaves the screen as it was
            const s = e.frame ? keeper.stashes.get(e.frame) : undefined
            if (s) {
              keeper.stashes.delete(s.frame.id)
              await putBack(out, s)
              await dropStash(out, s)
            }
            errors.push(e)
            done++
            log(`[capture] ${done}/${plan.total} ${e.frame} FAILED: ${e.message}`)
          }
        }
      }),
    )

    await Promise.allSettled(settling)

    // 4. manifest (merged with earlier frames when this run was filtered)
    const prev = await readManifest(out)
    const attempted = new Set(plan.units.flatMap((u) => u.steps.filter((s) => s.capture).map((s) => s.id)))
    const targetIds = new Set(config.targets.map((t) => t.id))
    let frames: FrameMeta[]
    let allErrors: CaptureError[]
    if (merging && prev) {
      frames = prev.frames.filter((f) => targetIds.has(f.target) && !results.has(f.id))
      allErrors = prev.errors.filter((e) => !(e.frame && attempted.has(e.frame)) && (!e.target || targetIds.has(e.target)))
    } else {
      // the last good picture of a screen that failed this time stays on the board (its error is listed)
      frames = (prev?.frames ?? []).filter((f) => attempted.has(f.id) && targetIds.has(f.target) && !results.has(f.id))
      allErrors = []
    }
    frames.push(...results.values())
    frames = sortFrames(config, frames)
    allErrors.push(...errors)
    const manifest = manifestFromConfig(config, prev)
    manifest.capturedAt = new Date().toISOString()
    manifest.frames = frames
    manifest.errors = allErrors
    manifest.stats = { frames: frames.length, failed: allErrors.length, durationMs: Date.now() - t0 }
    await writeManifest(out, manifest)

    // 5. components.json — from the instances of every frame in the manifest
    try {
      const instances = new Map<string, InstanceRecord[]>()
      for (const f of frames) {
        const mem = instancesByFrame.get(f.id)
        if (mem) instances.set(f.id, mem)
        else if (f.instances && existsSync(join(out, f.instances))) {
          try {
            instances.set(f.id, JSON.parse(await readFile(join(out, f.instances), "utf8")))
          } catch {}
        }
      }
      const censusCache = new Map<string, Map<string, string>>()
      const classOf = (frame: string, el: string) => {
        let m = censusCache.get(frame)
        if (!m) {
          m = new Map()
          censusCache.set(frame, m)
          const f = frames.find((x) => x.id === frame)
          if (f?.census && existsSync(join(out, f.census))) {
            try {
              const c = JSON.parse(readFileSync(join(out, f.census), "utf8")) as { rows: { id: string; cls?: string }[] }
              for (const r of c.rows) if (r.cls) m.set(r.id, r.cls)
            } catch {}
          }
        }
        return m.get(el)
      }
      const index = buildComponentsIndex({ config, frames, instances, scan, classOf, log })
      await writeJsonAtomic(join(out, "components.json"), index)
      log(`[capture] components.json: ${index.components.length} components, ${index.components.reduce((s, c) => s + c.instanceCount, 0)} instances`)
    } catch (err) {
      log(`[capture] ! components.json failed: ${errorMessage(err)}`)
    }

    // 6. tokens, references, audit — owned by the analysis module; a failure never loses the capture
    try {
      const tokens = await extractTokens({ config, manifest, browser, dataBaseURL: server.dataBaseURL })
      await writeJsonAtomic(join(out, "tokens.json"), tokens)
      log(`[capture] tokens.json: ${tokens.tokens.length} tokens`)
    } catch (err) {
      log(`[capture] ! tokens failed: ${errorMessage(err)}`)
    }
    try {
      manifest.references = await ingestReferences(config)
      await writeManifest(out, manifest)
      log(`[capture] references: ${manifest.references.length} group(s)`)
    } catch (err) {
      log(`[capture] ! references failed: ${errorMessage(err)}`)
    }
    if (opts.audit !== false) {
      try {
        const report = await runAudit(config)
        if (report) await writeJsonAtomic(join(out, "audit.json"), report)
        log(`[capture] audit: ${report ? "audit.json written" : "no report"}`)
      } catch (err) {
        log(`[capture] ! audit failed: ${errorMessage(err)}`)
      }
    }

    // 7. summary
    const ok = results.size
    const mb = (written.bytes - bytesAtStart) / 1024 / 1024
    log(`[capture] done: ${ok} frame${ok === 1 ? "" : "s"} ok, ${errors.length} failed · ${kept ? `${kept} changed (the earlier one is kept) · ` : ""}${mb.toFixed(1)} MB written · ${fmtDuration(Date.now() - t0)}`)
    const scored = [...results.values()].filter((f) => f.fidelity !== undefined).sort((a, b) => a.fidelity! - b.fidelity!)
    if (scored.length) {
      log(`[capture] lowest fidelity:`)
      for (const f of scored.slice(0, 8)) log(`[capture]   ${f.fidelity!.toFixed(3)}  ${f.id}`)
    }
    for (const e of errors) log(`[capture] failed ${e.frame}: ${e.message}${e.screenshot ? ` (${e.screenshot})` : ""}`)
    return manifest
  } finally {
    await server.close().catch(() => {})
    await browser.close().catch(() => {})
    releaseLock()
  }
}

/**
 * One page by its address at the given widths, frozen like a captured screen, as frames of their own: the
 * manifest is not touched, nothing of the project (sign-in, what to hide, component files) applies.
 */
export async function freezeAddress(config: ResolvedConfig, opts: { id: string; url: string; title: string; widths: { width: number; viewport: string }[]; log: (m: string) => void }): Promise<FrameMeta[]> {
  const out = config.outDir
  for (const d of DATA_DIRS) await mkdir(join(out, d), { recursive: true })
  const url = new URL(opts.url)
  const theme = Object.keys(config.themes)[0]
  const locale = Object.keys(config.locales)[0]
  const target: TargetSpec = { id: opts.id, page: "", section: "", title: opts.title, path: url.pathname + url.search + url.hash, baseURL: url.origin, fullPage: true, localePrefix: false, settleMs: 1200 }
  const own: ResolvedConfig = {
    ...config,
    baseURL: url.origin,
    viewports: Object.fromEntries(opts.widths.map((w) => [`w${w.width}`, { ...config.viewports[w.viewport], width: w.width }])),
    themes: { [theme]: { label: config.themes[theme].label, colorScheme: config.themes[theme].colorScheme, selector: config.themes[theme].selector } },
    sessions: { default: {} }, // nobody is signed in
    hide: [],
    freezeCss: "",
    targets: [target],
  }
  const browser = await launchBrowser()
  const server = await startStaticServer(out)
  const results = new Map<string, FrameMeta>()
  const env: JobEnv = {
    config: own,
    opts: {},
    browser,
    server,
    sessions: new Sessions(own, browser, opts.log),
    assets: new AssetStore(out),
    componentFiles: {},
    render: true,
    log: opts.log,
    results,
    instancesByFrame: new Map(),
    keeper: { run: "", frames: new Map(), stashes: new Map() },
  }
  const state: StateLike = { id: "default", title: DEFAULT_STATE_TITLE }
  try {
    const done: FrameMeta[] = []
    for (const w of opts.widths) {
      const id = `${opts.id}--w${w.width}`
      const failed = await runUnitWithRetry(env, { key: id, target, session: "default", viewport: `w${w.width}`, theme, locale, steps: [{ state, capture: true, id }] }, async () => {})
      if (failed.length) throw new Error(failed[0].message)
      done.push({ ...results.get(id)!, url: opts.url, viewport: w.viewport })
    }
    return done
  } finally {
    await server.close().catch(() => {})
    await browser.close().catch(() => {})
  }
}

/** What this run may write over, kept until the new picture is there. */
interface Keeper {
  run: string
  /** the frames of the manifest before the run */
  frames: Map<string, FrameMeta>
  stashes: Map<string, Stash>
}

interface JobEnv {
  keeper: Keeper
  config: ResolvedConfig
  opts: CaptureOptions
  browser: Browser
  server: StaticServer
  sessions: Sessions
  assets: AssetStore
  /** scanned component name → files (relative to projectRoot) */
  componentFiles: Record<string, string[]>
  render: boolean
  log: (msg: string) => void
  results: Map<string, FrameMeta>
  instancesByFrame: Map<string, InstanceRecord[]>
}

async function warmUp(config: ResolvedConfig, browser: Browser, sessions: Sessions, units: Unit[], log: (m: string) => void): Promise<void> {
  const seen = new Set<string>()
  for (const u of units) {
    const url = targetURL(config, u.target, u.theme, u.locale)
    const key = `${url}\u0000${u.session}`
    if (seen.has(key)) continue
    seen.add(key)
    const t = Date.now()
    let storageState: string | undefined
    try {
      storageState = await sessions.get(u.session, u.locale)
    } catch {
      continue
    }
    const firstVp = Object.keys(config.viewports).find((v) => !config.viewports[v].isMobile) ?? u.viewport
    const ctx = await newCaptureContext(browser, config, { viewport: firstVp, theme: u.theme, locale: u.locale, storageState, serviceWorkers: u.target.serviceWorkers })
    try {
      const page = await ctx.newPage()
      const net = new NetworkTracker(page)
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: 180_000 })
      await page.waitForLoadState("load", { timeout: 120_000 }).catch(() => {})
      await net.quiet({ timeoutMs: 20_000 })
      log(`[capture] warm-up ${u.target.path} (${u.session}) ${fmtSecs(Date.now() - t)}`)
    } catch (err) {
      log(`[capture] ! warm-up ${u.target.path}: ${errorMessage(err)}`)
    } finally {
      await ctx.close().catch(() => {})
    }
  }
}

/** The URL a target is captured from: its own `baseURL` (else the config's) + the locale prefix (unless
 *  `localePrefix: false`) + its `path` with `{theme}` / `{locale}` replaced by the frame's ids. */
export function targetBaseURL(config: ResolvedConfig, target: TargetSpec): string {
  return (target.baseURL ?? config.baseURL).replace(/\/$/, "")
}
export function targetPath(target: TargetSpec, theme: string, locale: string): string {
  return target.path.replace(/\{theme\}/g, encodeURIComponent(theme)).replace(/\{locale\}/g, encodeURIComponent(locale))
}
export function targetURL(config: ResolvedConfig, target: TargetSpec, theme: string, locale: string): string {
  const prefix = target.localePrefix === false ? "" : config.locales[locale].prefix
  return targetBaseURL(config, target) + prefix + targetPath(target, theme, locale)
}

/** Runs a unit; on failure retries once (re-login when the session looked expired). Returns errors for frames that never made it. */
async function runUnitWithRetry(env: JobEnv, unit: Unit, onFrame: (m: FrameMeta, ms: number) => Promise<void>): Promise<CaptureError[]> {
  let lastErr: unknown
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      await runUnit(env, unit, onFrame)
      return []
    } catch (err) {
      lastErr = err
      const pending = unit.steps.filter((s) => s.capture && !env.results.has(s.id))
      if (!pending.length) return []
      if (attempt === 1) {
        env.log(`[capture] retry ${pending[0].id}: ${errorMessage(err)}`)
        if ((err as { sessionExpired?: boolean }).sessionExpired) env.sessions.invalidate(unit.session, unit.locale)
      }
    }
  }
  const pending = unit.steps.filter((s) => s.capture && !env.results.has(s.id))
  const msg = errorMessage(lastErr)
  const shot = (lastErr as { screenshot?: string })?.screenshot
  const failingId = (lastErr as { frame?: string })?.frame ?? pending[0]?.id
  return pending.map((s) => {
    const e: CaptureError = { frame: s.id, target: unit.target.id, state: s.state.id, message: s.id === failingId ? msg : `not captured: ${failingId} failed first (${msg})` }
    if (s.id === failingId && shot) e.screenshot = shot
    return e
  })
}

async function runUnit(env: JobEnv, unit: Unit, onFrame: (m: FrameMeta, ms: number) => Promise<void>): Promise<void> {
  const { config, browser } = env
  const storageState = await env.sessions.get(unit.session, unit.locale)
  const ctx = await newCaptureContext(browser, config, { viewport: unit.viewport, theme: unit.theme, locale: unit.locale, storageState, serviceWorkers: unit.target.serviceWorkers })
  const pending = unit.steps.filter((s) => s.capture && !env.results.has(s.id))
  const token = { aborted: false }
  let page: Page | undefined
  let current = pending[0]?.id ?? unit.key
  try {
    await withTimeout(
      (async () => {
        page = await ctx.newPage()
        const net = new NetworkTracker(page)
        const lc = config.locales[unit.locale]
        const target = unit.target
        const targetSettle = target.settleMs ?? config.defaults.settleMs
        const prefix = target.localePrefix === false ? "" : lc.prefix
        const url = targetURL(config, target, unit.theme, unit.locale)
        const p = page
        const stepCtx: StepContext = {
          page: p,
          baseURL: targetBaseURL(config, target),
          locale: unit.locale,
          theme: unit.theme,
          viewport: unit.viewport,
          path: (x: string) => prefix + x,
          settle: (ms?: number) => settle(p, net, { ms: ms ?? targetSettle }),
        }
        await p.goto(url, { waitUntil: "domcontentloaded", timeout: 60_000 })
        await p.waitForLoadState("load", { timeout: 30_000 }).catch(() => {})
        await settle(p, net, { waitFor: target.waitFor, ms: targetSettle })
        const redirect = checkRedirect(url, p.url(), !!config.sessions[unit.session]?.login)
        if (redirect.expired) throw Object.assign(new Error(`redirected to ${redirect.to} — session expired?`), { sessionExpired: true })
        if (target.prepare) {
          await target.prepare(stepCtx)
          await settle(p, net, {})
        }
        for (const step of unit.steps) {
          if (token.aborted) throw new FrameAborted("aborted")
          if (step.state.run) {
            current = step.capture ? step.id : current
            await step.state.run(stepCtx)
            await settle(p, net, { ms: step.state.settleMs ?? targetSettle })
          }
          if (!step.capture || env.results.has(step.id)) continue
          current = step.id
          const t1 = Date.now()
          const meta = await captureFrame(env, p, net, unit, step, token, redirect.warning)
          if (token.aborted) throw new FrameAborted("aborted")
          env.results.set(step.id, meta)
          await onFrame(meta, Date.now() - t1)
        }
      })(),
      JOB_TIMEOUT_MS * Math.max(1, pending.length),
      `timed out after ${Math.round((JOB_TIMEOUT_MS * Math.max(1, pending.length)) / 1000)}s`,
      () => {
        token.aborted = true
      },
    )
  } catch (err) {
    const e = err as Error & { screenshot?: string; frame?: string }
    e.frame = current
    if (page && !page.isClosed()) {
      try {
        const rel = `errors/${current}.png`
        await page.screenshot({ path: join(config.outDir, rel), timeout: 10_000 })
        e.screenshot = rel
      } catch {}
    }
    throw e
  } finally {
    await ctx.close().catch(() => {})
  }
}

function checkRedirect(wanted: string, actual: string, hasLogin: boolean): { expired: boolean; to?: string; warning?: string } {
  try {
    const a = new URL(wanted)
    const b = new URL(actual)
    if (a.pathname.replace(/\/$/, "") === b.pathname.replace(/\/$/, "")) return { expired: false }
    const loginish = /(^|\/)(auth\/)?(log-?in|sign-?in)(\/|$)/i
    if (hasLogin && loginish.test(b.pathname) && !loginish.test(a.pathname)) return { expired: true, to: b.pathname }
    return { expired: false, warning: `redirected ${a.pathname} → ${b.pathname}` }
  } catch {
    return { expired: false }
  }
}

async function ensureLiveHide(page: Page, hide: string[]): Promise<void> {
  const css = hide.map((s) => `${s}{display:none!important}`).join("\n")
  await page.evaluate(`(() => {
    let s = document.getElementById("loupe-live-hide")
    if (!s) { s = document.createElement("style"); s.id = "loupe-live-hide"; (document.head || document.documentElement).appendChild(s) }
    s.textContent = ${JSON.stringify(css)}
  })()`)
}

async function captureFrame(env: JobEnv, page: Page, net: NetworkTracker, unit: Unit, step: Step, token: { aborted: boolean }, redirectWarning?: string): Promise<FrameMeta> {
  const { config, assets } = env
  const out = config.outDir
  const id = step.id
  const vp = config.viewports[unit.viewport]
  const th = config.themes[unit.theme]
  const warnings: string[] = []
  const warn = (m: string) => {
    if (!warnings.includes(m)) warnings.push(m)
  }
  if (redirectWarning) warn(redirectWarning)
  const fullPageOverride = step.state.fullPage ?? unit.target.fullPage
  const scroller = step.state.scroller ?? unit.target.scroller

  // the live page without dev chrome and hover: the original is the fidelity reference
  await ensureLiveHide(page, config.hide ?? [])
  // off-viewport clears :hover left behind by a state's clicks (a corner could hover something)
  await page.mouse.move(-1, -1).catch(() => {})
  // the same decision as the freeze: a fixed overlay covering the viewport makes a viewport frame, so
  // the page behind it is not scrolled through
  const shape = await runInpage<PageShape>(page, "shape")
  const overlay = fullPageOverride === true ? null : shape.overlay
  const docFrame = shape.scrolls && fullPageOverride !== false && fullPageOverride !== "inner" && !overlay
  if (docFrame) {
    await runInpage(page, "scroll", { maxHeight: config.defaults.maxFrameHeight + vp.height, stepMs: 120 })
    await settle(page, net, { quietTimeoutMs: 10_000 })
  }
  if (token.aborted) throw new FrameAborted("aborted")

  // the first write over an earlier capture: keep it (once per run, a retry finds it kept already)
  const earlier = env.keeper.frames.get(id)
  if (earlier && !env.keeper.stashes.has(id)) {
    const s = await stashFrame(out, earlier, { replacedAt: env.keeper.run, run: env.keeper.run, why: "capture" })
    if (s) env.keeper.stashes.set(id, s)
  }

  const originalRel = `originals/${id}.png`
  await writeAtomic(join(out, originalRel), await page.screenshot({ animations: "disabled", caret: "hide", scale: "css" }))
  // live screenshots further down a document-scrolling page (fidelity below the fold), then back to the top
  const offsets: { y: number; png: Buffer }[] = []
  if (docFrame && env.render) {
    const docH = Math.min((await page.evaluate("(document.scrollingElement || document.documentElement).scrollHeight")) as number, config.defaults.maxFrameHeight)
    for (let k = 1; k <= FIDELITY_OFFSETS; k++) {
      const y = Math.round(k * 0.9 * vp.height)
      if (y + vp.height > docH) break
      await page.evaluate(`new Promise((r) => { window.scrollTo({ left: 0, top: ${y}, behavior: "instant" }); requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 80))) })`)
      offsets.push({ y, png: await page.screenshot({ animations: "disabled", caret: "hide", scale: "css" }) })
    }
    if (offsets.length) await page.evaluate(`new Promise((r) => { window.scrollTo({ left: 0, top: 0, behavior: "instant" }); requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 120))) })`)
  }
  if (token.aborted) throw new FrameAborted("aborted")

  const fr = await runInpage<FreezeResult>(page, "freeze", {
    frameId: id,
    viewportWidth: vp.width,
    viewportHeight: vp.height,
    maxFrameHeight: config.defaults.maxFrameHeight,
    fullPage: fullPageOverride ?? null,
    overlay,
    scroller: scroller ?? null,
    stretchRails: config.defaults.stretchRails,
    hide: config.hide ?? [],
    componentFiles: env.componentFiles,
    exclude: config.components?.exclude ?? [],
    freezeCss: config.freezeCss ?? "",
  })
  for (const w of fr.warnings) warn(w)
  if (!fr.fibers && Object.keys(env.componentFiles).length) warn("no React fibers found (production build?) — instances from data-slot")
  if (fr.fullPage && fr.contentHeight > fr.height + 1) warn(`frame cut at ${fr.height} of ${fr.contentHeight} px (defaults.maxFrameHeight)`)

  // resources → assets, tokens → URLs / CSS
  const fx: FetchContext = {
    responses: net.responses,
    request: page.context().request,
    warn,
    media: {
      key: `${vp.width}x${vp.height}|${vp.isMobile ? "m" : "d"}${vp.hasTouch ? "t" : ""}|${th.colorScheme}|${config.defaults.reducedMotion}`,
      evaluate: (groups) => page.evaluate(`(${JSON.stringify(groups)}).map((g) => { try { return matchMedia("(" + g + ")").matches } catch (e) { return false } })`) as Promise<boolean[]>,
    },
  }
  const repl = new Map<string, string>()
  await Promise.all(
    fr.resources.map(async (r) => {
      const got = r.kind === "css" ? await assets.stylesheet(r.url, fx) : await assets.binary(r.url, fx)
      let url: string
      if ("url" in got) url = got.url + r.hash
      else {
        warn(got.error)
        url = r.url + r.hash
      }
      repl.set(r.token, r.ctx === "css" ? `&quot;${escAttr(url)}&quot;` : escAttr(url))
    }),
  )
  await Promise.all(
    fr.styles.map(async (s) => {
      const css = await assets.processCss(s.css, fr.baseURL, fx)
      repl.set(s.token, s.svg ? escText(css) : css.replace(/<\/(style)/gi, "<\\/$1"))
    }),
  )
  const html = fr.html.replace(/__loupe_(?:res|css|sty)_\d+__/g, (t) => repl.get(t) ?? t)
  if (token.aborted) throw new FrameAborted("aborted")
  await writeAtomic(join(out, "frames", `${id}.html`), html)

  let fidelity: number | undefined
  let fullPageFidelity: number | undefined
  let thumbScale = 1
  let censusRel: string | undefined
  let height = fr.height
  let fullPage = fr.fullPage
  if (env.render) {
    const rr = await renderPass({
      browser: env.browser,
      dataBaseURL: env.server.dataBaseURL,
      outDir: out,
      frameId: id,
      width: vp.width,
      height: fr.height,
      viewportHeight: vp.height,
      viewport: vp,
      colorScheme: th.colorScheme,
      reducedMotion: config.defaults.reducedMotion,
      instances: fr.instances,
      original: join(out, originalRel),
      offsets: fr.fullPage && !fr.expanded ? offsets : [],
      expanded: fr.expanded,
      fullPage: fr.fullPage,
      diffBelow: process.env.LOUPE_DEBUG_DIFF ? Number(process.env.LOUPE_DEBUG_DIFF) || 0.99 : undefined,
      abort: token,
    })
    fidelity = rr.fidelity
    fullPageFidelity = rr.fullPageFidelity
    thumbScale = rr.thumbScale
    if (rr.height !== undefined) {
      height = rr.height
      fullPage = false
    }
    censusRel = `census/${id}.json`
    for (const w of rr.warnings) warn(w)
  } else {
    if (token.aborted) throw new FrameAborted("aborted")
    await writeJsonAtomic(join(out, "instances", `${id}.json`), fr.instances)
  }
  if (token.aborted) throw new FrameAborted("aborted")
  env.instancesByFrame.set(id, fr.instances)

  let url = page.url()
  try {
    const u = new URL(url)
    if (u.origin === new URL(config.baseURL).origin) url = u.pathname + u.search
  } catch {}

  const meta: FrameMeta = {
    id,
    target: unit.target.id,
    state: step.state.id,
    viewport: unit.viewport,
    theme: unit.theme,
    locale: unit.locale,
    title: step.state.id === "default" ? unit.target.title : `${unit.target.title} · ${step.state.title}`,
    url,
    width: vp.width,
    height,
    viewportHeight: vp.height,
    fullPage,
    html: `frames/${id}.html`,
    thumb: `thumbs/${id}.png`,
    thumbSmall: `thumbs/${id}.small.webp`,
    original: originalRel,
    instances: `instances/${id}.json`,
    instanceCount: fr.instances.length,
    capturedAt: new Date().toISOString(),
  }
  if (censusRel) meta.census = censusRel
  if (fidelity !== undefined) meta.fidelity = fidelity
  if (fullPageFidelity !== undefined) meta.fullPageFidelity = fullPageFidelity
  if (thumbScale !== 1) meta.thumbScale = thumbScale
  if (fullPage && fr.contentHeight > height + 1) meta.documentHeight = fr.contentHeight
  if (fr.documentTitle) meta.documentTitle = fr.documentTitle
  if (warnings.length) meta.warnings = warnings
  return meta
}

// ── gc (used by the CLI) ─────────────────────────────────────────────────────────────────────────

/** Deletes files under assets/, thumbs/, originals/, census/, instances/, renders/ (and stale errors/, .debug/) that nothing references. */
export async function collectGarbage(config: ResolvedConfig, opts: { dryRun?: boolean; log?: (m: string) => void } = {}): Promise<{ files: number; bytes: number }> {
  const log = opts.log ?? ((m: string) => console.log(m))
  const out = config.outDir
  const manifest = await readManifest(out)
  if (!manifest) throw new Error(`no manifest in ${out} — nothing to compare against`)
  const keep = new Set<string>()
  const everyFrame = allFrames(manifest, readExtras(out))
  for (const f of everyFrame) for (const p of [f.thumb, f.thumbSmall, f.original, f.census, f.instances]) if (p) keep.add(p)
  for (const g of manifest.references) for (const img of g.images) for (const p of [img.file, img.small]) if (p) keep.add(p)
  for (const e of manifest.errors) if (e.screenshot) keep.add(e.screenshot)

  // assets: referenced by frame HTML, proposals and (transitively) by CSS assets
  const ASSET_RE = /\/__loupe\/data\/(assets\/[A-Za-z0-9._-]+)/g
  const scanText = (text: string, into: Set<string>) => {
    let m: RegExpExecArray | null
    ASSET_RE.lastIndex = 0
    while ((m = ASSET_RE.exec(text))) into.add(m[1])
  }
  const assetRefs = new Set<string>()
  for (const f of everyFrame) {
    const file = join(out, f.html)
    if (existsSync(file)) scanText(await readFile(file, "utf8"), assetRefs)
  }
  if (existsSync(config.proposalsDir)) {
    for (const name of await readdir(config.proposalsDir)) if (/\.html?$/i.test(name)) scanText(await readFile(join(config.proposalsDir, name), "utf8"), assetRefs)
  }
  const queue = [...assetRefs].filter((a) => a.endsWith(".css"))
  while (queue.length) {
    const css = queue.pop()!
    const file = join(out, css)
    if (!existsSync(file)) continue
    const found = new Set<string>()
    scanText(await readFile(file, "utf8"), found)
    for (const a of found)
      if (!assetRefs.has(a)) {
        assetRefs.add(a)
        if (a.endsWith(".css")) queue.push(a)
      }
  }
  for (const a of assetRefs) keep.add(a)

  let files = 0
  let bytes = 0
  // errors/ screenshots of frames that captured fine since, and LOUPE_DEBUG_DIFF output, go too
  for (const dir of ["assets", "thumbs", "originals", "census", "instances", "renders", "errors", ".debug"]) {
    const abs = join(out, dir)
    if (!existsSync(abs)) continue
    for (const name of await readdir(abs)) {
      const rel = `${dir}/${name}`
      if (keep.has(rel)) continue
      const st = await stat(join(abs, name)).catch(() => null)
      if (!st?.isFile()) continue
      files++
      bytes += st.size
      if (!opts.dryRun) await unlink(join(abs, name)).catch(() => {})
    }
  }
  log(`[gc] ${opts.dryRun ? "would delete" : "deleted"} ${files} file(s), ${(bytes / 1024 / 1024).toFixed(1)} MB`)
  return { files, bytes }
}
