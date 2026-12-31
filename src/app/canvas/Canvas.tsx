/**
 * The board canvas: React Flow with Figma gestures (two-finger scroll pans, pinch / ⌘-scroll zooms
 * around the pointer, space-drag / middle-drag / Hand pans, marquee in the Move tool), controlled
 * nodes synced with the store, the live-frame budget, and the camera bridge (canvas/controller.ts).
 *
 * Pane mode (`pane` prop, docs/COLLAB.md §8): the same canvas as one pane of the Compare view, inside
 * its own ReactFlowProvider and PaneContext. Differences: the camera is shared through compare/sync.ts
 * (a move here is applied to the other panes; their echo is ignored) instead of registering the
 * controller itself; the live budget is the pane's share (useLive.panes); nothing is dragged; a frame
 * double-click opens it in the canvas with the pane's set (frames are not entered here); comment pins
 * live in the first pane only; my pointer shows as a crosshair in the other panes.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react"
import {
  ReactFlow,
  SelectionMode,
  ViewportPortal,
  useStoreApi,
  type NodeChange,
  type ReactFlowInstance,
  type Viewport,
} from "@xyflow/react"
import { nodeId as nid } from "../../shared/ids"
import type { Camera } from "../../shared/types"
import { useStore } from "../store"
import { isLiveFrameId } from "../../shared/live"
import { capLiveStories } from "../live/queue"
import type { CanvasNode, NoteNodeData, Tool } from "../store/contract"
import { savedCamera } from "../store/slices/view"
import { CommentLayer } from "./CommentLayer"
import { Boundary } from "../shell/Boundary"
// collaboration mount point (docs/COLLAB.md §4): live cursors + other people's selections, world coordinates
import { PresenceLayer } from "../collab/PresenceLayer"
// Compare view pane support (docs/COLLAB.md §8)
import { usePane } from "../compare/pane"
import { sameCamera, takeCanvasHandoff, type PaneHandle, type PaneSync } from "../compare/sync"
import { ComparePaneLayer, useComparePointer } from "../compare/PaneLayer"
import { openInCanvas } from "../compare/actions"
import { MAX_ZOOM, MIN_ZOOM, getCanvas, registerCanvas, type CanvasController } from "./controller"
import { computeVisibility, useLayerHover, useLive } from "./live"
import { frameIndex } from "./lod"
import { nodeTypes, type LoupeRFNode } from "./nodes"

type XY = { x: number; y: number }
type WH = { w: number; h: number }

const DEFAULT_Z: Record<CanvasNode["kind"], number> = { section: 0, label: 1, frame: 1, clip: 1, image: 1, native: 1, note: 2 }

/** Largest bitmap a Compare pane judges live frames by: re-renders are ≤ 960 px, and every pane uses
 *  the same rule so a frame is live in all panes or in none. */
const PANE_BITMAP_MAX = 960
/** Compare panes: a camera at rest this long may mount new live frames (a frame document is a long task:
 *  while panes pan or zoom together, what is live stays live and nothing new loads). */
const PANE_SETTLE_MS = 220
/** Compare panes: one more live frame per pane per pass, passes this far apart, until the set is full. */
const PANE_ADD_MS = 120

function labelOf(n: CanvasNode): string {
  switch (n.kind) {
    case "frame":
      return n.label
    case "clip":
    case "image":
      return n.label ?? n.id
    case "section":
    case "label":
      return n.title
    case "native":
      return String((n.props as { title?: unknown } | undefined)?.title ?? n.render)
    case "note":
      return "Note"
  }
}

interface RFCacheEntry {
  key: string
  rf: LoupeRFNode
}
type RFCache = WeakMap<CanvasNode, RFCacheEntry>

/** "canvas" = the board canvas; "pane" = the first Compare pane; "pane2" = the other panes (notes inert) */
type CanvasMode = "canvas" | "pane" | "pane2"

/** CanvasNode → React Flow node, reusing the previous object when nothing it depends on changed. */
function toRF(cache: RFCache, n: CanvasNode, selected: boolean, drag: XY | undefined, size: WH | undefined, tool: Tool, entered: string | null, mode: CanvasMode): LoupeRFNode {
  const isEntered = entered === n.id
  const key = `${mode}|${selected ? 1 : 0}|${tool}|${isEntered ? 1 : 0}|${drag ? `${drag.x},${drag.y}` : ""}|${size ? `${size.w},${size.h}` : ""}`
  const hit = cache.get(n)
  if (hit && hit.key === key) return hit.rf
  const w = size?.w ?? n.w
  const h = size?.h ?? n.h
  // in the other Compare panes notes are drawn but not edited (one text box, in the first pane)
  const inert = n.kind === "section" || (mode === "pane2" && n.kind === "note")
  const rf: LoupeRFNode = {
    id: n.id,
    type: n.kind,
    position: drag ?? { x: n.x, y: n.y },
    data: { n },
    width: w,
    height: h,
    // sizes are known exactly: mark the node measured (React Flow would otherwise re-measure every update)
    measured: { width: w, height: h },
    // the Compare view is for looking: positions (shared board content) are moved on the canvas
    draggable: mode === "canvas" && tool === "move" && !!n.draggable && !isEntered,
    selectable: tool === "move" && !inert,
    selected,
    zIndex: n.z ?? DEFAULT_Z[n.kind],
    className: isEntered ? "nodrag nowheel nopan" : undefined,
    // sections sit behind everything: let marquee/pan start on their empty area (the title stays clickable)
    style: inert ? { pointerEvents: "none" } : undefined,
    focusable: false,
    deletable: false,
    ariaLabel: labelOf(n),
  }
  cache.set(n, { key, rf })
  return rf
}

const IS_MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)
const ZOOM_KEYS = IS_MAC ? ["Meta"] : ["Control"]
const MULTI_KEYS = IS_MAC ? ["Meta", "Shift"] : ["Control", "Shift"]
const PAN_BUTTONS = [1, 2]
const NO_EDGES: never[] = []
const PRO = { hideAttribution: true }

/** One pane of the Compare view (compare/CompareView.tsx). */
export interface CanvasPaneProps {
  /** the shared camera of the panes */
  sync: PaneSync
  /** 0 = the first (left) pane */
  index: number
  /** camera at mount (the shared camera) */
  initialViewport: Camera
}

export function Canvas({ pane }: { pane?: CanvasPaneProps } = {}) {
  const nodes = useStore((s) => s.nodes)
  const selection = useStore((s) => s.selection)
  const entered = useStore((s) => s.entered)
  const tool = useStore((s) => s.tool)
  const paneInfo = usePane()
  const rfStore = useStoreApi<LoupeRFNode>()
  const wrapRef = useRef<HTMLDivElement>(null)
  const instRef = useRef<ReactFlowInstance<LoupeRFNode> | null>(null)
  const ctlRef = useRef<CanvasController | null>(null)
  const handleRef = useRef<PaneHandle | null>(null)
  const paneRef = useRef(pane)
  paneRef.current = pane
  const paneInfoRef = useRef(paneInfo)
  paneInfoRef.current = paneInfo
  const [rfCache] = useState<RFCache>(() => new WeakMap())
  const [drag, setDrag] = useState<Record<string, XY>>({})
  // live sizes while a node is being resized (NodeResizer on notes); the store gets the final size on release
  const [size, setSize] = useState<Record<string, WH>>({})

  const mode: CanvasMode = !pane ? "canvas" : pane.index === 0 ? "pane" : "pane2"
  // the comment tool works in the first pane (it hosts the pins); elsewhere a click selects
  const shownTool: Tool = mode === "pane2" && tool === "comment" ? "move" : tool
  const shownEntered = pane ? null : entered

  // ── nodes ──────────────────────────────────────────────────────────────────
  const selected = useMemo(() => new Set(selection), [selection])
  const rfNodes = useMemo(
    () => nodes.map((n) => toRF(rfCache, n, selected.has(n.id), drag[n.id], size[n.id], shownTool, shownEntered, mode)),
    [rfCache, nodes, selected, drag, size, shownTool, shownEntered, mode],
  )

  // a new layout supersedes any in-progress drag offsets and live sizes
  useEffect(() => {
    setDrag((d) => (Object.keys(d).length ? {} : d))
    setSize((d) => (Object.keys(d).length ? {} : d))
  }, [nodes])

  const onNodesChange = useCallback((changes: NodeChange<LoupeRFNode>[]) => {
    const st = useStore.getState()
    let sel: Set<string> | null = null
    let moved: Record<string, XY> | null = null
    let sized: Record<string, WH> | null = null
    for (const c of changes) {
      if (c.type === "select") {
        sel ??= new Set(st.selection)
        if (c.selected) sel.add(c.id)
        else sel.delete(c.id)
      } else if (c.type === "position" && c.position) {
        moved ??= {}
        moved[c.id] = { x: c.position.x, y: c.position.y }
      } else if (c.type === "dimensions" && c.dimensions && c.resizing !== undefined) {
        // only NodeResizer sets `resizing`; plain measurements are ignored (sizes come from the layout)
        sized ??= {}
        sized[c.id] = { w: c.dimensions.width, h: c.dimensions.height }
      }
    }
    if (sel) st.select([...sel])
    if (moved) {
      const m = moved
      setDrag((d) => ({ ...d, ...m }))
    }
    if (sized) {
      const z = sized
      setSize((d) => ({ ...d, ...z }))
    }
  }, [])

  const onNodeDragStop = useCallback((_e: MouseEvent | TouchEvent, _node: LoupeRFNode, dragged: LoupeRFNode[]) => {
    const st = useStore.getState()
    const notes: { id: string; x: number; y: number }[] = []
    const others: { id: string; x: number; y: number }[] = []
    for (const d of dragged) {
      const n = d.data.n
      const x = Math.round(d.position.x)
      const y = Math.round(d.position.y)
      if (n.x === x && n.y === y) continue
      if (n.kind === "note") notes.push({ id: (n as NoteNodeData).note, x, y })
      else others.push({ id: n.id, x, y })
    }
    for (const n of notes) st.updateNote(n.id, { x: n.x, y: n.y })
    if (others.length) {
      st.updateBoard(
        (b) => {
          for (const o of others) b.positions[o.id] = { x: o.x, y: o.y }
        },
        { label: others.length === 1 ? "Move" : `Move ${others.length} items` },
      )
    }
    setDrag({})
  }, [])

  // ── clicks ─────────────────────────────────────────────────────────────────
  const onNodeClick = useCallback((e: ReactMouseEvent, node: LoupeRFNode) => {
    const st = useStore.getState()
    if (st.entered && st.entered !== node.id) {
      st.enter(null)
      st.setSelectedEl(null)
      st.setHoverEl(null)
    }
    // sections are not RF-selectable (they never swallow marquees); their title selects them
    if (node.data.n.kind === "section" && st.tool === "move") st.select([node.id], e.shiftKey)
  }, [])

  const onNodeDoubleClick = useCallback((_e: ReactMouseEvent, node: LoupeRFNode) => {
    const st = useStore.getState()
    const n = node.data.n
    if (n.kind === "frame" || n.kind === "clip") {
      // frames are inspected on the canvas: open it there with this pane's token set
      const info = paneInfoRef.current
      if (info) openInCanvas(node.id, info.setId)
      else st.enter(node.id)
    } else if (n.kind === "section" || n.kind === "label" || n.kind === "image") st.focusNode(node.id)
  }, [])

  const onPaneClick = useCallback((e: ReactMouseEvent) => {
    const st = useStore.getState()
    if (st.tool === "note") {
      const inst = instRef.current
      if (!inst || !st.page) return
      const p = inst.screenToFlowPosition({ x: e.clientX, y: e.clientY })
      const id = st.addNote(st.page, Math.round(p.x - 20), Math.round(p.y - 20))
      if (id) st.select([nid.note(id)])
      st.setTool("move")
      // a note made far out would be a 30 px square: glide in so what is typed can be read
      if (id && inst.getViewport().zoom < 0.6) {
        const nodeId = nid.note(id)
        requestAnimationFrame(() => useStore.getState().focusNode(nodeId, { zoom: 1 }))
      }
      return
    }
    if (st.entered) {
      st.enter(null)
      st.setSelectedEl(null)
      st.setHoverEl(null)
    }
  }, [])

  const preventMenu = useCallback((e: ReactMouseEvent | MouseEvent) => e.preventDefault(), [])

  // Compare panes: the node under the pointer is outlined in every pane, and the pointer itself shows as
  // a crosshair at the same world point in the other panes (compare/PaneLayer.tsx)
  const onNodeMouseEnter = useCallback((_e: ReactMouseEvent, node: LoupeRFNode) => useLayerHover.getState().setHover(node.id), [])
  const onNodeMouseLeave = useCallback((_e: ReactMouseEvent, node: LoupeRFNode) => {
    if (useLayerHover.getState().id === node.id) useLayerHover.getState().setHover(null)
  }, [])
  const onPanePointerMove = useCallback((e: ReactPointerEvent) => {
    const p = paneRef.current
    const inst = instRef.current
    if (!p || !inst || e.pointerType === "touch") return
    const w = inst.screenToFlowPosition({ x: e.clientX, y: e.clientY })
    useComparePointer.getState().set(p.index, w.x, w.y)
  }, [])
  const onPanePointerLeave = useCallback(() => {
    const p = paneRef.current
    if (p && useComparePointer.getState().pane === p.index) useComparePointer.getState().set(null)
  }, [])

  // ── camera, visibility, live budget ────────────────────────────────────────
  const visTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const visLast = useRef(0)
  const camRaf = useRef(0)
  // Compare panes: when the camera last moved, and the timers of the passes after it settles
  const movedAt = useRef(0)
  const lastZoom = useRef(0)
  const settleTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const addTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const runVisibility = useCallback(() => {
    const { transform, width, height } = rfStore.getState()
    const [tx, ty, z] = transform
    if (!width || !height || !z) return
    const st = useStore.getState()
    const frames = frameIndex(st.manifest)
    const info = paneInfoRef.current
    // the pixels of the bitmap a node shows at its full level of detail: the capture thumbnail (2x for
    // narrow frames), or a token-set re-render (≤ 960 px) while a set is active. Compare panes judge
    // every frame by the same rule (≤ 960 px), so the live set is identical in all panes.
    const bitmapWidth = (n: CanvasNode): number => {
      if (n.kind !== "frame" && n.kind !== "clip") return n.w
      // a live story: its thumbnail is rendered at 2x for phone-width viewports
      if (n.kind === "frame" && n.live) return n.w * (n.live.size.vw <= 800 ? 2 : 1)
      const f = frames.get(n.frame)
      if (!f) return n.w
      const captured = f.width * (f.thumbScale ?? 1)
      const fullPx = info ? Math.min(captured, PANE_BITMAP_MAX) : st.renderedThumbs[n.frame] ? Math.min(f.width, 960) : captured
      const k = fullPx / f.width
      return n.kind === "clip" ? n.rect.w * k : fullPx
    }
    const { visible, live } = computeVisibility(
      st.nodes,
      { x: -tx / z, y: -ty / z, w: width / z, h: height / z, zoom: z },
      {
        entered: info ? null : st.entered,
        selection: st.selection,
        hasFrame: (id) => frames.has(id) || isLiveFrameId(id),
        bitmapWidth,
        dpr: window.devicePixelRatio || 1,
        budget: info?.liveBudget,
      },
    )
    if (info) {
      // while the panes move nothing new goes live (each frame document is a long task, times the
      // panes): what is live and still on screen stays. At rest, one more frame per pass.
      const lv = useLive.getState()
      const prev = lv.panes[info.id]
      const moving = performance.now() - movedAt.current < PANE_SETTLE_MS
      const keep: ReadonlySet<string> = moving ? new Set(visible) : live
      const next = new Set<string>()
      if (prev) for (const id of prev) if (keep.has(id)) next.add(id)
      let pending = false
      if (!moving) {
        const kept = next.size
        for (const id of live) {
          if (next.has(id)) continue
          if (next.size > kept) {
            pending = true
            break
          }
          next.add(id)
        }
      }
      lv.setPaneIds(info.id, next)
      if (pending && !addTimer.current) {
        addTimer.current = setTimeout(() => {
          addTimer.current = undefined
          runVisibilityRef.current()
        }, PANE_ADD_MS)
      }
      // panes share one camera: the first one reports what is on screen (render priority, re-renders)
      if (info.index === 0) st.setVisible(visible)
      return
    }
    st.setVisible(visible)
    useLive.getState().setIds(capLiveStories(live, st))
  }, [rfStore])

  const runVisibilityRef = useRef(runVisibility)
  runVisibilityRef.current = runVisibility

  const scheduleVisibility = useCallback(() => {
    if (visTimer.current) return
    const wait = Math.max(0, 100 - (performance.now() - visLast.current))
    visTimer.current = setTimeout(() => {
      visTimer.current = undefined
      visLast.current = performance.now()
      runVisibility()
    }, wait)
  }, [runVisibility])

  const liveBudget = paneInfo?.liveBudget
  useEffect(() => {
    scheduleVisibility()
  }, [nodes, selection, entered, liveBudget, scheduleVisibility])

  const setZoomVar = useCallback((zoom: number) => wrapRef.current?.style.setProperty("--z", String(zoom)), [])

  const onMove = useCallback(
    (e: unknown, vp: Viewport) => {
      setZoomVar(vp.zoom)
      scheduleVisibility()
      const p = paneRef.current
      if (p) {
        // live frames are upgraded once the shared camera rests (see runVisibility)
        movedAt.current = performance.now()
        // while the panes zoom, the compositor scales what it rasterized instead of rasterizing every
        // pane's live documents again at every step (compare.css: [data-zooming]); crisp again at rest
        const wrap = wrapRef.current
        if (wrap && lastZoom.current && Math.abs(vp.zoom - lastZoom.current) > 1e-6 && !wrap.hasAttribute("data-zooming")) wrap.setAttribute("data-zooming", "")
        lastZoom.current = vp.zoom
        clearTimeout(settleTimer.current)
        settleTimer.current = setTimeout(() => {
          settleTimer.current = undefined
          wrapRef.current?.removeAttribute("data-zooming")
          runVisibility()
        }, PANE_SETTLE_MS + 10)
        // a pane following the shared camera reports it back (syncViewport): that echo is not news
        if (!(e as { sync?: boolean } | null)?.sync) p.sync.move(p.index, { x: vp.x, y: vp.y, zoom: vp.zoom })
        return
      }
      if (!camRaf.current) {
        camRaf.current = requestAnimationFrame(() => {
          camRaf.current = 0
          const [x, y, zoom] = rfStore.getState().transform
          useStore.getState().setCamera({ x, y, zoom })
        })
      }
    },
    [rfStore, runVisibility, scheduleVisibility, setZoomVar],
  )

  const onInit = useCallback(
    (inst: ReactFlowInstance<LoupeRFNode>) => {
      instRef.current = inst
      setZoomVar(inst.getViewport().zoom)
      const size = () => {
        const s = rfStore.getState()
        const el = wrapRef.current
        return { w: s.width || el?.clientWidth || 0, h: s.height || el?.clientHeight || 0 }
      }
      // queued camera work (restore / deep link) needs the real canvas size: wait until it is measured
      let tries = 0
      const register = () => {
        const sz = size()
        if ((sz.w < 2 || sz.h < 2) && tries++ < 120) {
          requestAnimationFrame(register)
          return
        }
        if (instRef.current !== inst) return
        const measured = () => {
          const sz2 = size()
          return { w: Math.max(1, sz2.w), h: Math.max(1, sz2.h) }
        }
        const p = paneRef.current
        if (p) {
          const handle: PaneHandle = {
            getViewport: () => inst.getViewport(),
            setViewport: (c, o) => inst.setViewport(c, { duration: o?.duration ?? 0 }),
            follow: (c) => {
              const s = rfStore.getState()
              const [x, y, zoom] = s.transform
              if (sameCamera({ x, y, zoom }, c)) return
              // React Flow's transform and d3's zoom state together (what a controlled viewport does);
              // d3 reports it through onMove with a `sync` source event, which is ignored there
              rfStore.setState({ transform: [c.x, c.y, c.zoom] })
              s.panZoom?.syncViewport(c)
              setZoomVar(c.zoom)
              scheduleVisibility()
            },
            size: measured,
            rect: () => wrapRef.current?.getBoundingClientRect() ?? null,
            screenToWorld: (pt) => inst.screenToFlowPosition(pt),
          }
          handleRef.current = handle
          p.sync.register(p.index, handle)
          scheduleVisibility()
          return
        }
        const ctl: CanvasController = {
          getViewport: () => inst.getViewport(),
          setViewport: async (c, o) => {
            await inst.setViewport(c, { duration: o?.duration ?? 0 })
            setZoomVar(inst.getViewport().zoom)
          },
          size: measured,
          screenToWorld: (p) => inst.screenToFlowPosition(p),
        }
        ctlRef.current = ctl
        registerCanvas(ctl)
        scheduleVisibility()
      }
      register()
    },
    [rfStore, scheduleVisibility, setZoomVar],
  )

  // StrictMode mounts effects twice: re-register on the second mount, and reset the timer refs on
  // cleanup (a cleared-but-remembered timer id would block scheduleVisibility forever)
  const paneIndex = pane?.index
  const paneSync = pane?.sync
  const paneId = paneInfo?.id
  useEffect(() => {
    if (paneSync && paneIndex !== undefined) {
      if (handleRef.current) paneSync.register(paneIndex, handleRef.current)
    } else if (ctlRef.current && getCanvas() !== ctlRef.current) registerCanvas(ctlRef.current)
    return () => {
      if (paneSync && paneIndex !== undefined) {
        paneSync.register(paneIndex, null)
        if (paneId) useLive.getState().setPaneIds(paneId, null)
        if (useComparePointer.getState().pane === paneIndex) useComparePointer.getState().set(null)
      } else if (getCanvas() === ctlRef.current) registerCanvas(null)
      clearTimeout(visTimer.current)
      visTimer.current = undefined
      clearTimeout(settleTimer.current)
      settleTimer.current = undefined
      clearTimeout(addTimer.current)
      addTimer.current = undefined
      cancelAnimationFrame(camRaf.current)
      camRaf.current = 0
    }
  }, [paneSync, paneIndex, paneId])

  // React Flow treats every ctrl+wheel as a trackpad pinch and multiplies it by 10 on macOS: a physical
  // mouse wheel with Ctrl then zooms ×4 per notch. Re-dispatch wheel-sized deltas scaled down.
  useEffect(() => {
    const el = wrapRef.current
    if (!el || !IS_MAC) return
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey || (e as WheelEvent & { __loupeScaled?: boolean }).__loupeScaled) return
      if (e.deltaMode === 0 && Math.abs(e.deltaY) < 30) return // trackpad pinch: leave it alone
      e.preventDefault()
      e.stopImmediatePropagation()
      const scaled = new WheelEvent("wheel", {
        deltaX: 0,
        deltaY: (e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY) / 10,
        deltaMode: 0,
        clientX: e.clientX,
        clientY: e.clientY,
        screenX: e.screenX,
        screenY: e.screenY,
        ctrlKey: true,
        shiftKey: e.shiftKey,
        altKey: e.altKey,
        metaKey: e.metaKey,
        bubbles: true,
        cancelable: true,
      })
      Object.defineProperty(scaled, "__loupeScaled", { value: true })
      e.target?.dispatchEvent(scaled)
    }
    el.addEventListener("wheel", onWheel, { capture: true, passive: false })
    return () => el.removeEventListener("wheel", onWheel, { capture: true })
  }, [])

  // resize → visibility (React Flow tracks its own size)
  useEffect(() => {
    const el = wrapRef.current
    if (!el || typeof ResizeObserver === "undefined") return
    const ro = new ResizeObserver(() => scheduleVisibility())
    ro.observe(el)
    return () => ro.disconnect()
  }, [scheduleVisibility])

  const initialViewport = useMemo(() => {
    if (pane) return pane.initialViewport
    const st = useStore.getState()
    // a closing Compare view hands over the world rect its panes showed (compare/sync.ts)
    return takeCanvasHandoff(st.page) ?? savedCamera(st, st.page) ?? { x: 0, y: 0, zoom: 1 }
    // only for the first mount; later cameras are restored by the view slice
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const inPane = !!pane
  return (
    <div
      ref={wrapRef}
      className={`lp-canvas tool-${shownTool} absolute inset-0`}
      onContextMenu={preventMenu}
      onPointerMove={inPane ? onPanePointerMove : undefined}
      onPointerLeave={inPane ? onPanePointerLeave : undefined}
    >
      <ReactFlow<LoupeRFNode>
        nodes={rfNodes}
        edges={NO_EDGES}
        nodeTypes={nodeTypes}
        onNodesChange={onNodesChange}
        onNodeDragStop={inPane ? undefined : onNodeDragStop}
        onNodeClick={onNodeClick}
        onNodeDoubleClick={onNodeDoubleClick}
        onNodeMouseEnter={inPane ? onNodeMouseEnter : undefined}
        onNodeMouseLeave={inPane ? onNodeMouseLeave : undefined}
        onPaneClick={onPaneClick}
        onPaneContextMenu={preventMenu}
        onNodeContextMenu={preventMenu}
        // pan-on-scroll reports its first event via onMoveStart and settles via onMoveEnd only
        onMoveStart={onMove}
        onMove={onMove}
        onMoveEnd={onMove}
        onInit={onInit}
        defaultViewport={initialViewport}
        minZoom={MIN_ZOOM}
        maxZoom={MAX_ZOOM}
        panOnScroll
        panOnScrollSpeed={1}
        zoomOnScroll={false}
        zoomOnPinch
        zoomOnDoubleClick={false}
        zoomActivationKeyCode={ZOOM_KEYS}
        panActivationKeyCode="Space"
        panOnDrag={shownTool === "hand" ? true : PAN_BUTTONS}
        selectionOnDrag={shownTool === "move"}
        selectionMode={SelectionMode.Partial}
        selectionKeyCode="Shift"
        multiSelectionKeyCode={MULTI_KEYS}
        deleteKeyCode={null}
        onlyRenderVisibleElements
        nodesConnectable={false}
        nodesFocusable={false}
        edgesFocusable={false}
        elementsSelectable
        elevateNodesOnSelect={false}
        disableKeyboardA11y
        nodeDragThreshold={3}
        paneClickDistance={4}
        autoPanOnNodeDrag
        proOptions={PRO}
      >
        <ViewportPortal>
          {mode !== "pane2" && <CommentLayer />}
          <Boundary name="Presence layer" silent>
            <PresenceLayer />
          </Boundary>
          {inPane && (
            <Boundary name="Compare pane layer" silent>
              <ComparePaneLayer />
            </Boundary>
          )}
        </ViewportPortal>
      </ReactFlow>
    </div>
  )
}
