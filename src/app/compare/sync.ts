/**
 * One camera for the Compare view's panes (docs/COLLAB.md §8). The panes are equal in size, so one
 * transform shows the same world rect in each: a move in any pane is applied to the others in the same
 * frame (React Flow's transform + d3's zoom state through syncViewport — the follower reports that as
 * an echo, which is never propagated again). While comparing, the canvas controller
 * (canvas/controller.ts) is a composite: setViewport moves every pane, size() is one pane, so focusNode,
 * fit all, zoom keys, deep links and following someone work unchanged.
 * Also the camera handoff between the canvas and the panes, both ways: what you were looking at stays
 * what you look at. Leaf module: no store or React imports.
 */
import type { Camera, Rect } from "../../shared/types"
import { MAX_ZOOM, MIN_ZOOM, fitCamera, getCanvas, registerCanvas, type CanvasController } from "../canvas/controller"

/** What a mounted pane (canvas/Canvas.tsx in pane mode) gives the sync. */
export interface PaneHandle {
  getViewport(): Camera
  /** Animates when duration > 0; every step comes back through the pane's onMove → PaneSync.move(). */
  setViewport(camera: Camera, opts?: { duration?: number }): Promise<unknown>
  /** Apply the shared camera without reporting it back (this pane follows). */
  follow(camera: Camera): void
  /** the pane's canvas size, screen px */
  size(): { w: number; h: number }
  /** client rect of the pane's canvas (which pane a screen point is in) */
  rect(): DOMRect | null
  screenToWorld(p: { x: number; y: number }): { x: number; y: number }
}

export interface CompareController extends CanvasController {
  readonly compare: true
  /** size of the whole compare area (every pane + its header): the canvas that replaces it on close */
  fullSize(): { w: number; h: number }
}

export function isCompareController(ctl: CanvasController | null | undefined): ctl is CompareController {
  return !!ctl && (ctl as Partial<CompareController>).compare === true
}

export function sameCamera(a: Camera, b: Camera): boolean {
  return Math.abs(a.x - b.x) < 0.01 && Math.abs(a.y - b.y) < 0.01 && Math.abs(a.zoom - b.zoom) < 1e-6
}

export class PaneSync {
  private panes: (PaneHandle | null)[] = []
  private ctl: CompareController | null = null
  private listener: ((camera: Camera) => void) | null = null
  /** the shared camera (last applied) */
  camera: Camera

  constructor(
    camera: Camera,
    private readonly fullSize: () => { w: number; h: number },
  ) {
    this.camera = camera
  }

  /** A pane mounted and measured (or unmounted: null). The first one registers the composite controller. */
  register(index: number, handle: PaneHandle | null): void {
    this.panes[index] = handle
    if (handle) {
      // a pane added later (or remounted) starts where the others are
      handle.follow(this.camera)
      if (!this.ctl) {
        this.ctl = this.controller()
        registerCanvas(this.ctl)
      }
    } else if (!this.panes.some(Boolean)) this.dispose()
  }

  /** The camera of pane `from` changed by itself (a gesture or an animation step): the others follow. */
  move(from: number, camera: Camera): void {
    this.camera = camera
    this.panes.forEach((p, i) => {
      if (p && i !== from) p.follow(camera)
    })
    this.listener?.(camera)
  }

  /** Every camera change (store camera, presence). */
  onCamera(fn: ((camera: Camera) => void) | null): void {
    this.listener = fn
  }

  /** Unregister the composite controller (if it is still the canvas). */
  dispose(): void {
    if (this.ctl && getCanvas() === this.ctl) registerCanvas(null)
    this.ctl = null
  }

  private lead(): PaneHandle | null {
    return this.panes.find((p): p is PaneHandle => !!p) ?? null
  }

  private controller(): CompareController {
    return {
      compare: true,
      getViewport: () => this.lead()?.getViewport() ?? this.camera,
      setViewport: async (camera, opts) => {
        const lead = this.lead()
        if (!lead) {
          this.camera = camera
          return
        }
        await lead.setViewport(camera, opts)
        // the lead reported every step; a pane that registered during the animation catches up here
        const end = lead.getViewport()
        if (!sameCamera(end, this.camera)) this.move(this.panes.indexOf(lead), end)
      },
      size: () => this.lead()?.size() ?? { w: 1, h: 1 },
      screenToWorld: (p) => {
        for (const h of this.panes) {
          const r = h?.rect()
          if (h && r && p.x >= r.left && p.x <= r.right && p.y >= r.top && p.y <= r.bottom) return h.screenToWorld(p)
        }
        return this.lead()?.screenToWorld(p) ?? p
      },
      fullSize: () => this.fullSize(),
    }
  }
}

/** The world rect a camera shows in a viewport of `size`. */
export function visibleRect(camera: Camera, size: { w: number; h: number }): Rect {
  const z = camera.zoom > 0 ? camera.zoom : 1
  return { x: -camera.x / z, y: -camera.y / z, w: size.w / z, h: size.h / z }
}

/** The camera that shows `rect` whole in a viewport of `size` (centred, no padding). */
export function cameraShowing(rect: Rect, size: { w: number; h: number }, padding = 0, maxZoom = MAX_ZOOM): Camera {
  return fitCamera(rect, size, { padding, minZoom: MIN_ZOOM, maxZoom })
}

// ── panes → canvas handoff ───────────────────────────────────────────────────────────────────────

let handoff: { page: string; camera: Camera } | null = null

/** Closing compare: the canvas that replaces the panes opens on the world rect the panes showed. */
export function handOffCamera(ctl: CompareController, page: string): Camera | null {
  const full = ctl.fullSize()
  const cam = ctl.getViewport()
  if (!(cam.zoom > 0) || full.w < 2 || full.h < 2) return null
  const camera = cameraShowing(visibleRect(cam, ctl.size()), full)
  handoff = { page, camera }
  return camera
}

/** The camera handed over for this page by a closing Compare view (once), else null. */
export function takeCanvasHandoff(page: string): Camera | null {
  const h = handoff
  handoff = null
  return h && h.page === page ? h.camera : null
}
