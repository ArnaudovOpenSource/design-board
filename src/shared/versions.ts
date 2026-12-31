/** Which screens changed since when: read from the versions the board keeps (isomorphic). */
import type { ExtrasFile, FrameMeta } from "./types"

export interface ChangeRun {
  /** capture run (or "made current" moment) that replaced screens */
  run: string
  at: string
  why: "capture" | "restore" | "drawing"
  /** frames it changed */
  frames: number
  /** the drawing that was drawn anew or put back; captures have none */
  drawing?: string
}

export interface ChangedFrame {
  /** the current frame */
  frame: FrameMeta
  before: FrameMeta
  after: FrameMeta
  /** newest first */
  versions: FrameMeta[]
}

const isVersion = (f: FrameMeta) => f.origin?.kind === "version"

export function versionsByFrame(frames: readonly FrameMeta[]): Map<string, FrameMeta[]> {
  const out = new Map<string, FrameMeta[]>()
  for (const f of frames) if (f.origin?.kind === "version") out.set(f.origin.of, [...(out.get(f.origin.of) ?? []), f])
  for (const list of out.values()) list.sort((a, b) => replacedAt(b).localeCompare(replacedAt(a)))
  return out
}

const replacedAt = (f: FrameMeta) => (f.origin?.kind === "version" ? f.origin.replacedAt : "")

/** The moments something changed, newest first. */
export function changeRuns(frames: readonly FrameMeta[]): ChangeRun[] {
  const runs = new Map<string, ChangeRun>()
  for (const f of frames) {
    if (f.origin?.kind !== "version") continue
    const r = runs.get(f.origin.run)
    if (r) r.frames++
    else runs.set(f.origin.run, { run: f.origin.run, at: f.origin.replacedAt, why: f.origin.why, frames: 1, ...(f.origin.proposal ? { drawing: f.origin.proposal } : {}) })
  }
  return [...runs.values()].sort((a, b) => b.at.localeCompare(a.at))
}

/**
 * Every screen that is not what it was right before `since` (a run): the picture it had then beside the one it
 * has now. null = the last capture that changed something, and every drawing changed after it, each beside what
 * it was before its own last change. `pairs` = two versions chosen by hand for a screen.
 */
export function changedFrames(frames: readonly FrameMeta[], since: string | null, pairs: Record<string, { from: string; to: string }> = {}): ChangedFrame[] {
  const byId = new Map(frames.map((f) => [f.id, f]))
  const runs = changeRuns(frames)
  const chosen = since ? runs.find((r) => r.run === since)?.at : undefined
  const capture = runs.find((r) => !r.drawing)?.at
  const out: ChangedFrame[] = []
  const versions = versionsByFrame(frames)
  for (const frame of frames) {
    if (isVersion(frame)) continue
    const list = versions.get(frame.id)
    if (!list) continue
    const pair = pairs[frame.id]
    if (pair) {
      const before = byId.get(pair.from)
      const after = byId.get(pair.to)
      if (before && after) {
        out.push({ frame, before, after, versions: list })
        continue
      }
    }
    const drawn = frame.origin?.kind === "draft"
    const start = chosen ?? (drawn && !(capture && replacedAt(list[0]) < capture) ? replacedAt(list[0]) : capture)
    if (!start) continue
    // the oldest version that was still the current picture when that run began
    const before = [...list].reverse().find((v) => replacedAt(v) >= start)
    if (before) out.push({ frame, before, after: frame, versions: list })
  }
  return out
}

/** "27 Dec, 01:40" */
export function dayTime(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })
}

export const framesOf = (m: { frames: FrameMeta[] } | null, x: ExtrasFile | null): FrameMeta[] => [...(m?.frames ?? []), ...(x?.frames ?? [])]
