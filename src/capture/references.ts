/**
 * Copy/resize reference image folders (config.references) into outDir/references and describe them.
 *
 * Per spec: groupBy "folder" → one group per sub-folder (sorted, dotfiles skipped), "none" → one group.
 * Images (png/jpg/jpeg/webp, any case) sorted by name become
 *   references/<groupId>/<name>.webp        2× the display width (quality 85)
 *   references/<groupId>/<name>.small.webp  0.5× the display width
 * Unchanged sources (same size + mtime + display width) are skipped on re-runs; outputs of removed
 * images/groups are deleted. The source folder is only ever read.
 */
import { existsSync } from "node:fs"
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises"
import { extname, isAbsolute, join, resolve } from "node:path"
import sharp from "sharp"
import { hashString, slug } from "../shared/ids"
import type { ReferenceGroup, ReferenceSpec, ResolvedConfig } from "../shared/types"

const log = (msg: string) => console.log(`[references] ${msg}`)

const IMAGE_EXT = /\.(png|jpe?g|webp)$/i
const STATE_FILE = ".ingest.json"
/** bump when the output format changes so every image is redone */
const STATE_VERSION = 1
/** display width when a spec gives none (natural width, capped) */
const DEFAULT_MAX_WIDTH = 640

interface StateEntry {
  size: number
  mtimeMs: number
  displayWidth: number
  out: string
  /** display size */
  width: number
  height: number
}

interface GroupState {
  version: number
  entries: Record<string, StateEntry>
}

const natural = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" })

/** "U11_Home-dashboard-and-daily-log" → "U11 - Home dashboard and daily log"; further "_" become " · ". */
export function folderTitle(name: string): string {
  const m = /^([A-Za-z]{0,3}\d+[A-Za-z]?)_(.+)$/.exec(name)
  const body = (m ? m[2] : name)
    .split("_")
    .map((seg) => seg.replace(/-+/g, " ").replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join(" · ")
  return m ? `${m[1]} - ${body}` : body
}

/** "01_IMG_6207.PNG" → "01 · IMG 6207", "02-habit-garden.png" → "02 · Habit garden" (the order number stays: notes refer to it). */
export function imageName(file: string): string {
  const base = file.replace(/\.[^.]+$/, "")
  const m = /^(\d+)[\s._-]+(.+)$/.exec(base)
  const human = (t: string) => {
    const s = t.replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim()
    return s ? s[0].toUpperCase() + s.slice(1) : t
  }
  return m ? `${m[1]} · ${human(m[2])}` : human(base)
}

function safeName(base: string): string {
  return base.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "image"
}

async function readState(file: string): Promise<GroupState> {
  try {
    const s = JSON.parse(await readFile(file, "utf8")) as GroupState
    if (s.version === STATE_VERSION && s.entries) return s
  } catch {
    /* fresh */
  }
  return { version: STATE_VERSION, entries: {} }
}

async function writeAtomic(file: string, data: string | Buffer): Promise<void> {
  const tmp = `${file}.${process.pid}.tmp`
  await writeFile(tmp, data)
  await rename(tmp, file)
}

interface Job {
  src: string
  srcName: string
  outBase: string
  groupDir: string
  displayWidth: number | undefined
  prev?: StateEntry
  size: number
  mtimeMs: number
}

async function processImage(job: Job): Promise<StateEntry> {
  const meta = await sharp(job.src, { failOn: "none" }).metadata()
  const natW = meta.autoOrient?.width ?? meta.width ?? 1
  const natH = meta.autoOrient?.height ?? meta.height ?? 1
  const displayWidth = job.displayWidth ?? Math.min(natW, DEFAULT_MAX_WIDTH)
  const width = Math.round(displayWidth)
  const height = Math.max(1, Math.round((displayWidth * natH) / natW))
  const big = join(job.groupDir, `${job.outBase}.webp`)
  const small = join(job.groupDir, `${job.outBase}.small.webp`)
  const base = sharp(job.src, { failOn: "none" }).rotate()
  const [bigBuf, smallBuf] = await Promise.all([
    base.clone().resize({ width: Math.max(1, Math.round(displayWidth * 2)), withoutEnlargement: true }).webp({ quality: 85 }).toBuffer(),
    base.clone().resize({ width: Math.max(1, Math.round(displayWidth * 0.5)), withoutEnlargement: true }).webp({ quality: 80 }).toBuffer(),
  ])
  await writeAtomic(big, bigBuf)
  await writeAtomic(small, smallBuf)
  return { size: job.size, mtimeMs: job.mtimeMs, displayWidth: job.displayWidth ?? 0, out: job.outBase, width, height }
}

async function pool<T>(items: T[], n: number, fn: (item: T) => Promise<void>): Promise<void> {
  const queue = items.slice()
  await Promise.all(
    Array.from({ length: Math.min(n, queue.length) }, async () => {
      for (;;) {
        const item = queue.shift()
        if (item === undefined) return
        await fn(item)
      }
    }),
  )
}

async function ingestSpec(config: ResolvedConfig, spec: ReferenceSpec): Promise<ReferenceGroup[]> {
  const t0 = Date.now()
  const dir = isAbsolute(spec.dir) ? spec.dir : resolve(config.configDir, spec.dir)
  if (!existsSync(dir)) {
    log(`${spec.id}: folder not found (${dir}) — skipped`)
    return []
  }
  const root = join(config.outDir, "references")
  await mkdir(root, { recursive: true })

  // groups: [folder name, absolute folder]
  const folders: [string, string][] = []
  if (spec.groupBy === "folder") {
    for (const e of (await readdir(dir, { withFileTypes: true })).filter((e) => e.isDirectory() && !e.name.startsWith(".")).sort((a, b) => natural(a.name, b.name))) {
      folders.push([e.name, join(dir, e.name)])
    }
  } else {
    folders.push([dir.split(/[\\/]/).filter(Boolean).pop() ?? spec.id, dir])
  }

  const groups: ReferenceGroup[] = []
  const jobs: Job[] = []
  const states = new Map<string, { file: string; state: GroupState; next: GroupState }>()
  const keepGroups = new Set<string>()
  let unchanged = 0

  for (const [name, folder] of folders) {
    // slug() drops non-Latin letters: "Вдъхновение" would become "" — a short hash keeps Cyrillic
    // folder names apart; duplicates within a spec get -2, -3
    const base = `${spec.id}--${slug(name) || `g${hashString(name)}`}`
    let groupId = base
    for (let n = 2; keepGroups.has(groupId); n++) groupId = `${base}-${n}`
    keepGroups.add(groupId)
    const groupDir = join(root, groupId)
    await mkdir(groupDir, { recursive: true })
    const stateFile = join(groupDir, STATE_FILE)
    const state = await readState(stateFile)
    const next: GroupState = { version: STATE_VERSION, entries: {} }
    states.set(groupId, { file: stateFile, state, next })

    const files = (await readdir(folder, { withFileTypes: true }))
      .filter((e) => e.isFile() && !e.name.startsWith(".") && IMAGE_EXT.test(e.name))
      .map((e) => e.name)
      .sort(natural)
    const used = new Set<string>()
    for (const file of files) {
      let outBase = safeName(file.slice(0, -extname(file).length))
      for (let i = 2; used.has(outBase.toLowerCase()); i++) outBase = `${safeName(file.slice(0, -extname(file).length))}-${i}`
      used.add(outBase.toLowerCase())
      const src = join(folder, file)
      const st = await stat(src)
      const prev = state.entries[file]
      const fresh =
        prev &&
        prev.size === st.size &&
        prev.mtimeMs === st.mtimeMs &&
        prev.displayWidth === (spec.width ?? 0) &&
        prev.out === outBase &&
        existsSync(join(groupDir, `${outBase}.webp`)) &&
        existsSync(join(groupDir, `${outBase}.small.webp`))
      if (fresh) {
        next.entries[file] = prev
        unchanged++
      } else {
        jobs.push({ src, srcName: file, outBase, groupDir, displayWidth: spec.width, size: st.size, mtimeMs: st.mtimeMs, prev })
      }
    }

    let notes: string | undefined
    if (spec.notesFile) {
      const nf = join(folder, spec.notesFile)
      if (existsSync(nf)) notes = (await readFile(nf, "utf8")).replace(/\s+$/, "")
    }
    groups.push({
      id: groupId,
      spec: spec.id,
      page: spec.page,
      title: spec.groupBy === "folder" ? folderTitle(name) : spec.title,
      ...(notes ? { notes } : {}),
      width: spec.width ?? 0,
      images: files.map((f) => ({ file: "", small: "", width: 0, height: 0, name: f })),
    })
  }

  // resize what changed
  let done = 0
  const failed: string[] = []
  await pool(jobs, 4, async (job) => {
    const t1 = Date.now()
    try {
      const entry = await processImage(job)
      const gid = job.groupDir.split(/[\\/]/).pop()!
      states.get(gid)!.next.entries[job.srcName] = entry
    } catch (e) {
      failed.push(`${job.srcName}: ${(e as Error).message}`)
    }
    done++
    if (done % 10 === 0 || done === jobs.length) log(`${spec.id}: ${done}/${jobs.length} resized (last ${((Date.now() - t1) / 1000).toFixed(1)}s)`)
  })

  // fill image records, write state, drop stale outputs
  for (const g of groups) {
    const s = states.get(g.id)!
    g.images = g.images
      .filter((img) => s.next.entries[img.name])
      .map((img) => {
        const e = s.next.entries[img.name]
        return { file: `references/${g.id}/${e.out}.webp`, small: `references/${g.id}/${e.out}.small.webp`, width: e.width, height: e.height, name: imageName(img.name) }
      })
    if (!g.width) g.width = g.images[0]?.width ?? 0
    await writeAtomic(s.file, JSON.stringify(s.next, null, 2))
    const keep = new Set([STATE_FILE, ...Object.values(s.next.entries).flatMap((e) => [`${e.out}.webp`, `${e.out}.small.webp`])])
    for (const f of await readdir(join(root, g.id))) if (!keep.has(f)) await rm(join(root, g.id, f), { force: true })
  }
  for (const e of await readdir(root, { withFileTypes: true })) {
    if (e.isDirectory() && e.name.startsWith(`${spec.id}--`) && !keepGroups.has(e.name)) await rm(join(root, e.name), { recursive: true, force: true })
  }

  const images = groups.reduce((n, g) => n + g.images.length, 0)
  for (const f of failed) log(`${spec.id}: failed ${f}`)
  log(`${spec.id}: ${groups.length} groups, ${images} images (${jobs.length - failed.length} resized, ${unchanged} unchanged${failed.length ? `, ${failed.length} failed` : ""}) in ${((Date.now() - t0) / 1000).toFixed(1)}s`)
  return groups
}

export async function ingestReferences(config: ResolvedConfig): Promise<ReferenceGroup[]> {
  const out: ReferenceGroup[] = []
  for (const spec of config.references ?? []) {
    try {
      out.push(...(await ingestSpec(config, spec)))
    } catch (e) {
      log(`${spec.id}: ${(e as Error).message}`)
    }
  }
  return out
}
