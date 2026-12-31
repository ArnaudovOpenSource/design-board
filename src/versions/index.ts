/**
 * Versions of captured frames. A capture that changes a screen keeps the screen as it was — its files under
 * their own id in the same folders, so a version opens, inspects, renders and forks like any frame — and
 * never the same picture twice: when nothing changed, nothing is added.
 */
import { copyFile, readFile, readdir, stat, unlink } from "node:fs/promises"
import { constants, existsSync } from "node:fs"
import { join } from "node:path"
import sharp from "sharp"
import { writeJsonAtomic } from "../capture/fsutil"
import { diffFrames, summary, type DiffSide } from "../shared/diff"
import { attrOf, frameElements } from "../shared/frame-html"
import { versionId } from "../shared/ids"
import type { Census, CensusRow, FrameDiff, FrameMeta, VersionOrigin } from "../shared/types"
import { mutateExtras, readExtras } from "./extras"

export { readExtras, mutateExtras, allFrames } from "./extras"

/** The files of a frame (relative to the data root) under another frame id. */
export function filesFor(id: string, f: FrameMeta): Pick<FrameMeta, "html" | "thumb" | "thumbSmall" | "census" | "instances"> {
  return {
    html: `frames/${id}.html`,
    thumb: `thumbs/${id}.png`,
    thumbSmall: `thumbs/${id}.small.webp`,
    ...(f.census ? { census: `census/${id}.json` } : {}),
    ...(f.instances ? { instances: `instances/${id}.json` } : {}),
  }
}

const KEYS = ["html", "thumb", "thumbSmall", "census", "instances"] as const
export { KEYS as VERSION_FILES }

/** Copies share their blocks on APFS until one side is rewritten: keeping a version costs what changed. */
async function clone(from: string, to: string): Promise<void> {
  await copyFile(from, to, constants.COPYFILE_FICLONE)
}

export interface Stash {
  frame: FrameMeta
  version: FrameMeta
}

/** Before a capture writes over a frame: its files under the version id. null when there is nothing to keep. */
export async function stashFrame(outDir: string, frame: FrameMeta, origin: Omit<VersionOrigin, "kind" | "of">): Promise<Stash | null> {
  if (!existsSync(join(outDir, frame.html)) || !existsSync(join(outDir, frame.thumb))) return null
  const id = versionId(frame.id, frame.capturedAt)
  const files = filesFor(id, frame)
  for (const k of KEYS) {
    const src = frame[k]
    const dst = files[k]
    if (src && dst && existsSync(join(outDir, src))) await clone(join(outDir, src), join(outDir, dst))
  }
  const { original: _original, ...rest } = frame
  return { frame, version: { ...rest, ...files, id, target: "~version", origin: { kind: "version", of: frame.id, ...origin } } }
}

export async function dropStash(outDir: string, s: Stash): Promise<void> {
  await removeFiles(outDir, s.version)
}

/** A capture failed half way: the frame's own files as they were. */
export async function putBack(outDir: string, s: Stash): Promise<void> {
  for (const k of KEYS) {
    const src = s.version[k]
    const dst = s.frame[k]
    if (src && dst && existsSync(join(outDir, src))) await clone(join(outDir, src), join(outDir, dst))
  }
}

export async function removeFiles(outDir: string, f: FrameMeta): Promise<void> {
  for (const k of KEYS) if (f[k]) await unlink(join(outDir, f[k]!)).catch(() => {})
}

/** The versions of a frame, newest first. */
export function versionsOf(outDir: string, frame: string): FrameMeta[] {
  return readExtras(outDir)
    .frames.filter((f) => f.origin?.kind === "version" && f.origin.of === frame)
    .sort((a, b) => b.capturedAt.localeCompare(a.capturedAt))
}

// ── what changed ─────────────────────────────────────────────────────────────

async function side(outDir: string, f: FrameMeta): Promise<DiffSide> {
  const html = await readFile(join(outDir, f.html), "utf8")
  let rows: CensusRow[] = []
  if (f.census && existsSync(join(outDir, f.census))) rows = (JSON.parse(await readFile(join(outDir, f.census), "utf8")) as Census).rows
  const texts = new Map<string, string>()
  const pictures = new Map<string, string>()
  for (const [id, el] of frameElements(html)) {
    if (el.text) texts.set(id, el.text)
    const src = el.tag === "img" || el.tag === "video" ? (attrOf(el.attrs, "src") ?? attrOf(el.attrs, "poster")) : undefined
    if (src) pictures.set(id, src)
  }
  return { id: f.id, width: f.width, height: f.height, rows, texts, pictures }
}

interface Pixels {
  data: Buffer
  w: number
  h: number
}

async function pixels(outDir: string, f: FrameMeta): Promise<Pixels> {
  const { data, info } = await sharp(join(outDir, f.thumb), { limitInputPixels: false }).resize({ width: f.width, height: f.height, fit: "fill" }).removeAlpha().toColourspace("srgb").raw().toBuffer({ resolveWithObject: true })
  return { data, w: info.width, h: info.height }
}

const differs = (a: Pixels, b: Pixels, ax: number, ay: number, bx: number, by: number) => {
  const i = (ay * a.w + ax) * 3
  const j = (by * b.w + bx) * 3
  return Math.abs(a.data[i] - b.data[j]) + Math.abs(a.data[i + 1] - b.data[j + 1]) + Math.abs(a.data[i + 2] - b.data[j + 2]) > 72
}

/** Share of differing pixels between two elements' boxes (sampled on a grid of at most 120 × 120). Only for
 *  boxes of one size: another size is a change of its own. A box that only sits at another fraction of a pixel
 *  is drawn a little differently: the best of the nearest offsets counts. */
function compareBoxes(a: Pixels, b: Pixels, ra: CensusRow["r"], rb: CensusRow["r"]): number | null {
  if (ra[2] < 12 || ra[3] < 12 || Math.abs(ra[2] - rb[2]) > 1.5 || Math.abs(ra[3] - rb[3]) > 1.5) return null
  const nx = Math.min(120, Math.floor(ra[2]))
  const ny = Math.min(120, Math.floor(ra[3]))
  const share = (ox: number, oy: number): number | null => {
    let bad = 0
    let all = 0
    for (let y = 0; y < ny; y++)
      for (let x = 0; x < nx; x++) {
        const fx = (x + 0.5) / nx
        const fy = (y + 0.5) / ny
        const ax = Math.floor(ra[0] + ra[2] * fx)
        const ay = Math.floor(ra[1] + ra[3] * fy)
        const bx = Math.floor(rb[0] + rb[2] * fx) + ox
        const by = Math.floor(rb[1] + rb[3] * fy) + oy
        if (ax < 0 || ay < 0 || bx < 0 || by < 0 || ax >= a.w || ay >= a.h || bx >= b.w || by >= b.h) continue
        all++
        if (differs(a, b, ax, ay, bx, by)) bad++
      }
    return all ? bad / all : null
  }
  const first = share(0, 0)
  if (first === null || first <= 0.03) return first
  let best = first
  for (const [ox, oy] of [[-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [1, 1], [-1, 1], [1, -1]]) best = Math.min(best, share(ox, oy) ?? 1)
  // thin lines never fall on the same pixels twice: a small icon needs more to count as another one
  return Math.min(ra[2], ra[3]) < 32 && best < 0.18 ? 0 : best
}

/** Same size, same words, another picture: the places that differ, as boxes (32 px tiles, joined). */
function changedPlaces(a: Pixels, b: Pixels): [number, number, number, number][] {
  const T = 32
  const cols = Math.ceil(a.w / T)
  const rows = Math.ceil(Math.min(a.h, b.h) / T)
  const on = new Uint8Array(cols * rows)
  for (let ty = 0; ty < rows; ty++)
    for (let tx = 0; tx < cols; tx++) {
      let bad = 0
      for (let y = ty * T; y < Math.min((ty + 1) * T, a.h, b.h); y += 2) for (let x = tx * T; x < Math.min((tx + 1) * T, a.w, b.w); x += 2) if (differs(a, b, x, y, x, y)) bad++
      if (bad > 20) on[ty * cols + tx] = 1
    }
  const out: [number, number, number, number][] = []
  for (let i = 0; i < on.length; i++) {
    if (on[i] !== 1) continue
    let x0 = i % cols
    let x1 = x0
    let y0 = Math.floor(i / cols)
    let y1 = y0
    const queue = [i]
    on[i] = 2
    while (queue.length) {
      const k = queue.pop()!
      const x = k % cols
      const y = Math.floor(k / cols)
      x0 = Math.min(x0, x)
      x1 = Math.max(x1, x)
      y0 = Math.min(y0, y)
      y1 = Math.max(y1, y)
      for (let ddy = -1; ddy <= 1; ddy++)
        for (let ddx = -1; ddx <= 1; ddx++) {
          const nx = x + ddx
          const ny = y + ddy
          if (nx < 0 || ny < 0 || nx >= cols || ny >= rows || on[ny * cols + nx] !== 1) continue
          on[ny * cols + nx] = 2
          queue.push(ny * cols + nx)
        }
    }
    out.push([x0 * T, y0 * T, (x1 - x0 + 1) * T, (y1 - y0 + 1) * T])
  }
  return out.sort((p, q) => q[2] * q[3] - p[2] * p[3]).slice(0, 12)
}

/** Compare two frames (any two: versions, the current one). */
export async function compareFrames(outDir: string, before: FrameMeta, after: FrameMeta): Promise<FrameDiff> {
  const [a, b, pa, pb] = await Promise.all([side(outDir, before), side(outDir, after), pixels(outDir, before), pixels(outDir, after)])
  const diff = diffFrames(a, b, (x, y) => compareBoxes(pa, pb, x.r, y.r))
  if (!diff.changes.length && before.width === after.width && Math.abs(before.height - after.height) <= 1) {
    const places = changedPlaces(pa, pb)
    places.forEach((r, i) => diff.changes.push({ n: i + 1, kind: "picture", say: "This place looks different, its words and sizes are the same", count: 1, before: [r], after: [r] }))
    diff.words = summary(diff.changes, 0, before, after)
  }
  return diff
}

const cacheName = (a: FrameMeta, b: FrameMeta) => `${a.id}..${b.id}`

/** compareFrames, kept in <outDir>/diffs (a frame captured again has another day: the file is replaced). */
export async function changesBetween(outDir: string, before: FrameMeta, after: FrameMeta): Promise<FrameDiff> {
  const file = join(outDir, "diffs", `${cacheName(before, after)}.json`)
  const stamp = `${DIFF_VERSION}|${before.capturedAt}|${after.capturedAt}`
  try {
    const hit = JSON.parse(await readFile(file, "utf8")) as { stamp: string; diff: FrameDiff }
    if (hit.stamp === stamp) return hit.diff
  } catch {
    // not compared yet
  }
  const diff = await compareFrames(outDir, before, after)
  await writeJsonAtomic(file, { stamp, diff })
  return diff
}
/** bump when the comparison itself gets better */
const DIFF_VERSION = 2

// ── keep, make current, throw away ───────────────────────────────────────────

/** After a capture wrote the frame anew: keep the stash as a version, or drop it when nothing changed. */
export async function settleStash(outDir: string, s: Stash, now: FrameMeta): Promise<{ kept: boolean; diff: FrameDiff }> {
  const diff = await compareFrames(outDir, s.version, now)
  if (!diff.words) {
    await dropStash(outDir, s)
    return { kept: false, diff }
  }
  await mutateExtras(outDir, (x) => {
    x.frames = [...x.frames.filter((f) => f.id !== s.version.id), s.version]
  })
  await writeJsonAtomic(join(outDir, "diffs", `${cacheName(s.version, now)}.json`), { stamp: `${DIFF_VERSION}|${s.version.capturedAt}|${now.capturedAt}`, diff })
  return { kept: true, diff }
}

/**
 * Make a version the current frame again. The frame it replaces becomes a version (with its own day), the
 * version itself leaves the list: every picture of the screen is there once. The caller holds the capture
 * lock and writes the returned frame into the manifest.
 */
export async function makeCurrent(outDir: string, version: FrameMeta, current: FrameMeta): Promise<FrameMeta> {
  const at = new Date().toISOString()
  const s = await stashFrame(outDir, current, { replacedAt: at, run: at, why: "restore" })
  if (!s) throw new Error("the current frame has no files to keep")
  const files = filesFor(current.id, version)
  for (const k of KEYS) {
    const src = version[k]
    const dst = files[k]
    if (src && dst) await clone(join(outDir, src), join(outDir, dst))
  }
  const { origin: _origin, original: _original, fidelity: _fidelity, ...rest } = version
  const next: FrameMeta = { ...rest, ...files, id: current.id, target: current.target }
  await mutateExtras(outDir, (x) => {
    x.frames = [...x.frames.filter((f) => f.id !== version.id && f.id !== s.version.id), s.version]
  })
  await removeFiles(outDir, version)
  return next
}

export async function dropVersion(outDir: string, id: string): Promise<boolean> {
  let gone: FrameMeta[] = []
  await mutateExtras(outDir, (x) => {
    const one = x.frames.find((f) => f.id === id)?.origin
    if (one?.kind !== "version") return
    // a drawing is one document: its widths of one run go together
    gone = x.frames.filter((f) => f.id === id || (one.proposal && f.origin?.kind === "version" && f.origin.proposal === one.proposal && f.origin.run === one.run))
    x.frames = x.frames.filter((f) => !gone.includes(f))
  })
  if (!gone.length) return false
  for (const f of gone) await removeFiles(outDir, f)
  const dir = join(outDir, "diffs")
  if (existsSync(dir)) for (const n of await readdir(dir)) if (gone.some((f) => n.includes(f.id))) await unlink(join(dir, n)).catch(() => {})
  return true
}

export async function sizeOf(outDir: string, f: FrameMeta): Promise<number> {
  let n = 0
  for (const k of KEYS) if (f[k]) n += (await stat(join(outDir, f[k]!)).catch(() => null))?.size ?? 0
  return n
}
