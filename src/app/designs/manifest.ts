/**
 * The manifest the board works with: the last capture, the frames kept besides it (extras.json: earlier
 * versions) and the board's own pages. Everything that shows a frame finds it by id in `frames`.
 */
import { withBoardPages } from "../../shared/board-pages"
import type { ExtrasFile, Manifest } from "../../shared/types"
import { withLivePage } from "../live/store"

let captured: Manifest | null = null
let extras: ExtrasFile | null = null

export function boardManifest(patch: { manifest?: Manifest | null; extras?: ExtrasFile | null }): Manifest | null {
  if ("manifest" in patch) captured = patch.manifest ?? null
  if ("extras" in patch) extras = patch.extras ?? null
  const m = withLivePage(captured)
  if (!m) return m
  return withBoardPages({ ...m, frames: [...m.frames, ...(extras?.frames ?? [])] })
}

/** frames of the last capture only (counts on the cover and in the panel) */
export function capturedCount(m: Manifest | null): number {
  return m?.frames.reduce((n, f) => n + (f.origin ? 0 : 1), 0) ?? 0
}
