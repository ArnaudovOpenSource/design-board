/**
 * make-scale-data — a ~1,000-frame data root for performance work (docs/COLLAB.md §8, §9), built from
 * an existing one (the demo fixture by default, or a real capture) without copying a byte of it:
 *
 *   pnpm exec tsx scripts/make-scale-data.ts [--from fixtures/demo] [--config fixtures/demo.config.mjs]
 *        [--out .scratch/scale] [--frames 1000] [--page <screens page id>] [--locale <id>]
 *
 * The screens page with the most frames (or --page) gets copies of all its targets — each copy in a
 * section of its own ("Planner · copy 3") — until about --frames frames show at once on that page for
 * one locale (the board shows one locale at a time). Frame files, thumbnails, census and instances of
 * the copies are symlinks to the source's; manifest.json is new; tokens / components / audit are copied.
 * The source is only read: the output (default .scratch/, gitignored) gets the render cache.
 *
 * Next to the output it writes <out>.config.mjs (the source config with outDir / boardFile /
 * proposalsDir pointed at <out>, <out>-board.json, <out>-proposals/) for `design-board serve --config`.
 * scripts/bench-compare.ts measures the canvas and the Compare view on it.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { basename, dirname, join, relative, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { frameId, parseFrameId } from "../src/shared/ids"
import type { FrameMeta, Manifest, TargetMeta } from "../src/shared/types"

function arg(name: string, fallback?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith("--") ? process.argv[i + 1] : fallback
}

const ROOT = resolve(import.meta.dirname, "..")
const from = resolve(arg("from", join(ROOT, "fixtures/demo"))!)
const sourceConfig = resolve(arg("config", join(ROOT, "fixtures/demo.config.mjs"))!)
const out = resolve(arg("out", join(ROOT, ".scratch/scale"))!)
const want = Math.max(10, Number(arg("frames", "1000")) || 1000)

if (!existsSync(join(from, "manifest.json"))) {
  console.error(`[scale] no manifest.json in ${from} — pass --from <data root> (e.g. run scripts/make-demo-data.ts first)`)
  process.exit(1)
}
if (resolve(out) === resolve(from) || resolve(from).startsWith(resolve(out) + "/")) {
  console.error("[scale] --out must not be the source data root")
  process.exit(1)
}

const src = JSON.parse(readFileSync(join(from, "manifest.json"), "utf8")) as Manifest
const locale = arg("locale", Object.keys(src.locales)[0])!
const screens = src.pages.filter((p) => p.kind === "screens")
const framesOn = (page: string) => {
  const targets = new Set(src.targets.filter((t) => t.page === page).map((t) => t.id))
  return src.frames.filter((f) => targets.has(f.target) && f.locale === locale)
}
const page = arg("page") ?? [...screens].sort((a, b) => framesOn(b.id).length - framesOn(a.id).length)[0]?.id
if (!page || !screens.some((p) => p.id === page)) {
  console.error(`[scale] no screens page ${page ?? ""} in the source manifest`)
  process.exit(1)
}
const base = framesOn(page)
if (!base.length) {
  console.error(`[scale] page ${page} has no ${locale} frames`)
  process.exit(1)
}
const copies = Math.max(1, Math.ceil(want / base.length))

// ── output directory: symlinked file trees + per-frame symlinks for the copies ──────────────────
rmSync(out, { recursive: true, force: true })
mkdirSync(out, { recursive: true })
for (const dir of ["assets", "thumbs", "originals", "references", "errors"]) {
  if (existsSync(join(from, dir))) symlinkSync(join(from, dir), join(out, dir), "dir")
}
for (const file of ["tokens.json", "components.json", "audit.json"]) {
  if (existsSync(join(from, file))) copyFileSync(join(from, file), join(out, file))
}
mkdirSync(join(out, "renders"))

/** frames/, census/, instances/ hold one file per frame id: link the source's, then one per copy. */
const PER_FRAME: { dir: string; ext: string }[] = [
  { dir: "frames", ext: ".html" },
  { dir: "census", ext: ".json" },
  { dir: "instances", ext: ".json" },
]
for (const { dir } of PER_FRAME) {
  mkdirSync(join(out, dir))
  if (!existsSync(join(from, dir))) continue
  for (const name of readdirSync(join(from, dir))) {
    if (name.startsWith(".")) continue
    symlinkSync(join(from, dir, name), join(out, dir, name))
  }
}

const targets: TargetMeta[] = [...src.targets]
const frames: FrameMeta[] = [...src.frames]
const pageTargets = src.targets.filter((t) => t.page === page)
let made = 0
copy: for (let k = 2; k <= copies; k++) {
  for (const t of pageTargets) {
    // the last copy stops once the page holds about --frames frames
    if (base.length + made >= want) break copy
    const id = `${t.id}-x${k}`
    targets.push({ ...t, id, section: `${t.section} · copy ${k}`, title: `${t.title} (${k})` })
    for (const f of src.frames.filter((x) => x.target === t.id)) {
      const key = parseFrameId(f.id)
      if (!key) continue
      const cid = frameId({ ...key, target: id })
      for (const { dir, ext } of PER_FRAME) {
        const file = join(from, dir, f.id + ext)
        if (existsSync(file)) symlinkSync(file, join(out, dir, cid + ext))
      }
      frames.push({
        ...f,
        id: cid,
        target: id,
        html: `frames/${cid}.html`,
        census: f.census ? `census/${cid}.json` : undefined,
        instances: f.instances ? `instances/${cid}.json` : undefined,
      })
      if (f.locale === locale) made++
    }
  }
}

const manifest: Manifest = {
  ...src,
  project: `${src.project} (scale)`,
  targets,
  frames,
  stats: { ...src.stats, frames: frames.length },
}
writeFileSync(join(out, "manifest.json"), JSON.stringify(manifest))

// ── config + private board next to the output ──────────────────────────────────────────────────
const configFile = `${out}.config.mjs`
const boardFile = `${out}-board.json`
const proposalsDir = `${out}-proposals`
mkdirSync(proposalsDir, { recursive: true })
if (!existsSync(boardFile) || process.argv.includes("--reset-board")) {
  // the source board's token sets come along (so the Compare view has something to compare)
  let tokenSets: unknown[] = []
  try {
    const cfg = (await import(pathToFileURL(sourceConfig).href)).default as { boardFile?: string }
    const b = cfg.boardFile ? resolve(dirname(sourceConfig), cfg.boardFile) : null
    if (b && existsSync(b)) tokenSets = (JSON.parse(readFileSync(b, "utf8")) as { tokenSets?: unknown[] }).tokenSets ?? []
  } catch {
    // no board to borrow from: an empty one
  }
  writeFileSync(boardFile, JSON.stringify({ version: 1, activeTokenSet: null, tokenSets, notes: [], comments: [], proposals: [], positions: {} }, null, 2) + "\n")
}
const rel = (p: string) => {
  const r = relative(dirname(configFile), p)
  return r.startsWith(".") ? r : `./${r}`
}
writeFileSync(
  configFile,
  `// Generated by scripts/make-scale-data.ts — ${new Date().toISOString()}
import { fileURLToPath } from "node:url"
import base from ${JSON.stringify(pathToFileURL(sourceConfig).href)}
const at = (p) => fileURLToPath(new URL(p, import.meta.url))
export default {
  ...base,
  name: ${JSON.stringify(`${src.project} (scale)`)},
  envFiles: [],
  outDir: at(${JSON.stringify(rel(out))}),
  boardFile: at(${JSON.stringify(rel(boardFile))}),
  proposalsDir: at(${JSON.stringify(rel(proposalsDir))}),
}
`,
)

const onPage = base.length + made
console.log(`[scale] ${basename(from)} → ${out}`)
console.log(`[scale] page "${page}": ${base.length} ${locale} frames ×${copies} = ${onPage} frames at once (${frames.length} frames in the manifest)`)
console.log(`[scale] serve: LOUPE_SESSION_KEY_FILE=<scratch>/session.key node bin/design-board.mjs serve --config ${relative(process.cwd(), configFile)} --port 4444`)
