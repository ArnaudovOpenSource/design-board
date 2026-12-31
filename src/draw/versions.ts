/**
 * Versions of drawings. A drawing keeps the ids of its frames: when it is drawn anew, or an earlier one is made
 * current, what stood there becomes a version (all its widths, in one run) and the new files take its place. So
 * the Changes page, `design-board changes` and `design-board versions` read a drawing like a captured screen.
 */
import { copyFile, readFile } from "node:fs/promises"
import { constants, existsSync } from "node:fs"
import { join } from "node:path"
import { writeAtomic } from "../capture/fsutil"
import type { DrawnSize, FrameMeta, Proposal, ResolvedConfig, VersionOrigin } from "../shared/types"
import { filesFor, mutateExtras, readExtras, removeFiles, stashFrame, VERSION_FILES } from "../versions/index"
import { DRAWN_TARGET, framed, redraw, type Drawn } from "./index"

const isDraftOf = (f: FrameMeta, proposal: string) => f.origin?.kind === "draft" && f.origin.proposal === proposal
const isVersionOf = (f: FrameMeta, proposal: string) => f.origin?.kind === "version" && f.origin.proposal === proposal

/** The same document, whichever frame it says it is. */
export const sameDocument = (a: string, b: string) => framed(a, "x") === framed(b, "x")

/** Files of a frame under another id; the document says which frame it is. */
async function copyFrame(outDir: string, f: FrameMeta, id: string): Promise<FrameMeta> {
  const files = filesFor(id, f)
  for (const k of VERSION_FILES) {
    const from = f[k]
    const to = files[k]
    if (!from || !to || !existsSync(join(outDir, from))) continue
    if (k === "html") await writeAtomic(join(outDir, to), framed(await readFile(join(outDir, from), "utf8"), id))
    else await copyFile(join(outDir, from), join(outDir, to), constants.COPYFILE_FICLONE)
  }
  return { ...f, ...files, id }
}

export interface Replaced {
  html: string
  sizes: DrawnSize[]
  /** the versions kept of what stood there, widest first; empty when nothing differs */
  kept: FrameMeta[]
}

/**
 * Put freshly made frames (`d`) in the place of the ones a drawing has. Frames of a width it had keep their id,
 * a width it no longer has stays only as a version.
 */
export async function replaceFrames(config: ResolvedConfig, p: Pick<Proposal, "id" | "sizes">, d: Drawn, why: VersionOrigin["why"]): Promise<Replaced> {
  const out = config.outDir
  const mine = readExtras(out).frames.filter((f) => isDraftOf(f, p.id) && p.sizes?.some((s) => s.frame === f.id))
  const sameWidths = mine.length === d.frames.length && d.frames.every((f) => mine.some((o) => o.width === f.width))
  const before = mine[0] && existsSync(join(out, mine[0].html)) ? await readFile(join(out, mine[0].html), "utf8") : null
  const same = sameWidths && before !== null && sameDocument(before, d.html)
  const at = new Date().toISOString()
  const kept: FrameMeta[] = []
  if (!same)
    for (const old of [...mine].sort((a, b) => b.width - a.width)) {
      const s = await stashFrame(out, old, { replacedAt: at, run: at, why, proposal: p.id })
      if (s) kept.push(s.version)
    }
  const now: FrameMeta[] = []
  for (const f of d.frames) {
    const old = mine.find((o) => o.width === f.width)
    const next = old ? await copyFrame(out, f, old.id) : f
    now.push({ ...next, target: DRAWN_TARGET, origin: { kind: "draft", proposal: p.id } })
  }
  const gone = new Set([...mine, ...d.frames, ...now, ...kept].map((f) => f.id))
  await mutateExtras(out, (x) => {
    x.frames = [...x.frames.filter((f) => !gone.has(f.id)), ...now, ...kept]
  })
  const live = new Set([...now, ...kept].map((f) => f.id))
  for (const f of [...d.frames, ...mine]) if (!live.has(f.id)) await removeFiles(out, f)
  return { html: framed(d.html, now[0].id), sizes: now.map((f) => ({ w: f.width, h: f.height, frame: f.id })), kept }
}

/** A copy of a drawing has frames of its own: drawing one anew must not change the other. */
export async function ownFrames(config: ResolvedConfig, of: Proposal, id: string): Promise<DrawnSize[]> {
  const out = config.outDir
  const all = readExtras(out).frames
  const mine: FrameMeta[] = []
  const sizes: DrawnSize[] = []
  for (const s of of.sizes ?? []) {
    const f = all.find((x) => x.id === s.frame)
    if (!f) throw new Error(`the frame of this drawing is missing: ${s.frame}`)
    const copy: FrameMeta = { ...(await copyFrame(out, f, `drawn-${id}--w${s.w}`)), origin: { kind: "draft", proposal: id } }
    mine.push(copy)
    sizes.push({ ...s, frame: copy.id })
  }
  await mutateExtras(out, (x) => void (x.frames = [...x.frames.filter((f) => !mine.some((m) => m.id === f.id)), ...mine]))
  return sizes
}

/**
 * Changes made by hand live in the document of the proposal only: pictures and measurements are still those of
 * the drawing. This makes them anew and keeps the ones before. null = nothing was changed by hand.
 */
export async function settleHand(config: ResolvedConfig, p: Proposal, html: string): Promise<Replaced | null> {
  const widest = readExtras(config.outDir).frames.find((f) => f.id === p.sizes?.[0]?.frame)
  const file = widest && join(config.outDir, widest.html)
  if (file && existsSync(file) && sameDocument(await readFile(file, "utf8"), html)) return null
  const d = await redraw(config, { title: p.title, html, widths: p.sizes!.map((s) => s.w) }, p.id)
  return replaceFrames(config, p, d, "drawing")
}

/** An earlier state of a drawing as it is put back: every width of the run this version belongs to. */
export async function earlier(config: ResolvedConfig, version: FrameMeta): Promise<Drawn> {
  const o = version.origin
  if (o?.kind !== "version" || !o.proposal) throw new Error(`not a version of a drawing: ${version.id}`)
  const frames = readExtras(config.outDir)
    .frames.filter((f) => isVersionOf(f, o.proposal!) && f.origin?.kind === "version" && f.origin.run === o.run)
    .sort((a, b) => b.width - a.width)
  const html = await readFile(join(config.outDir, frames[0].html), "utf8")
  return { html, frames, sizes: frames.map((f) => ({ w: f.width, h: f.height, frame: f.id })), warnings: [] }
}

/** Frames and versions of drawings that are not on the board any more. */
export async function dropGone(config: ResolvedConfig, proposals: readonly Proposal[]): Promise<void> {
  const used = new Set(proposals.flatMap((p) => [p.source, ...(p.sizes ?? []).map((s) => s.frame)]))
  const here = new Set(proposals.map((p) => p.id))
  const gone = readExtras(config.outDir).frames.filter((f) => (f.origin?.kind === "draft" && !used.has(f.id)) || (f.origin?.kind === "version" && f.origin.proposal !== undefined && !here.has(f.origin.proposal)))
  if (!gone.length) return
  const ids = new Set(gone.map((f) => f.id))
  await mutateExtras(config.outDir, (x) => void (x.frames = x.frames.filter((f) => !ids.has(f.id))))
  for (const f of gone) await removeFiles(config.outDir, f)
}
