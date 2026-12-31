/**
 * Follow and present (docs/COLLAB.md §5): the controller behind CollabSlice.follow / setPresenting,
 * started with the session.
 *
 * Following a peer applies their state as it arrives: Compare panes, page, filters, token set, entered
 * frame, and their camera — the world rect they see, fitted into my canvas (120 ms glide). It ends:
 *  - explicitly (their avatar again, Esc, the pill's ×) → my page, filters, token set, Compare panes
 *    and camera from before the follow come back;
 *  - when the leader leaves (6 s grace: a reload or a server restart is not a leave), or stops
 *    presenting when I followed from the "is presenting" prompt → the same restore;
 *  - when I move the camera myself (wheel, pinch, drag, zoom keys, a click that focuses something) →
 *    I stay where I am: I wanted to look closer. "Myself" = a camera change within 700 ms of my own
 *    input (pointer, wheel, key — outside the presence UI) that this controller did not apply; while I
 *    give input the leader's camera waits instead of fighting me;
 *  - when the leader starts following me (no loops) or I start presenting → I stay where I am.
 *
 * Present: `presenting` goes out with my presence; every other board shows a prompt (CollabRoot), whose
 * Follow is followFromPrompt(). A peer already presenting when I join prompts too.
 * A follow survives a reload of the tab (sessionStorage "loupe:following").
 */
import type { Camera, Peer } from "../../shared/types"
import { fitCamera, getCanvas, onCanvasReady } from "../canvas/controller"
import { isTypingTarget, registerKeyHandler } from "../shell/keyboard"
import { useStore } from "../store"
import type { Store, ViewFilters } from "../store/contract"

const FOLLOW_KEY = "loupe:following"
const GLIDE_MS = 120
const INTENT_MS = 700
const LEADER_GRACE_MS = 6000

type Via = "avatar" | "prompt"
type StopReason = "explicit" | "moved" | "left" | "presenter"

interface Snapshot {
  page: string
  filters: ViewFilters
  activeSet: string | null
  compare: (string | null)[] | null
  camera: Camera
}

interface Persisted {
  id: string
  via: Via
  snapshot: Snapshot | null
}

let via: Via = "avatar"
let nextVia: Via | null = null
/** resumeFollow() is re-following after a reload: keep the stored `via` and snapshot */
let resuming = false
let stopReason: StopReason | null = null
let snapshot: Snapshot | null = null
let intentUntil = 0
let glideUntil = 0
let lastApplied: Camera | null = null
let missingTimer: ReturnType<typeof setTimeout> | undefined
let catchUpTimer: ReturnType<typeof setTimeout> | undefined

// ── small helpers ──────────────────────────────────────────────────────────────

function sameList(a: readonly unknown[] | undefined, b: readonly unknown[] | undefined): boolean {
  if (!a || !b || a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

function sameFilters(a: ViewFilters, b: { themes: string[]; viewports: string[]; locale: string }): boolean {
  return sameList(a.themes, b.themes) && sameList(a.viewports, b.viewports) && a.locale === b.locale
}

function sameCompare(cv: Store["compareView"], panes: readonly (string | null)[]): boolean {
  return !!cv && sameList(cv.panes.map((p) => p.setId), panes)
}

function sameJson(a: unknown, b: unknown): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b)
}

function nearCamera(a: Camera, b: Camera): boolean {
  return Math.abs(a.x - b.x) <= 2 && Math.abs(a.y - b.y) <= 2 && Math.abs(a.zoom - b.zoom) <= Math.max(0.0005, b.zoom * 0.002)
}

function guard(ms: number): void {
  glideUntil = Math.max(glideUntil, performance.now() + ms)
}

function knownSet(s: Store, id: string | null | undefined): string | null {
  return id && s.board.tokenSets.some((t) => t.id === id) ? id : null
}

// ── persistence (a reload keeps the follow) ────────────────────────────────────

function persist(id: string): void {
  try {
    sessionStorage.setItem(FOLLOW_KEY, JSON.stringify({ id, via, snapshot } satisfies Persisted))
  } catch {
    // no sessionStorage: the follow ends with the tab
  }
}

function forget(): void {
  try {
    sessionStorage.removeItem(FOLLOW_KEY)
  } catch {
    // ignore
  }
}

function readPersisted(): Persisted | null {
  try {
    const raw = sessionStorage.getItem(FOLLOW_KEY)
    const v = raw ? (JSON.parse(raw) as Persisted) : null
    return v && typeof v.id === "string" ? v : null
  } catch {
    return null
  }
}

// ── applying the leader ────────────────────────────────────────────────────────

function takeSnapshot(s: Store): Snapshot {
  return {
    page: s.page,
    filters: { themes: [...s.filters.themes], viewports: [...s.filters.viewports], locale: s.filters.locale },
    activeSet: s.activeSet,
    compare: s.compareView ? s.compareView.panes.map((p) => p.setId) : null,
    camera: { ...s.camera },
  }
}

function applyCamera(cam: Camera, size: { w: number; h: number }, duration: number): void {
  if (performance.now() < intentUntil) return // the person is acting: catch up when they stop
  if (!(cam.zoom > 0) || !(size.w > 0) || !(size.h > 0)) return
  onCanvasReady(() => {
    const ctl = getCanvas()
    if (!ctl || !useStore.getState().following) return
    const rect = { x: -cam.x / cam.zoom, y: -cam.y / cam.zoom, w: size.w / cam.zoom, h: size.h / cam.zoom }
    const target = fitCamera(rect, ctl.size(), { padding: 0 })
    lastApplied = target
    guard(duration + 250)
    void ctl.setViewport(target, { duration })
  })
}

function applyLeader(leader: Peer, before: Peer | null): void {
  const st = leader.state
  const m = useStore.getState().manifest
  if (!m) return
  let jumped = false
  // page / panes / filter switches move the camera on their own (restore, fit): not the person
  guard(300)

  // 1. Compare view or canvas (switching remounts the canvas: first)
  const s0 = useStore.getState()
  if (st.view === "compare" && st.compare?.panes?.length) {
    if (!sameCompare(s0.compareView, st.compare.panes)) {
      s0.openCompare(st.compare.panes)
      jumped = true
    }
  } else if (s0.compareView) {
    s0.closeCompare()
    jumped = true
  }
  // 2. page
  if (st.page && st.page !== useStore.getState().page && m.pages.some((p) => p.id === st.page)) {
    useStore.getState().setPage(st.page)
    jumped = true
  }
  // 3. filters (same filters = same layout = same world coordinates)
  if (st.filters && !sameFilters(useStore.getState().filters, st.filters)) {
    useStore.getState().setFilters(st.filters)
    jumped = true
  }
  // 4. token set
  const set = knownSet(useStore.getState(), st.activeSet)
  if (set !== useStore.getState().activeSet) useStore.getState().activateTokenSet(set)
  // 5. entered frame (frames are not entered in the Compare view)
  const s1 = useStore.getState()
  if (!s1.compareView) {
    if (st.entered && st.entered !== s1.entered && s1.nodes.some((n) => n.id === st.entered)) s1.enter(st.entered)
    else if (!st.entered && s1.entered) s1.enter(null)
  }
  // 6. camera
  const moved = !before || !sameJson(before.state.camera, st.camera) || !sameJson(before.state.size, st.size)
  if (st.camera && st.size && (moved || jumped)) applyCamera(st.camera, st.size, jumped || !before ? 0 : GLIDE_MS)
}

/** The parts of the leader's state that depend on board content I may only now have synced. */
function reconcileLate(leader: Peer): void {
  const st = leader.state
  const s = useStore.getState()
  const set = knownSet(s, st.activeSet)
  if (set && set !== s.activeSet) s.activateTokenSet(set)
  if (!s.compareView && st.entered && st.entered !== s.entered && st.page === s.page && s.nodes.some((n) => n.id === st.entered)) s.enter(st.entered)
}

function restore(snap: Snapshot): void {
  guard(400)
  const s = useStore.getState()
  if (snap.compare && snap.compare.length >= 2) {
    if (!sameCompare(s.compareView, snap.compare)) s.openCompare(snap.compare)
  } else if (s.compareView) s.closeCompare()
  if (useStore.getState().entered) useStore.getState().enter(null)
  const pageOk = !!s.manifest?.pages.some((p) => p.id === snap.page)
  const samePage = snap.page === useStore.getState().page
  if (pageOk && !samePage) useStore.getState().setPage(snap.page)
  useStore.getState().setFilters(snap.filters)
  const set = knownSet(useStore.getState(), snap.activeSet)
  if (set !== useStore.getState().activeSet) useStore.getState().activateTokenSet(set)
  if (!pageOk) return
  onCanvasReady(() => {
    const ctl = getCanvas()
    const now = useStore.getState()
    if (!ctl || now.following || now.page !== snap.page) return
    void ctl.setViewport(snap.camera, { duration: samePage ? 220 : 0 })
  })
}

// ── reacting to the store ──────────────────────────────────────────────────────

function stop(reason: StopReason): void {
  stopReason = reason
  try {
    useStore.getState().follow(null)
  } finally {
    stopReason = null
  }
}

function onFollowingChanged(prev: string | null, next: string | null): void {
  clearTimeout(missingTimer)
  missingTimer = undefined
  if (next) {
    const s = useStore.getState()
    if (!prev) snapshot ??= takeSnapshot(s)
    if (nextVia) via = nextVia
    else if (!prev && !resuming) via = "avatar"
    persist(next)
    lastApplied = null
    intentUntil = 0
    const leader = s.peers[next]
    if (leader) applyLeader(leader, null)
    return
  }
  const reason = stopReason ?? "explicit"
  const snap = snapshot
  snapshot = null
  forget()
  if (snap && reason !== "moved") restore(snap)
}

function onLeaderUpdate(s: Store, p: Store): void {
  const id = s.following
  if (!id) return
  const leader = s.peers[id]
  if (!leader) {
    if (missingTimer === undefined && s.connection === "open") {
      missingTimer = setTimeout(() => {
        missingTimer = undefined
        const now = useStore.getState()
        if (now.following === id && !now.peers[id]) stop("left")
      }, LEADER_GRACE_MS)
    }
    return
  }
  if (missingTimer !== undefined) {
    clearTimeout(missingTimer)
    missingTimer = undefined
  }
  const before = p.peers[id] ?? null
  if (leader === before) return
  // they started following me: two people following each other would chase each other's camera
  if (s.selfId && leader.state.following === s.selfId) {
    stop("moved")
    return
  }
  applyLeader(leader, before)
}

function updatePrompt(s: Store, p: Store): void {
  const mine = s.me?.personId
  let prompt = s.presentPrompt
  let end: StopReason | null = null
  for (const peer of Object.values(s.peers)) {
    if (peer.id === s.selfId || (mine && peer.personId === mine) || peer.kind !== "board") continue
    const was = !!p.peers[peer.id]?.state.presenting
    const now = !!peer.state.presenting
    if (now && !was) {
      if (s.following !== peer.id) prompt = peer.id
    } else if (!now && was) {
      if (prompt === peer.id) prompt = null
      if (s.following === peer.id && via === "prompt") end = "presenter"
    }
  }
  if (prompt && (!s.peers[prompt] || !s.peers[prompt].state.presenting)) prompt = null
  if (prompt !== s.presentPrompt) useStore.setState({ presentPrompt: prompt })
  if (end) stop(end)
}

function checkUserMove(cam: Camera): void {
  const now = performance.now()
  if (now >= intentUntil || now < glideUntil) return
  if (lastApplied && nearCamera(cam, lastApplied)) return
  stop("moved")
}

let refitTimer: ReturnType<typeof setTimeout> | undefined

/** My canvas was resized while following: once it settled, fit the leader's view again. */
function refitSoon(): void {
  if (!useStore.getState().following) return
  clearTimeout(refitTimer)
  refitTimer = setTimeout(() => {
    const s = useStore.getState()
    const leader = s.following ? s.peers[s.following] : undefined
    if (leader?.state.camera && leader.state.size) applyCamera(leader.state.camera, leader.state.size, 0)
  }, 120)
}

/** The panel layout fields of the ui slice (widths are read loosely: older slices have none). */
function panelsChanged(s: Store, p: Store): boolean {
  if (s.leftCollapsed !== p.leftCollapsed || s.rightCollapsed !== p.rightCollapsed) return true
  const a = s as unknown as Record<string, unknown>
  const b = p as unknown as Record<string, unknown>
  return a.leftWidth !== b.leftWidth || a.rightWidth !== b.rightWidth
}

/** My canvas is being resized while following: hold off the "you moved, follow ends" check while the
 *  board compensates, then fit the leader's view into the new size. */
function canvasResized(): void {
  if (!useStore.getState().following) return
  guard(400)
  refitSoon()
}

/** After the person's input settles without moving the camera: catch up with the leader. */
function scheduleCatchUp(): void {
  clearTimeout(catchUpTimer)
  catchUpTimer = setTimeout(() => {
    const s = useStore.getState()
    const leader = s.following ? s.peers[s.following] : undefined
    if (leader?.state.camera && leader.state.size) applyCamera(leader.state.camera, leader.state.size, GLIDE_MS)
  }, INTENT_MS + 30)
}

const MODIFIER_KEYS = new Set(["Shift", "Meta", "Control", "Alt", "CapsLock", "Tab", "Escape"])

function markIntent(e: Event): void {
  if (!useStore.getState().following) return
  const t = e.target as Element | null
  if (t && typeof t.closest === "function" && t.closest("[data-collab-ui]")) return
  if (e.type === "keydown") {
    const k = e as KeyboardEvent
    if (MODIFIER_KEYS.has(k.key) || isTypingTarget(k.target)) return
  }
  if (e.type === "pointermove" && !(e as PointerEvent).buttons) return
  intentUntil = performance.now() + INTENT_MS
  scheduleCatchUp()
}

// ── public ─────────────────────────────────────────────────────────────────────

/** Follow a presenter from the "is presenting" prompt: the follow ends when they stop presenting. */
export function followFromPrompt(id: string): void {
  nextVia = "prompt"
  try {
    useStore.getState().follow(id)
  } finally {
    nextVia = null
  }
  if (useStore.getState().following === id && useStore.getState().presentPrompt === id) useStore.getState().dismissPresentPrompt()
}

/** After a (re)connect: continue the follow this tab had before a reload, if the leader is still here. */
export function resumeFollow(): void {
  const s = useStore.getState()
  if (s.following) return
  const saved = readPersisted()
  if (!saved) return
  if (!s.peers[saved.id]) {
    forget()
    return
  }
  snapshot = saved.snapshot
  via = saved.via
  resuming = true
  try {
    s.follow(saved.id)
  } finally {
    resuming = false
  }
  if (useStore.getState().following !== saved.id) {
    snapshot = null
    forget()
  }
}

/** Start the controller (one per session). Returns the stop function. */
export function startFollow(): () => void {
  const unsub = useStore.subscribe((s, p) => {
    if (s.following !== p.following) onFollowingChanged(p.following, s.following)
    else if (s.following && s.peers !== p.peers) onLeaderUpdate(s, p)
    else if (s.following && (s.board.tokenSets !== p.board.tokenSets || s.nodes !== p.nodes)) {
      // their token set / entered proposal may reach my board after their presence did (sync lag)
      const leader = s.peers[s.following]
      if (leader) reconcileLate(leader)
    }
    if (s.peers !== p.peers) updatePrompt(s, p)
    if (s.camera !== p.camera && s.following) checkUserMove(s.camera)
    if (s.presenting && !p.presenting && s.following) stop("moved")
    // my canvas changes size (a panel collapses or is dragged wider): the camera moves that follow
    // (the board keeps its view steady) are not the person panning, and their view is fit again
    if (s.following && panelsChanged(s, p)) canvasResized()
  })
  window.addEventListener("resize", canvasResized)
  const host = document.querySelector('main[aria-label="Canvas"]')
  const ro = host && typeof ResizeObserver !== "undefined" ? new ResizeObserver(canvasResized) : null
  if (host && ro) ro.observe(host)
  const passive = { capture: true, passive: true } as const
  window.addEventListener("pointerdown", markIntent, true)
  window.addEventListener("pointermove", markIntent, passive)
  window.addEventListener("wheel", markIntent, passive)
  window.addEventListener("keydown", markIntent, true)
  document.addEventListener("gesturestart", markIntent, true)
  const unkey = registerKeyHandler((e) => {
    if (e.key !== "Escape" || !useStore.getState().following) return false
    useStore.getState().follow(null)
    return true
  })
  return () => {
    unsub()
    unkey()
    window.removeEventListener("resize", canvasResized)
    ro?.disconnect()
    clearTimeout(refitTimer)
    window.removeEventListener("pointerdown", markIntent, true)
    window.removeEventListener("pointermove", markIntent, passive)
    window.removeEventListener("wheel", markIntent, passive)
    window.removeEventListener("keydown", markIntent, true)
    document.removeEventListener("gesturestart", markIntent, true)
    clearTimeout(missingTimer)
    clearTimeout(catchUpTimer)
    missingTimer = undefined
    catchUpTimer = undefined
  }
}
