/**
 * The collaboration session of this tab (docs/COLLAB.md §3–§5), started by <CollabRoot/> once the
 * board is loaded and the person has an identity, stopped when either goes away:
 *
 *  - the push channel (socket.ts) → the store's peers / selfId / connection, the cursor store, and
 *    the change events that make sync instant: `board` → syncNow (the conditional GET + three-way
 *    merge), `proposal` → proposalChanged, `data` → reloadData;
 *  - this tab's presence (page, camera, canvas size, filters, selection, entered frame, token set,
 *    compare panes, editing, following, presenting, idle), sent as patches of the fields that changed:
 *    camera / size at most 2×/s (10×/s while someone follows me or I present), the rest at once but
 *    never more than 10×/s;
 *  - this tab's cursor (sendCursor, called by the PresenceLayer): world px, at most 20×/s;
 *  - idle: no pointer / key input for 60 s, or the tab hidden.
 *
 * Board events are cheap to act on: an event for my own save (`by` = my connection id) or for the
 * revision I already have is ignored; anything else costs one conditional GET.
 */
import { proposalOf } from "../../shared/ids"
import { pickedNow } from "../designs/picked"
import { COLLAB_PROTOCOL, EMPTY_PRESENCE, type Camera, type ClientMsg, type EditingRef, type Peer, type PresenceState, type ServerMsg } from "../../shared/types"
import { setClientId } from "../lib/api"
import { useEditStore, hasPendingSave } from "../lib/dom-edit"
import { getCanvas } from "../canvas/controller"
import { useAnnoUi } from "../panels/comments/ui-state"
import { isTypingTarget } from "../shell/keyboard"
import { useStore } from "../store"
import type { Store } from "../store/contract"
import { boardRevision } from "../store/slices/data"
import { registerUnsavedCheck } from "../store/slices/proposals"
import { useCursors } from "./cursors"
import { startFollow, resumeFollow } from "./follow"
import { clientId } from "./identity"
import { openSocket, type CollabSocket } from "./socket"
import { liveCodeChanged } from "../live/store"


/** Random per page load (a duplicated tab gets its own; sessionStorage would copy it): lets the server
 *  hand this page its old connection id when it reconnects before the old socket was dropped. */
const PAGE_NONCE = Math.random().toString(36).slice(2) + Date.now().toString(36)

const CURSOR_MS = 50
const FAST_MS = 100
const SLOW_MS = 500
const IDLE_MS = 60_000
const MAX_SELECTION = 50

// ── module state (one session per tab) ─────────────────────────────────────────

let socket: CollabSocket | null = null
let lastSent: PresenceState | null = null
let lastSendAt = 0
let sendTimer: ReturnType<typeof setTimeout> | undefined
let sendDue = Infinity
let idle = false

// ── presence of this tab ───────────────────────────────────────────────────────

/** The note whose text field has focus (a typing target inside the note's React Flow node). The
 *  annotation layer's `editingNote` is only a one-shot "open in edit mode" signal (NoteNode clears it
 *  at once), so focus is the reliable "typing in a note" state. */
let focusedNote: string | null = null

function noteOf(el: Element | null): string | null {
  if (!el || typeof el.closest !== "function" || !isTypingTarget(el)) return null
  const id = el.closest('.react-flow__node[data-id^="note:"]')?.getAttribute("data-id")
  return id ? id.slice("note:".length) : null
}

/** What I am editing right now ("Alex is editing"), docs/COLLAB.md §4. Nothing while I follow
 *  someone (their proposal is entered for me, I am not editing it). */
export function deriveEditing(s: Store): EditingRef | null {
  if (s.following) return null
  const editing = proposalOf(s.entered)
  if (editing) return { kind: "proposal", id: editing }
  if (s.editingToken && s.activeSet) return { kind: "tokenSet", id: s.activeSet }
  const note = focusedNote ?? useAnnoUi.getState().editingNote
  if (note) return { kind: "note", id: note }
  return null
}

function roundCam(c: Camera): Camera {
  return { x: Math.round(c.x), y: Math.round(c.y), zoom: Math.round(c.zoom * 10000) / 10000 }
}

/** This tab's full presence state, read from the store. */
export function currentPresence(): PresenceState {
  const s = useStore.getState()
  const sz = getCanvas()?.size()
  return {
    page: s.page || null,
    view: s.compareView ? "compare" : "canvas",
    camera: roundCam(s.camera),
    size: sz ? { w: Math.round(sz.w), h: Math.round(sz.h) } : null,
    filters: { themes: [...s.filters.themes], viewports: [...s.filters.viewports], locale: s.filters.locale },
    selection: s.selection.slice(0, MAX_SELECTION),
    entered: s.entered,
    activeSet: s.activeSet,
    compare: s.compareView ? { panes: s.compareView.panes.map((p) => p.setId) } : null,
    editing: deriveEditing(s),
    following: s.following,
    presenting: s.presenting,
    idle,
    picked: pickedNow(s),
  }
}

function same(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false
  return JSON.stringify(a) === JSON.stringify(b)
}

function diffPresence(prev: PresenceState, next: PresenceState): Partial<PresenceState> {
  const out: Record<string, unknown> = {}
  for (const k of Object.keys(next) as (keyof PresenceState)[]) if (!same(prev[k], next[k])) out[k] = next[k]
  return out as Partial<PresenceState>
}

/** Camera and size go out slowly unless someone needs them live (they follow me, or I present). */
function cameraLive(): boolean {
  const s = useStore.getState()
  if (s.presenting) return true
  const me = s.selfId
  return !!me && Object.values(s.peers).some((p) => p.state.following === me)
}

function schedulePresence(): void {
  if (!socket?.isOpen() || !lastSent) return
  const patch = diffPresence(lastSent, currentPresence())
  const keys = Object.keys(patch)
  if (!keys.length) return
  const urgent = keys.some((k) => k !== "camera" && k !== "size")
  const interval = urgent || cameraLive() ? FAST_MS : SLOW_MS
  const now = performance.now()
  const due = Math.max(now, lastSendAt + interval)
  if (sendTimer !== undefined && sendDue <= due) return
  clearTimeout(sendTimer)
  sendDue = due
  sendTimer = setTimeout(flushPresence, due - now)
}

function flushPresence(): void {
  sendTimer = undefined
  sendDue = Infinity
  if (!socket?.isOpen() || !lastSent) return
  const next = currentPresence()
  const patch = diffPresence(lastSent, next)
  if (!Object.keys(patch).length) return
  if (socket.send({ t: "presence", state: patch })) {
    lastSent = next
    lastSendAt = performance.now()
  }
}

// ── cursor of this tab ─────────────────────────────────────────────────────────

let cursorTimer: ReturnType<typeof setTimeout> | undefined
let cursorPending: { page: string | null; x: number | null; y: number | null } | null = null
let cursorSent: { page: string | null; x: number | null; y: number | null } | null = null
let cursorAt = 0

function flushCursor(): void {
  clearTimeout(cursorTimer)
  cursorTimer = undefined
  const c = cursorPending
  cursorPending = null
  if (!c || !socket?.isOpen()) return
  if (cursorSent && cursorSent.page === c.page && cursorSent.x === c.x && cursorSent.y === c.y) return
  if (socket.send({ t: "cursor", page: c.page, x: c.x, y: c.y })) {
    cursorSent = c
    cursorAt = performance.now()
  }
}

/** My pointer in world px on `page` (null = it left the canvas). Throttled to 20×/s, last position wins. */
export function sendCursor(page: string | null, x: number | null, y: number | null): void {
  if (!socket?.isOpen()) return
  const r = (v: number | null) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 10) / 10)
  cursorPending = { page, x: r(x), y: r(y) }
  if (cursorPending.x == null || cursorPending.y == null) {
    // leaving goes out at once (no trailing position after it)
    cursorPending = { page, x: null, y: null }
    if (!cursorSent || cursorSent.x != null) flushCursor()
    else {
      clearTimeout(cursorTimer)
      cursorTimer = undefined
      cursorPending = null
    }
    return
  }
  const wait = cursorAt + CURSOR_MS - performance.now()
  if (wait <= 0) flushCursor()
  else if (cursorTimer === undefined) cursorTimer = setTimeout(flushCursor, wait)
}

// ── server messages → store ────────────────────────────────────────────────────

function withState(p: Peer): Peer {
  return { ...p, state: { ...EMPTY_PRESENCE, ...(p.state ?? {}) } }
}

function onMessage(msg: ServerMsg): void {
  const st = useStore.getState()
  switch (msg.t) {
    case "welcome": {
      const peers: Record<string, Peer> = {}
      for (const p of msg.peers ?? []) if (p && p.id !== msg.you) peers[p.id] = withState(p)
      setClientId(msg.you)
      const restarted = !!st.collabServer?.instance && !!msg.instance && st.collabServer.instance !== msg.instance
      useStore.setState({
        selfId: msg.you,
        peers,
        connection: "open",
        collabServer: st.collabServer ? { ...st.collabServer, agent: msg.agent ?? st.collabServer.agent, instance: msg.instance ?? st.collabServer.instance } : st.collabServer,
      })
      useCursors.getState().clear()
      // whatever changed while this tab was not connected
      if (!msg.rev || msg.rev !== boardRevision()) st.syncNow()
      if (restarted) void st.reloadData()
      void st.syncProposalEtags()
      resumeFollow()
      break
    }
    case "join": {
      const p = msg.peer
      if (!p || p.id === st.selfId) break
      useStore.setState((s) => ({ peers: { ...s.peers, [p.id]: withState(p) } }))
      break
    }
    case "leave": {
      if (!st.peers[msg.id]) break
      useStore.setState((s) => {
        const peers = { ...s.peers }
        delete peers[msg.id]
        return { peers }
      })
      useCursors.getState().drop(msg.id)
      break
    }
    case "presence": {
      const cur = st.peers[msg.id]
      if (!cur || !msg.state) break
      const state = { ...cur.state, ...msg.state }
      if (Array.isArray(state.selection) && state.selection.length > MAX_SELECTION) state.selection = state.selection.slice(0, MAX_SELECTION)
      useStore.setState((s) => (s.peers[msg.id] ? { peers: { ...s.peers, [msg.id]: { ...s.peers[msg.id], state, active: new Date().toISOString() } } } : {}))
      if (state.idle || (msg.state.page !== undefined && msg.state.page !== cur.state.page)) useCursors.getState().drop(msg.id)
      break
    }
    case "identity": {
      const cur = st.peers[msg.id]
      if (!cur) break
      useStore.setState((s) => (s.peers[msg.id] ? { peers: { ...s.peers, [msg.id]: { ...s.peers[msg.id], name: msg.name, color: msg.color } } } : {}))
      break
    }
    case "cursor": {
      if (msg.id === st.selfId) break
      useCursors.getState().move(msg.id, msg.page, msg.x, msg.y)
      break
    }
    case "board": {
      // my own PUT: its response already moved my revision. A server-side mutation I caused (creating or
      // saving a proposal) did not: fetch it now, before my debounced save goes out with an old If-Match
      if (msg.by && msg.by === st.selfId && msg.src !== "mutation") break
      if (msg.rev && msg.rev === boardRevision()) break
      st.syncNow()
      break
    }
    case "proposal": {
      st.proposalChanged(msg.id, msg.etag, msg.by)
      break
    }
    case "data": {
      void st.reloadData(Array.isArray(msg.what) && msg.what.length ? msg.what : undefined)
      break
    }
    case "live": {
      // the workbench's code changed: live thumbnails are stale (live frames hot-reload by themselves)
      liveCodeChanged(msg.version)
      break
    }
    case "pong":
      break
    case "error":
      console.warn(`[design-board] collab server: ${msg.code} — ${msg.message}`)
      break
  }
}

// ── lifecycle ──────────────────────────────────────────────────────────────────

/** Unsaved edits of a proposal in the editor (pending autosave or a save on the wire). */
function proposalUnsaved(id: string): boolean {
  return hasPendingSave(id) || !!useEditStore.getState().byProposal[id]?.dirty
}

/**
 * Start the session on the push channel at `path`. Returns the stop function. Without a channel
 * (old server: `collab.ws` null) nothing starts and the board keeps polling every 3 s.
 */
export function startSession(path: string): () => void {
  if (socket) stopSessionNow()
  const cleanups: Array<() => void> = []
  registerUnsavedCheck(proposalUnsaved)

  socket = openSocket(path, {
    hello: () => {
      const me = useStore.getState().me
      const state = currentPresence()
      lastSent = state
      lastSendAt = performance.now()
      cursorSent = null
      return {
        t: "hello",
        v: COLLAB_PROTOCOL,
        clientId: clientId(),
        personId: me?.personId ?? "",
        name: me?.name ?? useStore.getState().author,
        color: me?.color ?? "#0d99ff",
        kind: "board",
        rev: boardRevision(),
        nonce: PAGE_NONCE,
        state,
      } satisfies ClientMsg
    },
    message: onMessage,
    status: (status) => {
      if (status === "open") return // set with the welcome (selfId + peers in one update)
      const s = useStore.getState()
      if (status === "closed") {
        // peers stay (shown dimmed) until the welcome of the next connection replaces them: a server
        // restart or a network blip must not end a follow; cursors are stale at once
        if (s.connection !== "closed") useStore.setState({ connection: "closed" })
        useCursors.getState().clear()
        lastSent = null
      } else if (s.connection !== "closed") useStore.setState({ connection: "connecting" })
    },
  })

  // presence: any change of a field I share
  cleanups.push(
    useStore.subscribe((s, p) => {
      if (
        s.page !== p.page ||
        s.camera !== p.camera ||
        s.filters !== p.filters ||
        s.selection !== p.selection ||
        s.selectedEl !== p.selectedEl ||
        s.entered !== p.entered ||
        s.activeSet !== p.activeSet ||
        s.compareView !== p.compareView ||
        s.editingToken !== p.editingToken ||
        s.following !== p.following ||
        s.presenting !== p.presenting ||
        s.leftCollapsed !== p.leftCollapsed ||
        s.rightCollapsed !== p.rightCollapsed
      )
        schedulePresence()
      if (s.me !== p.me && s.me && socket?.isOpen() && (s.me.name !== p.me?.name || s.me.color !== p.me?.color)) socket.send({ t: "identity", name: s.me.name, color: s.me.color })
      // someone started following me: the camera goes out live from now on
      if (s.peers !== p.peers && s.selfId && cameraLive()) schedulePresence()
    }),
  )
  cleanups.push(
    useAnnoUi.subscribe((s, p) => {
      if (s.editingNote !== p.editingNote) schedulePresence()
    }),
  )
  // typing in a note: focus in / out of a text field inside a note node
  const onFocusIn = (e: FocusEvent) => {
    const id = noteOf(e.target as Element | null)
    if (id === focusedNote) return
    focusedNote = id
    schedulePresence()
  }
  const onFocusOut = (e: FocusEvent) => {
    if (!focusedNote || noteOf(e.relatedTarget as Element | null)) return
    focusedNote = null
    schedulePresence()
  }
  document.addEventListener("focusin", onFocusIn)
  document.addEventListener("focusout", onFocusOut)
  cleanups.push(() => {
    document.removeEventListener("focusin", onFocusIn)
    document.removeEventListener("focusout", onFocusOut)
    focusedNote = null
  })
  // my canvas size (followers fit my visible world rect): the window, a panel collapsing or being
  // dragged wider all resize the canvas host, so watch the host itself
  let resizeTimer: ReturnType<typeof setTimeout> | undefined
  const onResize = () => {
    clearTimeout(resizeTimer)
    resizeTimer = setTimeout(schedulePresence, 150)
  }
  window.addEventListener("resize", onResize)
  const host = document.querySelector('main[aria-label="Canvas"]')
  const ro = host && typeof ResizeObserver !== "undefined" ? new ResizeObserver(onResize) : null
  if (host && ro) ro.observe(host)
  cleanups.push(() => {
    clearTimeout(resizeTimer)
    ro?.disconnect()
    window.removeEventListener("resize", onResize)
  })

  // idle: 60 s without input, or the tab hidden
  let idleTimer: ReturnType<typeof setTimeout> | undefined
  let lastActivity = 0
  const goIdle = () => {
    if (idle) return
    idle = true
    schedulePresence()
  }
  const activity = () => {
    const now = performance.now()
    if (idle) {
      idle = false
      schedulePresence()
    } else if (now - lastActivity < 1000) return
    lastActivity = now
    clearTimeout(idleTimer)
    idleTimer = setTimeout(goIdle, IDLE_MS)
  }
  const onVisibility = () => {
    if (document.visibilityState === "hidden") goIdle()
    else activity()
  }
  const opts = { capture: true, passive: true } as const
  for (const ev of ["pointermove", "pointerdown", "keydown", "wheel"] as const) window.addEventListener(ev, activity, opts)
  document.addEventListener("visibilitychange", onVisibility)
  idle = document.visibilityState === "hidden"
  if (!idle) idleTimer = setTimeout(goIdle, IDLE_MS)
  cleanups.push(() => {
    clearTimeout(idleTimer)
    for (const ev of ["pointermove", "pointerdown", "keydown", "wheel"] as const) window.removeEventListener(ev, activity, opts)
    document.removeEventListener("visibilitychange", onVisibility)
  })

  cleanups.push(startFollow())

  const mine = socket
  return () => {
    for (const fn of cleanups.reverse()) fn()
    if (socket === mine) stopSessionNow()
  }
}

function stopSessionNow(): void {
  socket?.close()
  socket = null
  clearTimeout(sendTimer)
  sendTimer = undefined
  sendDue = Infinity
  clearTimeout(cursorTimer)
  cursorTimer = undefined
  lastSent = null
  cursorPending = null
  cursorSent = null
  setClientId(null)
  useCursors.getState().clear()
  useStore.setState({ connection: "off", selfId: null, peers: {}, following: null, presentPrompt: null })
}
