/**
 * useFrameInspector — element hover/select inside an entered live frame.
 *
 * While active, the frame document gets a transparent full-size shield (#loupe-inspect-shield) on
 * top of the page: the page never sees the pointer, so no :hover/:focus styles, cursor changes, link
 * navigation or form submits leak into what is being inspected, and the computed styles shown in the
 * Design panel are the resting state. Pointer listeners sit on the frame document (capture phase);
 * the element under the pointer is found with elementsFromPoint (every element is made hit-testable
 * while inspecting, so pointer-events:none icons can be picked too). Wheel events scroll the
 * scrollable container under the pointer. Rects are frame-local CSS px (the iframe is unscaled
 * inside; the canvas scales it from outside) and are re-measured on scroll, resize and DOM changes.
 *
 * Keys (frame focused): Esc leave · Enter first child · Shift+Enter parent · Tab / Shift+Tab next /
 * previous sibling · Alt+click instance root. In proposals also: double-click edit text,
 * Cmd+Z / Shift+Cmd+Z undo/redo, Cmd+D duplicate, Delete/Backspace delete. Other keys are forwarded to
 * the board so its shortcuts keep working.
 */
import { useEffect } from "react"
import { create } from "zustand"
import type { ElementRef } from "../store/contract"
import { useStore } from "../store"
import { useShell } from "../shell/state"
import { bumpCssEpoch } from "./css-index"
import {
  abandonEdits,
  commitTextEdit,
  deleteEl,
  duplicateEl,
  editTarget,
  isContentEl,
  isTextEditable,
  isTextEditing,
  redo,
  startTextEdit,
  undo,
  useEditStore,
} from "./dom-edit"

const SHIELD_ID = "loupe-inspect-shield"
const STYLE_ID = "loupe-inspect"

/** Bumps (rAF-throttled) whenever an inspected frame scrolls, resizes or its DOM/styles change — panels
 *  that read computed styles subscribe to it. */
export const useInspectTick = create<{ tick: number }>(() => ({ tick: 0 }))

const INSPECT_CSS = `
#${SHIELD_ID}{position:fixed!important;inset:0!important;z-index:2147483647!important;display:block!important;margin:0!important;padding:0!important;border:0!important;background:transparent!important;cursor:default!important;pointer-events:auto!important;transform:none!important}
html.loupe-text-editing #${SHIELD_ID}{display:none!important}
html:not(.loupe-text-editing) *{pointer-events:auto!important;user-select:none!important}
[data-loupe-editing]{outline:none!important;cursor:text!important;user-select:text!important;-webkit-user-select:text!important}
`

export function useFrameInspector(nodeId: string, frameId: string, iframe: HTMLIFrameElement | null, active: boolean): void {
  useEffect(() => {
    if (!active || !iframe) return
    let detach: (() => void) | null = null
    const attach = () => {
      detach?.()
      detach = null
      const doc = iframe.contentDocument
      if (!doc?.documentElement?.hasAttribute("data-loupe-frame")) return
      detach = attachInspector(nodeId, frameId, iframe, doc)
    }
    const doc = iframe.contentDocument
    if (doc && doc.readyState !== "loading" && doc.documentElement?.hasAttribute("data-loupe-frame")) attach()
    iframe.addEventListener("load", attach)
    return () => {
      iframe.removeEventListener("load", attach)
      detach?.()
      abandonEdits(nodeId)
      const s = useStore.getState()
      if (s.hoverEl?.node === nodeId) s.setHoverEl(null)
      if (s.selectedEl?.node === nodeId) s.setSelectedEl(null)
    }
  }, [nodeId, frameId, iframe, active])
}

/** Frame-local rect of an element (document coordinates of the frame). */
export function frameRect(el: Element): ElementRef["rect"] {
  const r = el.getBoundingClientRect()
  const win = el.ownerDocument.defaultView
  return { x: r.left + (win?.scrollX ?? 0), y: r.top + (win?.scrollY ?? 0), w: r.width, h: r.height }
}

function attachInspector(nodeId: string, frameId: string, iframe: HTMLIFrameElement, doc: Document): () => void {
  const win = doc.defaultView!
  const store = useStore.getState
  const frame = doc.documentElement.getAttribute("data-loupe-frame") || frameId

  // ── shield + inspect styles ──
  let style = doc.getElementById(STYLE_ID) as HTMLStyleElement | null
  if (!style) {
    style = doc.createElement("style")
    style.id = STYLE_ID
    style.setAttribute("data-loupe-editor", "")
    ;(doc.head ?? doc.documentElement).appendChild(style)
  }
  style.textContent = INSPECT_CSS
  let shield = doc.getElementById(SHIELD_ID)
  if (!shield) {
    shield = doc.createElement("div")
    shield.id = SHIELD_ID
    shield.setAttribute("data-loupe-editor", "")
    doc.documentElement.appendChild(shield)
  }
  const shieldEl = shield

  const ref = (el: Element): ElementRef | null => {
    const id = el.getAttribute("data-loupe-id")
    return id ? { node: nodeId, frame, el: id, rect: frameRect(el) } : null
  }
  const byId = (id: string) => doc.querySelector(`[data-loupe-id="${CSS.escape(id)}"]`)

  const elementAt = (x: number, y: number): Element | null => {
    const list = doc.elementsFromPoint(x, y)
    for (const n of list) {
      if (n === shieldEl || n.hasAttribute("data-loupe-editor")) continue
      const hit = n.closest("[data-loupe-id]")
      if (hit && isContentEl(hit)) return hit
    }
    return null
  }

  const select = (el: Element | null) => {
    const s = store()
    if (!el) {
      s.setSelectedEl(null)
      return
    }
    const r = ref(el)
    if (!r) return
    s.setSelectedEl(r)
    if (!s.selection.includes(nodeId) || s.selection.length !== 1) s.select([nodeId])
  }
  const current = (): Element | null => {
    const sel = store().selectedEl
    return sel && sel.node === nodeId ? byId(sel.el) : null
  }

  // ── hover (rAF-throttled) ──
  let px = -1
  let py = -1
  let raf = 0
  const hoverFrame = () => {
    raf = 0
    if (px < 0) return
    const el = elementAt(px, py)
    store().setHoverEl(el ? ref(el) : null)
  }
  const onMove = (e: PointerEvent) => {
    px = e.clientX
    py = e.clientY
    if (!raf) raf = win.requestAnimationFrame(hoverFrame)
  }
  const onLeave = (e: MouseEvent) => {
    if (e.relatedTarget) return
    px = py = -1
    if (store().hoverEl?.node === nodeId) store().setHoverEl(null)
  }

  // ── click / select ──
  const editingEl = () => doc.querySelector("[data-loupe-editing]")
  const insideEditing = (t: EventTarget | null) => {
    const ed = editingEl()
    return !!ed && t instanceof win.Node && ed.contains(t as Node)
  }
  const onClick = (e: MouseEvent) => {
    if (insideEditing(e.target)) return
    e.preventDefault()
    e.stopPropagation()
    if (isTextEditing()) commitTextEdit()
    let el = elementAt(e.clientX, e.clientY)
    if (el && e.altKey) {
      const cur = current()
      let root = el.closest("[data-loupe-inst]")
      // a second Alt+click on the selected root climbs to the next instance root
      if (root && cur && root === cur) root = root.parentElement?.closest("[data-loupe-inst]") ?? root
      el = root ?? el
    }
    select(el)
    win.focus()
  }
  const onDblClick = (e: MouseEvent) => {
    if (insideEditing(e.target)) return
    e.preventDefault()
    e.stopPropagation()
    const t = editTarget(nodeId)
    if (!t) return
    const el = elementAt(e.clientX, e.clientY)
    if (!el) return
    // like Figma: a double-click on a group goes into the deepest text layer under the pointer
    // ("Good evening, <span>Ana</span>" edits the span or the h1, whichever holds the text there)
    let target: Element | null = isTextEditable(el) ? el : null
    if (!target) {
      for (const n of doc.elementsFromPoint(e.clientX, e.clientY)) {
        if (n === shieldEl || n.hasAttribute("data-loupe-editor")) continue
        const hit = n.closest("[data-loupe-id]")
        if (hit && isContentEl(hit) && isTextEditable(hit) && el.contains(hit)) {
          target = hit
          break
        }
      }
    }
    select(target ?? el)
    if (target) startTextEdit(t, target as HTMLElement)
    else useShell.getState().toast("This layer holds other layers: double-click a text inside it, or use Edit text in the panel")
  }
  const block = (e: Event) => {
    if (insideEditing(e.target) && e.type !== "submit") return
    e.preventDefault()
    e.stopPropagation()
  }
  const onPointerDown = (e: PointerEvent) => {
    if (insideEditing(e.target)) return
    if (e.button === 1) e.preventDefault() // no autoscroll
  }

  // ── wheel: scroll the container under the pointer when it can move that way; otherwise let the
  //    event reach the canvas forwarding in LiveFrame (pan / zoom the board) ──
  const scrollTarget = (el: Element | null, dx: number, dy: number): Element | null => {
    let n: Element | null = el
    while (n && n !== doc.documentElement && n !== doc.body) {
      const cs = win.getComputedStyle(n)
      if (dy && /(auto|scroll|overlay)/.test(cs.overflowY) && n.scrollHeight > n.clientHeight + 1) {
        if (dy > 0 ? n.scrollTop + n.clientHeight < n.scrollHeight - 1 : n.scrollTop > 0) return n
      }
      if (dx && /(auto|scroll|overlay)/.test(cs.overflowX) && n.scrollWidth > n.clientWidth + 1) {
        if (dx > 0 ? n.scrollLeft + n.clientWidth < n.scrollWidth - 1 : n.scrollLeft > 0) return n
      }
      n = n.parentElement
    }
    return null
  }
  const onWheel = (e: WheelEvent) => {
    if (e.ctrlKey || e.metaKey || insideEditing(e.target)) return
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? win.innerHeight : 1
    const dx = (e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX) * unit
    const dy = (e.shiftKey && !e.deltaX ? 0 : e.deltaY) * unit
    const target = scrollTarget(elementAt(e.clientX, e.clientY), dx, dy)
    if (!target) return
    e.preventDefault()
    e.stopPropagation()
    target.scrollBy({ left: dx, top: dy })
  }

  // ── keyboard (keys not handled here reach LiveFrame's forwarding to the board) ──
  const onKeyDown = (e: KeyboardEvent) => {
    if (isTextEditing() || insideEditing(e.target)) return
    const mod = e.metaKey || e.ctrlKey
    const cur = current()
    const t = editTarget(nodeId)
    const handled = () => {
      e.preventDefault()
      e.stopPropagation()
    }
    if (e.key === "Escape") {
      handled()
      store().enter(null)
      return
    }
    if (e.key === "Enter" && !mod) {
      handled()
      if (!cur) return
      if (e.shiftKey) {
        const p = cur.parentElement
        if (p && p.hasAttribute("data-loupe-id")) select(p)
      } else {
        let c = cur.firstElementChild
        while (c && !isContentEl(c)) c = c.nextElementSibling
        if (c) select(c)
      }
      return
    }
    if (e.key === "Tab" && !mod) {
      handled()
      if (!cur) return
      let n = e.shiftKey ? cur.previousElementSibling : cur.nextElementSibling
      while (n && !isContentEl(n)) n = e.shiftKey ? n.previousElementSibling : n.nextElementSibling
      if (n) select(n)
      return
    }
    if (t && mod && (e.key === "z" || e.key === "Z")) {
      handled()
      if (e.shiftKey) redo(t)
      else undo(t)
      return
    }
    if (t && mod && (e.key === "y" || e.key === "Y")) {
      handled()
      redo(t)
      return
    }
    if (t && mod && (e.key === "d" || e.key === "D") && cur) {
      handled()
      duplicateEl(t, cur)
      return
    }
    if (t && !mod && (e.key === "Delete" || e.key === "Backspace") && cur) {
      handled()
      deleteEl(t, cur)
      return
    }
    if (t && !mod && e.key === "F2" && cur && isTextEditable(cur)) {
      handled()
      startTextEdit(t, cur as HTMLElement)
    }
  }

  // ── re-measure on scroll / resize / DOM changes ──
  let mraf = 0
  const remeasure = () => {
    mraf = 0
    useInspectTick.setState((t) => ({ tick: t.tick + 1 }))
    const s = store()
    for (const [cur, setter] of [
      [s.hoverEl, s.setHoverEl],
      [s.selectedEl, s.setSelectedEl],
    ] as const) {
      if (!cur || cur.node !== nodeId) continue
      const el = byId(cur.el)
      if (!el) {
        setter(null)
        continue
      }
      setter({ ...cur, rect: frameRect(el) })
    }
  }
  const schedule = () => {
    if (!mraf) mraf = win.requestAnimationFrame(remeasure)
  }
  const mo = new MutationObserver((records) => {
    for (const r of records) {
      const t = r.target as Element
      if (t === shieldEl || t === style || (t.nodeType === 1 && t.hasAttribute?.("data-loupe-editor"))) continue
      bumpCssEpoch()
      schedule()
      return
    }
  })
  mo.observe(doc.documentElement, { subtree: true, childList: true, attributes: true, characterData: true })
  const unsubEdits = useEditStore.subscribe(schedule)

  const opts = { capture: true }
  doc.addEventListener("pointermove", onMove, opts)
  doc.addEventListener("mouseout", onLeave, opts)
  doc.addEventListener("click", onClick, opts)
  doc.addEventListener("dblclick", onDblClick, opts)
  doc.addEventListener("auxclick", block, opts)
  doc.addEventListener("contextmenu", block, opts)
  doc.addEventListener("submit", block, opts)
  doc.addEventListener("dragstart", block, opts)
  doc.addEventListener("pointerdown", onPointerDown, opts)
  doc.addEventListener("keydown", onKeyDown, opts)
  doc.addEventListener("scroll", schedule, opts)
  doc.addEventListener("wheel", onWheel, { capture: true, passive: false })
  win.addEventListener("resize", schedule)
  schedule()

  return () => {
    doc.removeEventListener("pointermove", onMove, opts)
    doc.removeEventListener("mouseout", onLeave, opts)
    doc.removeEventListener("click", onClick, opts)
    doc.removeEventListener("dblclick", onDblClick, opts)
    doc.removeEventListener("auxclick", block, opts)
    doc.removeEventListener("contextmenu", block, opts)
    doc.removeEventListener("submit", block, opts)
    doc.removeEventListener("dragstart", block, opts)
    doc.removeEventListener("pointerdown", onPointerDown, opts)
    doc.removeEventListener("keydown", onKeyDown, opts)
    doc.removeEventListener("scroll", schedule, opts)
    doc.removeEventListener("wheel", onWheel, { capture: true })
    win.removeEventListener("resize", schedule)
    mo.disconnect()
    unsubEdits()
    if (raf) win.cancelAnimationFrame(raf)
    if (mraf) win.cancelAnimationFrame(mraf)
    shieldEl.remove()
    style?.remove()
  }
}

/** Measure elements of a live frame node by data-loupe-id (null when the frame is not live). */
export function measureEls(nodeId: string, els: string[]): (ElementRef["rect"] | null)[] | null {
  const iframe = useStore.getState().liveFrames[nodeId]
  const doc = iframe?.contentDocument
  if (!doc?.documentElement?.hasAttribute("data-loupe-frame")) return null
  return els.map((id) => {
    const el = doc.querySelector(`[data-loupe-id="${CSS.escape(id)}"]`)
    return el ? frameRect(el) : null
  })
}

/** The element behind an ElementRef in its live frame. */
export function liveElement(ref: { node: string; el: string } | null | undefined): Element | null {
  if (!ref) return null
  const doc = useStore.getState().liveFrames[ref.node]?.contentDocument
  if (!doc?.documentElement?.hasAttribute("data-loupe-frame")) return null
  return doc.querySelector(`[data-loupe-id="${CSS.escape(ref.el)}"]`)
}
