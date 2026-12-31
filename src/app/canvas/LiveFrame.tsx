/**
 * A live, same-origin iframe of a frozen frame (or proposal). On load it restores the recorded scroll
 * offsets, injects the active token overrides, and registers itself (InspectSlice.liveFrames). It only
 * takes pointer events while entered; then wheel/keys that the frame does not use are forwarded to the
 * board so panning, zooming and Esc keep working over it.
 * In a Compare pane (compare/pane.ts) it injects the pane's set instead of the active one, stays out
 * of the registry (the same node is live in several panes, and frames are never entered there), and
 * waits for its turn to load (compare/load-queue.ts: one frame document at a time across the panes).
 */
import { useCallback, useEffect, useRef, useState } from "react"
import { useStore } from "../store"
import { useBoundCss } from "../tweak/state"
import { useFrameInspector } from "../lib/inspect"
import { handleKeyDown } from "../shell/keyboard"
import { usePane } from "../compare/pane"
import { acquireLoadSlot } from "../compare/load-queue"

export const OVERRIDES_STYLE_ID = "loupe-token-overrides"

/** Scroll offsets recorded at capture time (data-loupe-scroll="left,top"). */
export function restoreScroll(doc: Document): void {
  const els = doc.querySelectorAll<HTMLElement>("[data-loupe-scroll]")
  els.forEach((el) => {
    const [l, t] = (el.getAttribute("data-loupe-scroll") ?? "0,0").split(",").map((v) => Number(v) || 0)
    if (el === doc.documentElement || el === doc.body) doc.defaultView?.scrollTo({ left: l, top: t, behavior: "instant" })
    else {
      el.scrollLeft = l
      el.scrollTop = t
    }
  })
}

/** Inserts / updates / removes <style id="loupe-token-overrides"> (last in <head>). */
export function applyOverrides(doc: Document | null | undefined, css: string): void {
  if (!doc?.head) return
  let el = doc.getElementById(OVERRIDES_STYLE_ID) as HTMLStyleElement | null
  if (!css) {
    el?.remove()
    return
  }
  if (!el) {
    el = doc.createElement("style")
    el.id = OVERRIDES_STYLE_ID
  }
  if (el.parentNode !== doc.head || el !== doc.head.lastElementChild) doc.head.appendChild(el)
  if (el.textContent !== css) el.textContent = css
}

function scrollableRoot(doc: Document): boolean {
  const win = doc.defaultView
  if (!win) return false
  const html = win.getComputedStyle(doc.documentElement).overflowY
  const body = doc.body ? win.getComputedStyle(doc.body).overflowY : "visible"
  if (html === "hidden" || html === "clip") return false
  if (html === "visible" && (body === "hidden" || body === "clip")) return false
  return true
}

/** Could the element under the pointer (or an ancestor) scroll by (dx, dy)? */
function canScroll(target: EventTarget | null, dx: number, dy: number): boolean {
  let el = target as Element | null
  if (!el || typeof (el as Element).tagName !== "string") return false
  const doc = el.ownerDocument
  const win = doc.defaultView
  if (!win) return false
  while (el) {
    const isRoot = el === doc.scrollingElement || el === doc.documentElement
    const st = win.getComputedStyle(el)
    const scrollY = isRoot ? scrollableRoot(doc) : /(auto|scroll|overlay)/.test(st.overflowY)
    const scrollX = isRoot ? scrollableRoot(doc) : /(auto|scroll|overlay)/.test(st.overflowX)
    if (dy && scrollY && el.scrollHeight > el.clientHeight + 1) {
      if (dy > 0 ? el.scrollTop + el.clientHeight < el.scrollHeight - 1 : el.scrollTop > 0) return true
    }
    if (dx && scrollX && el.scrollWidth > el.clientWidth + 1) {
      if (dx > 0 ? el.scrollLeft + el.clientWidth < el.scrollWidth - 1 : el.scrollLeft > 0) return true
    }
    if (isRoot) break
    el = el.parentElement
  }
  return false
}

/** Re-dispatch a wheel event from inside the frame onto the board pane (screen coordinates). */
export function forwardWheel(e: WheelEvent, iframe: HTMLIFrameElement): void {
  if (!e.ctrlKey && !e.metaKey && canScroll(e.target, e.deltaX, e.deltaY)) return
  e.preventDefault()
  const pane = iframe.closest(".lp-canvas")?.querySelector(".react-flow__pane")
  if (!pane) return
  const rect = iframe.getBoundingClientRect()
  const sx = iframe.offsetWidth ? rect.width / iframe.offsetWidth : 1
  const sy = iframe.offsetHeight ? rect.height / iframe.offsetHeight : 1
  pane.dispatchEvent(
    new WheelEvent("wheel", {
      deltaX: e.deltaX,
      deltaY: e.deltaY,
      deltaZ: e.deltaZ,
      deltaMode: e.deltaMode,
      clientX: rect.left + e.clientX * sx,
      clientY: rect.top + e.clientY * sy,
      screenX: e.screenX,
      screenY: e.screenY,
      ctrlKey: e.ctrlKey,
      metaKey: e.metaKey,
      shiftKey: e.shiftKey,
      altKey: e.altKey,
      bubbles: true,
      cancelable: true,
    }),
  )
}

export interface LiveFrameProps {
  nodeId: string
  frameId: string
  src: string
  width: number
  height: number
  entered: boolean
  colorScheme?: "light" | "dark"
  /** fires with true once loaded (the node fades the image out), false when the src changes */
  onReady?: (ready: boolean) => void
  /** tweak: the token set this frame always renders with (over the active set; a pane's set wins) */
  tokenSet?: string
}

export function LiveFrame({ nodeId, frameId, src, width, height, entered, colorScheme, onReady, tokenSet }: LiveFrameProps) {
  const ref = useRef<HTMLIFrameElement>(null)
  const [ready, setReady] = useState<HTMLIFrameElement | null>(null)
  const pane = usePane()
  const inPane = pane !== null
  const activeCss = useStore((s) => s.overrideCss)
  const boundCss = useBoundCss(pane ? undefined : tokenSet)
  const overrideCss = pane ? pane.overrideCss : (boundCss ?? activeCss)
  const cssRef = useRef(overrideCss)
  cssRef.current = overrideCss
  const registerLiveFrame = useStore((s) => s.registerLiveFrame)
  // Compare panes load one frame document at a time (the canvas loads at once)
  const [slotFor, setSlotFor] = useState<string | null>(null)
  const releaseRef = useRef<(() => void) | null>(null)
  useEffect(() => {
    if (!inPane) return
    const release = acquireLoadSlot(() => setSlotFor(src))
    releaseRef.current = release
    return () => {
      release()
      if (releaseRef.current === release) releaseRef.current = null
    }
  }, [inPane, src])
  const mayLoad = !inPane || slotFor === src

  // inspector hook: attaches hover/select listeners to the frame document while entered
  useFrameInspector(nodeId, frameId, ready, entered)

  // a new document is loading (proposal saved elsewhere, or a different frame)
  const lastSrc = useRef(src)
  useEffect(() => {
    if (lastSrc.current === src) return
    lastSrc.current = src
    setReady(null)
    onReady?.(false)
  }, [src, onReady])

  const onLoad = useCallback(() => {
    const iframe = ref.current
    const doc = iframe?.contentDocument
    if (!iframe || !doc || doc.URL === "about:blank") return
    releaseRef.current?.()
    restoreScroll(doc)
    applyOverrides(doc, cssRef.current)
    // layout can still shift while web fonts arrive
    void doc.fonts?.ready.then(() => {
      if (ref.current === iframe) restoreScroll(doc)
    })
    if (!inPane) registerLiveFrame(nodeId, iframe)
    setReady(iframe)
    onReady?.(true)
  }, [nodeId, registerLiveFrame, onReady, inPane])

  useEffect(() => {
    if (ready) applyOverrides(ready.contentDocument, overrideCss)
  }, [ready, overrideCss])

  useEffect(
    () => () => {
      if (!inPane) useStore.getState().registerLiveFrame(nodeId, null)
    },
    [nodeId, inPane],
  )

  // entered: forward keys (Esc, tools, zoom) and wheel gestures the frame does not consume
  useEffect(() => {
    if (!ready || !entered) return
    const win = ready.contentWindow
    if (!win) return
    const onKey = (e: KeyboardEvent) => handleKeyDown(e, { fromFrame: true })
    const onWheel = (e: WheelEvent) => forwardWheel(e, ready)
    win.addEventListener("keydown", onKey)
    win.addEventListener("wheel", onWheel, { passive: false })
    return () => {
      win.removeEventListener("keydown", onKey)
      win.removeEventListener("wheel", onWheel)
      // leaving the frame (Esc, click outside): hand keyboard focus back to the board, or every
      // shortcut would keep going to the now-inert frame document until the user clicks the board
      if (document.activeElement === ready) {
        ready.blur()
        window.focus()
      }
    }
  }, [ready, entered])

  if (!mayLoad) return null
  return (
    <iframe
      ref={ref}
      className="lp-live"
      src={src}
      // same origin for the board's own code (inspector, overrides, editor), but the document itself
      // can never run a script, submit a form, open a popup or navigate the board — frames and
      // proposals are untrusted HTML (proposals are committed and edited by anyone with the board)
      sandbox="allow-same-origin"
      title={`Live frame ${frameId}`}
      onLoad={onLoad}
      data-loaded={ready ? "" : undefined}
      tabIndex={entered ? 0 : -1}
      aria-hidden={entered ? undefined : true}
      style={{ width, height, pointerEvents: entered ? "auto" : "none", colorScheme }}
    />
  )
}
