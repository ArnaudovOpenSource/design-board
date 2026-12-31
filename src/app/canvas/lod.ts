/**
 * Level of detail from the camera zoom, quantized: a node re-renders only when its on-screen size
 * crosses a threshold, never on every zoom frame. Constant-size labels scale through the --z CSS
 * variable instead (styles.css).
 */
import { useCallback, useMemo } from "react"
import { useStore as useFlowStore, type ReactFlowState } from "@xyflow/react"
import type { FrameMeta, Manifest } from "../../shared/types"

export type LodLevel = "dot" | "small" | "full"

export interface Lod {
  /** image resolution: dot/small → small thumb, full → full thumb */
  level: LodLevel
  /** the label row above the node fits */
  caption: boolean
  /** fold line, badges, image hi-res for references */
  detail: boolean
}

/** On-screen widths (px). */
export const LOD = {
  dot: 28,
  full: 500,
  captionMinWidth: 56,
  captionMinZoom: 0.07,
  /** screen height of a caption row (styles.css .lp-caption-row), checked against NodeBase.captionSpace */
  captionHeight: 22,
  detail: 320,
} as const

/** Device pixels per CSS pixel (2 on retina): bitmaps are judged by the pixels they get on screen. */
export function devicePixelRatio(): number {
  return typeof window !== "undefined" && window.devicePixelRatio > 0 ? window.devicePixelRatio : 1
}

function lodKey(worldW: number, zoom: number, captionSpace?: number, smallW?: number): string {
  const px = worldW * zoom
  // the small webp is sharp while it has at least as many pixels as the node gets on screen
  const full = smallW ? px * devicePixelRatio() > smallW * 1.05 : px >= LOD.full
  const level = px < LOD.dot ? "d" : full ? "f" : "s"
  const fits = !captionSpace || LOD.captionHeight <= captionSpace * zoom
  const caption = zoom >= LOD.captionMinZoom && px >= LOD.captionMinWidth && fits ? 1 : 0
  const detail = px >= LOD.detail ? 1 : 0
  return `${level}${caption}${detail}`
}

/**
 * `captionSpace`: world px free above the node (NodeBase.captionSpace) — the caption hides while it
 * would not fit. `smallW`: pixel width of the node's small bitmap (thumbSmall) — "full" starts where
 * that bitmap would be magnified on this screen.
 */
export function useLod(worldW: number, captionSpace?: number, smallW?: number): Lod {
  const key = useFlowStore(useCallback((s: ReactFlowState) => lodKey(worldW, s.transform[2], captionSpace, smallW), [worldW, captionSpace, smallW]))
  return useMemo(
    () => ({ level: key[0] === "d" ? "dot" : key[0] === "s" ? "small" : "full", caption: key[1] === "1", detail: key[2] === "1" }),
    [key],
  )
}

/** true while the camera zoom is below `z` (re-renders only when that flips). */
export function useZoomBelow(z: number): boolean {
  return useFlowStore(useCallback((s: ReactFlowState) => s.transform[2] < z, [z]))
}

/** true while `worldW` is at least `px` wide on screen. */
export function useScreenWidthAtLeast(worldW: number, px: number): boolean {
  return useFlowStore(useCallback((s: ReactFlowState) => worldW * s.transform[2] >= px, [worldW, px]))
}

const frameIndexes = new WeakMap<Manifest, Map<string, FrameMeta>>()

/** Frame id → FrameMeta (memoized per manifest object). */
export function frameIndex(m: Manifest | null | undefined): Map<string, FrameMeta> {
  if (!m) return new Map()
  let idx = frameIndexes.get(m)
  if (!idx) {
    idx = new Map(m.frames.map((f) => [f.id, f]))
    frameIndexes.set(m, idx)
  }
  return idx
}
