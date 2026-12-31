/**
 * Camera bridge between the store (view slice: focusNode, fit, page cameras) and the mounted canvas.
 * The canvas registers a controller on init; callers queue work with onCanvasReady() until then.
 * Leaf module: no store or React imports.
 */
import type { Camera, Rect } from "../../shared/types"

/** 1 %: "fit all" must show even the largest screens page (App: ~770 frames) whole */
export const MIN_ZOOM = 0.01
export const MAX_ZOOM = 4

export interface CanvasController {
  getViewport(): Camera
  /** Animates when duration > 0; resolves when the move is done. */
  setViewport(camera: Camera, opts?: { duration?: number }): Promise<void>
  /** Canvas size in screen px. */
  size(): { w: number; h: number }
  /** Client (window) px → world px. */
  screenToWorld(p: { x: number; y: number }): { x: number; y: number }
}

let current: CanvasController | null = null
let queue: Array<() => void> = []

export function registerCanvas(ctl: CanvasController | null): void {
  current = ctl
  if (!ctl) return
  const pending = queue
  queue = []
  for (const fn of pending) {
    try {
      fn()
    } catch (err) {
      console.error("[design-board] canvas callback failed", err)
    }
  }
}

export function getCanvas(): CanvasController | null {
  return current
}

/** Runs `fn` now if the canvas is mounted, else as soon as it registers. */
export function onCanvasReady(fn: () => void): void {
  if (current) fn()
  else queue.push(fn)
}

export function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v))
}

export function boundsOf(rects: readonly Rect[]): Rect | null {
  if (!rects.length) return null
  let x0 = Infinity
  let y0 = Infinity
  let x1 = -Infinity
  let y1 = -Infinity
  for (const r of rects) {
    x0 = Math.min(x0, r.x)
    y0 = Math.min(y0, r.y)
    x1 = Math.max(x1, r.x + r.w)
    y1 = Math.max(y1, r.y + r.h)
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
}

/**
 * The camera that fits `rect` into a viewport of `size` with `padding` screen px around it.
 * align "top": when the rect is taller than the viewport at that zoom, show its top instead of its centre.
 */
export function fitCamera(
  rect: Rect,
  size: { w: number; h: number },
  opts: { padding?: number; minZoom?: number; maxZoom?: number; align?: "center" | "top" } = {},
): Camera {
  const pad = opts.padding ?? 64
  const availW = Math.max(40, size.w - pad * 2)
  const availH = Math.max(40, size.h - pad * 2)
  const zoom = clamp(Math.min(availW / Math.max(1, rect.w), availH / Math.max(1, rect.h)), opts.minZoom ?? MIN_ZOOM, opts.maxZoom ?? MAX_ZOOM)
  const x = size.w / 2 - (rect.x + rect.w / 2) * zoom
  const tall = rect.h * zoom > availH
  const y = opts.align === "top" && tall ? pad - rect.y * zoom : size.h / 2 - (rect.y + rect.h / 2) * zoom
  return { x, y, zoom }
}

/** The camera at `zoom` centred on `rect`. */
export function centerCamera(rect: Rect, size: { w: number; h: number }, zoom: number): Camera {
  const z = clamp(zoom, MIN_ZOOM, MAX_ZOOM)
  return { x: size.w / 2 - (rect.x + rect.w / 2) * z, y: size.h / 2 - (rect.y + rect.h / 2) * z, zoom: z }
}

/** Zoom around the canvas centre. */
export function zoomAroundCenter(cam: Camera, size: { w: number; h: number }, zoom: number): Camera {
  const z = clamp(zoom, MIN_ZOOM, MAX_ZOOM)
  const cx = (size.w / 2 - cam.x) / cam.zoom
  const cy = (size.h / 2 - cam.y) / cam.zoom
  return { x: size.w / 2 - cx * z, y: size.h / 2 - cy * z, zoom: z }
}
