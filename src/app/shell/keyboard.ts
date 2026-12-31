/**
 * Board keyboard shortcuts. One handler for the window and for every live frame document (the live
 * frame forwards its keydown events here, so Esc works while the pointer is inside an entered frame).
 *
 *   V H C N        tools                 Shift+1 / Shift+2 / Shift+0   fit all / fit selection / 100 %
 *   ⌘/Ctrl + / −   zoom in / out (+/− alone too)                       ⌘/Ctrl \   toggle panels
 *   ⌥⌘[ / ⌥⌘]      toggle the left / right panel (Ctrl+Alt+[ / ] elsewhere)
 *   Esc            leave the entered frame, then clear the selection
 *   Arrows         nudge selected draggable nodes (Shift = 10 px)      Delete     delete selected notes
 *   ?              shortcuts sheet
 * Collaboration features add their own keys through registerKeyHandler (presence: Esc stops following;
 * compare: Shift+C) — they run before the built-in ones.
 */
import type { CanvasNode, NoteNodeData } from "../store/contract"
import { useStore } from "../store"
import { fitAll, fitSelection } from "../store/slices/view"
import { getCanvas, zoomAroundCenter } from "../canvas/controller"
import { useShell } from "./state"
import { panelShortcut, toggleBothPanels } from "./panels"

const NON_TEXT_INPUTS = new Set(["checkbox", "radio", "button", "submit", "reset", "range", "color", "file", "image"])

/** Typing in a field (also inside a live frame document — no instanceof across realms). */
export function isTypingTarget(t: EventTarget | null): boolean {
  const el = t as (Element & { isContentEditable?: boolean; type?: string }) | null
  if (!el || typeof el !== "object" || typeof el.tagName !== "string") return false
  const tag = el.tagName.toUpperCase()
  if (tag === "INPUT") return !NON_TEXT_INPUTS.has(String(el.type ?? "text").toLowerCase())
  return tag === "TEXTAREA" || tag === "SELECT" || !!el.isContentEditable
}

export function zoomBy(factor: number, duration = 180): void {
  const ctl = getCanvas()
  if (!ctl) return
  const cam = ctl.getViewport()
  void ctl.setViewport(zoomAroundCenter(cam, ctl.size(), cam.zoom * factor), { duration })
}

export function zoomTo(zoom: number, duration = 220): void {
  const ctl = getCanvas()
  if (!ctl) return
  void ctl.setViewport(zoomAroundCenter(ctl.getViewport(), ctl.size(), zoom), { duration })
}

/** ⌘\: hide both panels, or show both when both are hidden. */
export function togglePanels(): void {
  toggleBothPanels()
}

/** Esc: leave the entered frame → drop the tool → clear the selection. Returns true when it did something. */
export function escape(): boolean {
  const s = useStore.getState()
  if (useShell.getState().shortcutsOpen) {
    useShell.getState().setShortcutsOpen(false)
    return true
  }
  if (s.entered) {
    s.enter(null)
    s.setSelectedEl(null)
    s.setHoverEl(null)
    return true
  }
  if (s.tool !== "move") {
    s.setTool("move")
    return true
  }
  if (s.selection.length) {
    s.select([])
    return true
  }
  return false
}

function selectedNodes(): CanvasNode[] {
  const s = useStore.getState()
  const ids = new Set(s.selection)
  return s.nodes.filter((n) => ids.has(n.id))
}

function nudge(dx: number, dy: number): boolean {
  const s = useStore.getState()
  const movable = selectedNodes().filter((n) => n.draggable)
  if (!movable.length) return false
  const notes = movable.filter((n): n is NoteNodeData => n.kind === "note")
  const others = movable.filter((n) => n.kind !== "note")
  for (const n of notes) s.updateNote(n.note, { x: n.x + dx, y: n.y + dy })
  if (others.length) {
    s.updateBoard(
      (d) => {
        for (const n of others) d.positions[n.id] = { x: Math.round(n.x + dx), y: Math.round(n.y + dy) }
      },
      { label: "Nudge", coalesce: `nudge:${others.map((n) => n.id).join(",")}` },
    )
  }
  return true
}

function deleteSelectedNotes(): boolean {
  const s = useStore.getState()
  const notes = selectedNodes().filter((n): n is NoteNodeData => n.kind === "note")
  if (!notes.length) return false
  for (const n of notes) s.deleteNote(n.note)
  s.select(s.selection.filter((id) => !notes.some((n) => n.id === id)))
  return true
}

/** ⌘Z / ⇧⌘Z (Ctrl+Y): board undo/redo — notes, comments, positions, token sets. */
function boardHistory(redo: boolean): void {
  const s = useStore.getState()
  const label = redo ? s.redoBoard() : s.undoBoard()
  useShell.getState().toast(label ? `${redo ? "Redo" : "Undo"}: ${label}` : redo ? "Nothing to redo" : "Nothing to undo")
}

/** An extra shortcut handler: return true when it handled the key (the default is then prevented and
 *  the built-in shortcuts are skipped). Runs once the board is ready, never while typing in a field. */
export type KeyHandler = (e: KeyboardEvent, opts: KeyOptions) => boolean

const keyHandlers: KeyHandler[] = []

/** Adds a shortcut handler (collab features own their keys without editing this file); returns the remover. */
export function registerKeyHandler(fn: KeyHandler): () => void {
  keyHandlers.push(fn)
  return () => {
    const i = keyHandlers.indexOf(fn)
    if (i >= 0) keyHandlers.splice(i, 1)
  }
}

export interface KeyOptions {
  /** the event comes from an entered live frame: single-letter tools and node shortcuts stay with the
   *  frame (typing "n" in a proposal must not switch to the note tool and silently leave inspect mode) */
  fromFrame?: boolean
}

export function handleKeyDown(e: KeyboardEvent, opts: KeyOptions = {}): void {
  if (e.defaultPrevented || e.isComposing) return
  const s = useStore.getState()
  const mod = e.metaKey || e.ctrlKey

  // zoom + panels: also while typing (the browser would zoom the whole board otherwise)
  if (mod && !e.altKey && (e.key === "=" || e.key === "+")) {
    e.preventDefault()
    zoomBy(2)
    return
  }
  if (mod && !e.altKey && (e.key === "-" || e.key === "_")) {
    e.preventDefault()
    zoomBy(0.5)
    return
  }
  // ⌘\ both panels, ⌥⌘[ / ⌥⌘] one side (shell/panels.tsx)
  if (mod && panelShortcut(e)) {
    e.preventDefault()
    return
  }

  if (isTypingTarget(e.target)) {
    if (e.key === "Escape") (e.target as HTMLElement).blur?.()
    return
  }
  if (s.status !== "ready") return

  for (const handler of [...keyHandlers]) {
    try {
      if (handler(e, opts)) {
        e.preventDefault()
        return
      }
    } catch (err) {
      console.error("[design-board] shortcut handler failed", err)
    }
  }

  if (e.key === "Escape") {
    if (escape()) e.preventDefault()
    return
  }
  if (mod && !e.altKey && (e.key === "z" || e.key === "Z")) {
    e.preventDefault()
    boardHistory(e.shiftKey)
    return
  }
  if (mod && !e.altKey && !e.shiftKey && (e.key === "y" || e.key === "Y")) {
    e.preventDefault()
    boardHistory(true)
    return
  }
  if (mod || e.altKey) return
  if (opts.fromFrame) {
    // inside an entered frame only the view shortcuts pass (zoom / fit / shortcuts sheet); tools,
    // nudges and Delete wait until the frame is left with Esc
    if (!(e.shiftKey && /^Digit[012]$/.test(e.code)) && e.key !== "?" && e.key !== "+" && e.key !== "=" && e.key !== "-") return
  }

  if (e.shiftKey && e.code === "Digit1") {
    e.preventDefault()
    fitAll(s.nodes)
    return
  }
  if (e.shiftKey && e.code === "Digit2") {
    e.preventDefault()
    fitSelection(s.nodes, s.selection)
    return
  }
  if (e.shiftKey && e.code === "Digit0") {
    e.preventDefault()
    zoomTo(1)
    return
  }
  if (e.key === "?") {
    e.preventDefault()
    useShell.getState().setShortcutsOpen(!useShell.getState().shortcutsOpen)
    return
  }
  if (e.key === "+" || e.key === "=") {
    e.preventDefault()
    zoomBy(2)
    return
  }
  if (e.key === "-") {
    e.preventDefault()
    zoomBy(0.5)
    return
  }

  if (e.key.startsWith("Arrow")) {
    const step = e.shiftKey ? 10 : 1
    const dx = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0
    const dy = e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0
    if ((dx || dy) && nudge(dx, dy)) e.preventDefault()
    return
  }
  if (e.key === "Delete" || e.key === "Backspace") {
    if (deleteSelectedNotes()) e.preventDefault()
    return
  }
  if (e.shiftKey) return
  switch (e.key.toLowerCase()) {
    case "v":
      s.setTool("move")
      break
    case "h":
      s.setTool("hand")
      break
    case "c":
      s.setTool("comment")
      break
    case "n":
      s.setTool("note")
      break
    default:
      return
  }
  e.preventDefault()
}
