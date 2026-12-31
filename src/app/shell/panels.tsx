/**
 * Side panels: the resizable containers around LeftPanel / RightPanel, the header collapse buttons, the
 * slim handles at the canvas edges while a panel is collapsed, and the effects that keep the canvas
 * still while panels open, close or resize (and collapse them in narrow windows).
 *
 *   ⌘\        both panels           ⌥⌘[   left panel (Pages, Layers)     ⌥⌘]   right panel (Design …)
 * Widths, collapsed state and the folded left sections are per person (localStorage "loupe:ui").
 */
import { useEffect, useLayoutEffect, useRef, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react"
import { ChevronLeft, ChevronRight, PanelLeftClose, PanelRightClose } from "lucide-react"
import { useStore } from "../store"
import { PANEL_LIMITS } from "../store/slices/ui"
import { getCanvas } from "../canvas/controller"
import { Boundary } from "./Boundary"
import { IS_MAC, cx } from "./ui"

type Side = "left" | "right"

/** Shortcut labels (tooltips, the shortcuts sheet). */
export const PANEL_KEYS = {
  both: IS_MAC ? "⌘\\" : "Ctrl+\\",
  left: IS_MAC ? "⌥⌘[" : "Ctrl+Alt+[",
  right: IS_MAC ? "⌥⌘]" : "Ctrl+Alt+]",
} as const

const LABEL: Record<Side, { show: string; hide: string }> = {
  left: { show: "Show pages and layers", hide: "Hide pages and layers" },
  right: { show: "Show the inspector", hide: "Hide the inspector" },
}

/** ⌘\ toggles both, ⌥⌘[ / ⌥⌘] one side. Returns true when the key was a panel shortcut. */
export function panelShortcut(e: KeyboardEvent): boolean {
  if (!(e.metaKey || e.ctrlKey)) return false
  const s = useStore.getState()
  if (e.altKey && !e.shiftKey && e.code === "BracketLeft") {
    s.toggleLeft()
    return true
  }
  if (e.altKey && !e.shiftKey && e.code === "BracketRight") {
    s.toggleRight()
    return true
  }
  if (!e.altKey && (e.key === "\\" || e.code === "Backslash")) {
    toggleBothPanels()
    return true
  }
  return false
}

/** ⌘\: hide both panels, or show both when both are hidden. */
export function toggleBothPanels(): void {
  const s = useStore.getState()
  const anyOpen = !s.leftCollapsed || !s.rightCollapsed
  if (anyOpen) {
    if (!s.leftCollapsed) s.toggleLeft()
    if (!s.rightCollapsed) s.toggleRight()
  } else {
    s.toggleLeft()
    s.toggleRight()
  }
}

/** The collapse button in a panel header. */
export function PanelCollapseButton({ side, className }: { side: Side; className?: string }) {
  const toggle = useStore((s) => (side === "left" ? s.toggleLeft : s.toggleRight))
  return (
    <button
      type="button"
      aria-label={LABEL[side].hide}
      data-tip={LABEL[side].hide}
      data-tip-kbd={PANEL_KEYS[side]}
      onClick={toggle}
      className={cx("flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-fg-3 transition-colors duration-100 hover:bg-hover hover:text-fg", className)}
    >
      {side === "left" ? <PanelLeftClose size={14} strokeWidth={1.75} /> : <PanelRightClose size={14} strokeWidth={1.75} />}
    </button>
  )
}

/** The drag handle on a panel's inner edge (also a keyboard separator: ← → resize, Enter resets). */
function ResizeHandle({ side }: { side: Side }) {
  const width = useStore((s) => (side === "left" ? s.leftWidth : s.rightWidth))
  const drag = useRef<{ x0: number; w0: number; id: number } | null>(null)
  const lim = PANEL_LIMITS[side]
  const sign = side === "left" ? 1 : -1

  const set = (px: number, persist?: boolean) => useStore.getState().setPanelWidth(side, px, { persist })
  const onDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = { x0: e.clientX, w0: width, id: e.pointerId }
    document.documentElement.dataset.resizing = ""
  }
  const onMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current
    if (!d || d.id !== e.pointerId) return
    set(d.w0 + sign * (e.clientX - d.x0))
  }
  const onUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current
    if (!d || d.id !== e.pointerId) return
    drag.current = null
    delete document.documentElement.dataset.resizing
    set(d.w0 + sign * (e.clientX - d.x0), true)
  }
  const onKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 48 : 16
    if (e.key === "ArrowLeft") set(width - sign * step, true)
    else if (e.key === "ArrowRight") set(width + sign * step, true)
    else if (e.key === "Home") set(lim.min, true)
    else if (e.key === "End") set(lim.max, true)
    else if (e.key === "Enter") set(lim.def, true)
    else return
    e.preventDefault()
    e.stopPropagation()
  }

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={side === "left" ? "Resize pages and layers" : "Resize the inspector"}
      aria-valuemin={lim.min}
      aria-valuemax={lim.max}
      aria-valuenow={width}
      tabIndex={0}
      data-tip="Drag to resize · double-click to reset"
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
      onDoubleClick={() => set(lim.def, true)}
      onKeyDown={onKey}
      className={cx("lp-resize group absolute inset-y-0 z-30 w-2 cursor-col-resize outline-none", side === "left" ? "-right-1" : "-left-1")}
    >
      <div className="lp-resize-line pointer-events-none absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 bg-accent opacity-0 transition-opacity duration-100 group-hover:opacity-100 group-focus-visible:opacity-100" />
    </div>
  )
}

/** A side panel: its width, its resize handle, and an error boundary. Renders nothing while collapsed. */
export function SidePanel({ side, name, children }: { side: Side; name: string; children: ReactNode }) {
  const collapsed = useStore((s) => (side === "left" ? s.leftCollapsed : s.rightCollapsed))
  const width = useStore((s) => (side === "left" ? s.leftWidth : s.rightWidth))
  if (collapsed) return null
  return (
    <div className="relative flex shrink-0" style={{ width }} data-panel={side}>
      <Boundary name={name} className={cx("grid w-full place-items-center bg-panel p-3", side === "left" ? "border-r border-line" : "border-l border-line")}>
        {children}
      </Boundary>
      <ResizeHandle side={side} />
    </div>
  )
}

/** The slim handles at the canvas edges while a panel is collapsed (inside <main>). */
export function PanelEdgeHandles() {
  const left = useStore((s) => s.leftCollapsed)
  const right = useStore((s) => s.rightCollapsed)
  const ready = useStore((s) => s.status === "ready")
  if (!ready) return null
  return (
    <>
      {left && <EdgeHandle side="left" />}
      {right && <EdgeHandle side="right" />}
    </>
  )
}

function EdgeHandle({ side }: { side: Side }) {
  const toggle = useStore((s) => (side === "left" ? s.toggleLeft : s.toggleRight))
  return (
    <button
      type="button"
      aria-label={LABEL[side].show}
      data-tip={LABEL[side].show}
      data-tip-kbd={PANEL_KEYS[side]}
      onClick={toggle}
      className={cx(
        "lp-edge-handle lp-anim-fade absolute top-1/2 z-30 flex h-14 w-4 -translate-y-1/2 items-center justify-center border-[var(--ui-line-strong)] bg-panel text-fg-2 shadow-[0_1px_4px_rgb(0_0_0/0.18)] transition-[width,color] duration-150 hover:w-5 hover:text-fg",
        side === "left" ? "left-0 rounded-r-md border-y border-r" : "right-0 rounded-l-md border-y border-l",
      )}
    >
      {side === "left" ? <ChevronRight size={12} strokeWidth={2} /> : <ChevronLeft size={12} strokeWidth={2} />}
    </button>
  )
}

/**
 * Window width → narrow-window collapse; left panel width → shift the camera so the canvas content
 * stays where it was on screen (the canvas grows or shrinks on its left edge). Mount once in the shell.
 */
export function usePanelEffects(): void {
  const fit = useStore((s) => s.fitPanelsToWindow)
  useEffect(() => {
    let raf = 0
    const run = () => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => fit(window.innerWidth))
    }
    fit(window.innerWidth)
    window.addEventListener("resize", run)
    return () => {
      cancelAnimationFrame(raf)
      window.removeEventListener("resize", run)
    }
  }, [fit])

  const leftEdge = useStore((s) => (s.leftCollapsed ? 0 : s.leftWidth))
  const prev = useRef(leftEdge)
  // after the DOM moved the canvas edge, before paint: no visible jump
  useLayoutEffect(() => {
    const d = leftEdge - prev.current
    prev.current = leftEdge
    if (!d) return
    const ctl = getCanvas()
    if (!ctl || useStore.getState().compareView) return
    const cam = ctl.getViewport()
    void ctl.setViewport({ x: cam.x - d, y: cam.y, zoom: cam.zoom })
  }, [leftEdge])
}
