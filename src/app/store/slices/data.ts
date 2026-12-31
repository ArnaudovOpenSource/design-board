/**
 * Bootstrap (GET /api/state) and board persistence.
 *
 * updateBoard() applies a recipe to a draft copy, keeps unchanged sub-objects by reference (so
 * memoized views do not re-render), records an undo entry and PUTs the result debounced (400 ms).
 *
 * Several boards may be open on the same board.json (tabs, teammates on `serve --host`): every PUT
 * carries the revision the doc is based on (If-Match). A 409 hands back the current file; it is
 * merged three-way (lib: board-merge.ts) with the local edits and saved again — nobody's notes or
 * comments are overwritten. Open boards also poll GET /api/board (3 s, visible tabs only) and merge
 * what others saved.
 *
 * Collab (docs/COLLAB.md §3): the push channel calls syncNow() on a `board` event (the same
 * conditional GET + merge, at once) and reloadData() on a `data` event (a re-capture). While the
 * socket is open the poll is only a 30 s fallback; it is back at 3 s the moment the socket drops. An
 * event that arrives while a save is on the wire syncs once that save settled (the save may already
 * carry the change — then the GET is a 304). boardRevision() tells the session which revision this
 * tab has (hello.rev, and `board` events for that revision are ignored).
 *
 * One request in flight at a time; failures retry with backoff. Only the unload flush uses fetch
 * keepalive, and only when the body fits the browser's 64 KiB (bytes, not characters) quota. Closing
 * the tab with edits that are not in board.json yet always asks first, and those edits are also kept
 * as a draft in this browser (localStorage) until a save lands — the next load merges it back.
 *
 * Undo/redo: every board edit is a history entry {before, after}. Undo reverts that entry on top of
 * whatever happened since (merge(after, before, current), a teammate's later change wins), so it never
 * undoes a teammate's work; the label says when part of it stayed.
 */
import { EMPTY_BOARD, type AuditReport, type BoardDoc, type BoardResponse, type ComponentsIndex, type DataFile, type ExtrasFile, type Manifest, type TokensFile } from "../../../shared/types"
import { ApiError, byteLength, clearFrameDataCache, dataUrl, getBoard, getState, KEEPALIVE_LIMIT, putBoard } from "../../lib/api"
import { mergeBoards, sameBoard } from "../board-merge"
import type { DataSlice, Store } from "../contract"
import type { SliceCreator } from "./_types"
import { initialView } from "./view"
import { useShell } from "../../shell/state"
import { loadLiveIndex, setLiveInfo } from "../../live/store"
import { boardManifest } from "../../designs/manifest"

const SAVE_DEBOUNCE_MS = 400
const RETRY_MAX_MS = 30_000
const POLL_MS = 3000
/** fallback poll while the push channel is open (it announces every change) */
const POLL_PUSH_MS = 30_000
const HISTORY_MAX = 100
const COALESCE_MS = 1500

/** Revision of board.json the doc in this tab is based on (mirrors the slice's `baseRev`). */
let revisionMirror: string | null = null

/** Collab: the board.json revision this tab has — the hello's `rev`; a `board` event for it is old news. */
export function boardRevision(): string | null {
  return revisionMirror
}

function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true
  try {
    return JSON.stringify(a) === JSON.stringify(b)
  } catch {
    return false
  }
}

/** Returns `next` with every sub-tree that is deep-equal to `prev` replaced by prev's reference. */
function share<T>(prev: T, next: T, depth: number): T {
  if (prev === next) return prev
  if (depth <= 0 || !prev || !next || typeof prev !== "object" || typeof next !== "object") return sameJson(prev, next) ? prev : next
  if (Array.isArray(prev) !== Array.isArray(next)) return next
  if (Array.isArray(prev) && Array.isArray(next)) {
    const byId = new Map<unknown, unknown>()
    for (const item of prev) if (item && typeof item === "object" && "id" in item) byId.set((item as { id: unknown }).id, item)
    let changed = prev.length !== next.length
    const out = next.map((item, i) => {
      const key = item && typeof item === "object" && "id" in item ? (item as { id: unknown }).id : undefined
      const before = key !== undefined && byId.has(key) ? byId.get(key) : prev[i]
      const shared = share(before, item, depth - 1)
      if (shared !== prev[i]) changed = true
      return shared
    })
    return (changed ? out : prev) as T
  }
  const p = prev as Record<string, unknown>
  const n = next as Record<string, unknown>
  const keys = Object.keys(n)
  let changed = keys.length !== Object.keys(p).length
  const out: Record<string, unknown> = {}
  for (const k of keys) {
    const v = k in p ? share(p[k], n[k], depth - 1) : n[k]
    if (v !== p[k]) changed = true
    out[k] = v
  }
  return (changed ? out : prev) as T
}

function message(err: unknown): string {
  if (err instanceof ApiError) return err.message
  return err instanceof Error ? err.message : String(err)
}

function isBoardResponse(v: unknown): v is BoardResponse {
  const b = v as BoardResponse | null
  return !!b && typeof b === "object" && typeof b.rev === "string" && !!b.board && typeof b.board === "object" && Array.isArray(b.board.notes)
}

interface HistoryEntry {
  id: string
  label: string
  before: BoardDoc
  after: BoardDoc
  at: number
  coalesce?: string
}

let historySeq = 0

export const createDataSlice: SliceCreator<DataSlice> = (set, get, api) => {
  let timer: ReturnType<typeof setTimeout> | undefined
  let pollTimer: ReturnType<typeof setTimeout> | undefined
  let inflight = false
  let polling = false
  /** a push `board` event arrived while a save was on the wire: sync once it settled */
  let syncAfterSave = false
  let dirty = false
  let attempt = 0
  let unloadHooked = false
  /** a pending / in-flight save carries real content */
  let contentDirty = false
  let inflightContent = false
  let loading: Promise<void> | null = null
  /** the last board known to be in board.json, and its revision */
  let base: BoardDoc = EMPTY_BOARD
  let baseRev: string | null = null
  const setRev = (rev: string | null) => {
    baseRev = rev
    revisionMirror = rev
  }
  const past: HistoryEntry[] = []
  const future: HistoryEntry[] = []

  /** 3 s without the push channel; a slow fallback while it announces every change */
  const pollDelay = () => (get().connection === "open" ? POLL_PUSH_MS : POLL_MS)

  const syncHistory = () => {
    const h = { canUndo: past.length > 0, canRedo: future.length > 0, undoLabel: past[past.length - 1]?.label ?? null, redoLabel: future[future.length - 1]?.label ?? null }
    const cur = get().history
    if (cur.canUndo !== h.canUndo || cur.canRedo !== h.canRedo || cur.undoLabel !== h.undoLabel || cur.redoLabel !== h.redoLabel) set({ history: h })
  }

  const schedule = (ms: number) => {
    clearTimeout(timer)
    timer = setTimeout(() => void flush(), ms)
  }

  /** Replace the board with `next` (structurally shared with the current one), outside the history. */
  const applyBoard = (next: BoardDoc, markDirty: boolean) => {
    const prev = get().board
    const shared = share(prev, next, 3)
    if (markDirty) {
      dirty = true
      contentDirty = true
    }
    if (shared !== prev) set({ board: shared })
    if (markDirty) {
      set({ saveState: "saving" })
      if (!inflight) schedule(SAVE_DEBOUNCE_MS)
      draftSoon()
    }
  }

  /**
   * Undo / redo one entry (from → to) on top of whatever happened since. A field a teammate (or the
   * agent) changed after my edit keeps their value — undo never reverts someone else's work — and the
   * returned label says when that left part or all of the entry in place.
   */
  const revert = (from: BoardDoc, to: BoardDoc, label: string): string => {
    const cur = get().board
    const next = mergeBoards(from, to, cur, { prefer: "remote" })
    if (sameBoard(next, cur)) return `${label} — nothing to change: someone edited it since`
    const mine = mergeBoards(from, to, cur)
    applyBoard(next, true)
    return sameBoard(next, mine) ? label : `${label} (partly — someone changed some of it since)`
  }

  /** Someone else saved board.json: merge their version with the local, unsaved edits. */
  const adoptRemote = (remote: BoardResponse) => {
    const local = get().board
    const unsaved = dirty || inflight
    const merged = unsaved ? mergeBoards(base, local, remote.board) : remote.board
    base = remote.board
    setRev(remote.rev)
    const needsSave = !sameBoard(merged, remote.board)
    applyBoard(merged, needsSave)
    if (!needsSave && !inflight) {
      dirty = false
      contentDirty = false
      set({ saveState: "saved" })
      clearDraft()
    }
  }

  async function flush(): Promise<void> {
    clearTimeout(timer)
    timer = undefined
    if (!dirty) return
    if (inflight) return // the running request re-checks `dirty` when it settles
    dirty = false
    const sending = contentDirty
    contentDirty = false
    inflight = true
    inflightContent = sending
    const doc = get().board
    try {
      const rev = await putBoard(doc, { rev: baseRev })
      base = doc
      if (rev) setRev(rev)
      attempt = 0
      inflight = false
      inflightContent = false
      if (dirty) schedule(0)
      else {
        set({ saveState: "saved" })
        clearDraft()
      }
      if (syncAfterSave && !dirty) {
        // someone saved while mine was on the wire: pick it up (a 304 when my save already had it)
        syncAfterSave = false
        void poll()
      }
    } catch (err) {
      inflight = false
      inflightContent = false
      if (err instanceof ApiError && err.status === 409 && isBoardResponse(err.body)) {
        // board.json moved on (another tab / teammate / hand edit): merge and save the result
        dirty = true
        contentDirty = true
        attempt = 0
        syncAfterSave = false // the 409 body is the current file: it carries what the event announced
        adoptRemote(err.body)
        if (dirty) schedule(0)
        return
      }
      dirty = true
      contentDirty ||= sending
      attempt++
      console.warn(`[design-board] saving board.json failed (attempt ${attempt}): ${message(err)}`)
      set({ saveState: "error" })
      writeDraft()
      schedule(Math.min(RETRY_MAX_MS, 1000 * 2 ** Math.min(attempt - 1, 5)))
      if (syncAfterSave) {
        syncAfterSave = false
        void poll()
      }
    }
  }

  /** a push event arrived while a poll was in flight: poll again when it settles */
  let syncAgain = false

  async function poll(): Promise<void> {
    clearTimeout(pollTimer)
    pollTimer = undefined
    if (polling) {
      syncAgain = true
      return
    }
    if (get().status !== "ready") return
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return
    if (!inflight) {
      polling = true
      const asked = baseRev
      try {
        const res = await getBoard(asked)
        // a save that started meanwhile settles the revision itself (409 → merge)
        if (res && !inflight && baseRev === asked && res.rev !== baseRev) adoptRemote(res)
      } catch {
        // offline / server stopped: the next poll tries again
      } finally {
        polling = false
      }
    }
    if (syncAgain) {
      syncAgain = false
      void poll()
      return
    }
    pollTimer = setTimeout(() => void poll(), pollDelay())
  }

  // the push channel dropped: back to the 3 s poll at once (not after the 30 s fallback timer)
  api.subscribe((s, prev) => {
    if (s.connection === prev.connection || s.status !== "ready") return
    if (prev.connection === "open" && s.connection !== "open" && !polling) {
      clearTimeout(pollTimer)
      pollTimer = setTimeout(() => void poll(), POLL_MS)
    }
  })

  function hookUnload(): void {
    if (unloadHooked || typeof window === "undefined") return
    unloadHooked = true
    const flushOnExit = () => {
      if (!dirty) return
      clearTimeout(timer)
      // the draft survives whatever happens to the request below (refused, server gone, 409)
      writeDraft()
      const doc = get().board
      const body = JSON.stringify(doc)
      if (byteLength(body) > KEEPALIVE_LIMIT) return // the browser would reject it; beforeunload asked
      dirty = false
      const sending = contentDirty
      contentDirty = false
      void putBoard(body, { keepalive: true, rev: baseRev })
        .then((rev) => {
          base = doc
          if (rev) setRev(rev)
          if (!dirty && !inflight) {
            set({ saveState: "saved" })
            clearDraft()
          }
        })
        .catch((err) => {
          // still here (the person chose to stay) or it never arrived: the edits are not saved yet
          dirty = true
          contentDirty ||= sending
          if (err instanceof ApiError && err.status === 409 && isBoardResponse(err.body)) {
            adoptRemote(err.body)
            if (dirty && !inflight) schedule(0)
            return
          }
          set({ saveState: "error" })
          if (!inflight) schedule(1000)
        })
    }
    window.addEventListener("pagehide", flushOnExit)
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden" && dirty) {
        writeDraft()
        void flush()
      }
      if (document.visibilityState === "visible") void poll()
    })
    window.addEventListener("focus", () => void poll())
    window.addEventListener("beforeunload", (e) => {
      if (!dirty && !inflight) return
      const unsaved = contentDirty || inflightContent
      flushOnExit()
      // whatever is not in board.json yet may not get there (the save can be refused, the server may be
      // unreachable, a teammate may have saved a moment ago): ask before the tab goes. The edits also
      // stay in this browser's draft and come back on the next visit.
      if (unsaved) e.preventDefault()
    })
  }

  // ── draft: unsaved edits kept in this browser (localStorage) until board.json has them ──
  // Covers a closed tab whose last save failed, a crash and a laptop that slept with the server gone.
  // On the next load the draft is merged three-way onto board.json (only its own changes re-apply).

  const DRAFT_KEY = "loupe:draft:"
  const DRAFT_MAX_AGE = 14 * 24 * 3600 * 1000
  let draftTimer: ReturnType<typeof setTimeout> | undefined
  const draftKey = () => (get().project?.name ? DRAFT_KEY + get().project!.name : null)

  function writeDraft(): void {
    clearTimeout(draftTimer)
    draftTimer = undefined
    const key = draftKey()
    if (!key || get().status !== "ready") return
    if (!contentDirty && !inflightContent) return
    try {
      localStorage.setItem(key, JSON.stringify({ v: 1, at: Date.now(), baseRev, base, board: get().board }))
    } catch {
      // private mode / quota: the save path is all there is
    }
  }

  function draftSoon(): void {
    if (draftTimer === undefined) draftTimer = setTimeout(writeDraft, 1000)
  }

  function clearDraft(): void {
    clearTimeout(draftTimer)
    draftTimer = undefined
    const key = draftKey()
    if (!key) return
    try {
      localStorage.removeItem(key)
    } catch {
      // nothing stored
    }
  }

  function readDraft(project: string): { base: BoardDoc; board: BoardDoc } | null {
    try {
      const raw = localStorage.getItem(DRAFT_KEY + project)
      if (!raw) return null
      const d = JSON.parse(raw) as { v?: number; at?: number; base?: BoardDoc; board?: BoardDoc }
      if (d?.v !== 1 || !d.base || !d.board || !Array.isArray(d.board.notes) || !Array.isArray(d.base.notes)) return null
      if (typeof d.at !== "number" || Date.now() - d.at > DRAFT_MAX_AGE) return null
      return { base: d.base, board: d.board }
    } catch {
      return null
    }
  }

  return {
    status: "loading",
    error: undefined,
    project: null,
    manifest: null,
    tokens: null,
    audit: null,
    components: null,
    board: EMPTY_BOARD,
    saveState: "saved",
    history: { canUndo: false, canRedo: false, undoLabel: null, redoLabel: null },

    load: () => {
      // one load at a time (StrictMode runs the boot effect twice; a second response would reset the view)
      if (loading) return loading
      loading = (async () => {
        // never drop unsaved edits when reloading
        if (dirty) await flush()
        set({ status: "loading", error: undefined })
        try {
          const st = await getState()
          // live components (additive): the workbench's page joins the captured pages
          setLiveInfo(st.live)
          st.manifest = boardManifest({ manifest: st.manifest, extras: st.extras })
          // the story index first (briefly), so a link to a live frame finds it
          if (st.live) await Promise.race([loadLiveIndex(), new Promise((r) => setTimeout(r, 2500))])
          const view = initialView(st.manifest, st.project.name)
          base = st.board ?? EMPTY_BOARD
          setRev(st.boardRev ?? null)
          past.length = 0
          future.length = 0
          set({
            status: "ready",
            error: undefined,
            project: st.project,
            manifest: st.manifest,
            tokens: st.tokens,
            audit: st.audit,
            components: st.components,
            board: base,
            saveState: "saved",
            collabServer: st.collab ?? null,
            page: view.page,
            filters: view.filters,
            selection: [],
            entered: null,
          })
          syncHistory()
          hookUnload()
          // edits this browser could not save last time (tab closed offline, a refused save, a crash)
          const draft = readDraft(st.project.name)
          if (draft) {
            const merged = mergeBoards(draft.base, draft.board, base)
            if (!sameBoard(merged, base)) {
              applyBoard(merged, true)
              useShell.getState().toast("Restored edits that were not saved when this board was last closed", "info")
            } else clearDraft()
          }
          get().relayout()
          clearTimeout(pollTimer)
          pollTimer = setTimeout(() => void poll(), pollDelay())
        } catch (err) {
          set({ status: "error", error: message(err) })
        }
      })().finally(() => {
        loading = null
      })
      return loading
    },

    updateBoard: (recipe, opts) => {
      if (get().status !== "ready") {
        // writing before the real board is loaded would overwrite board.json with an empty one
        console.warn("[design-board] updateBoard ignored: the board is not loaded yet")
        return undefined
      }
      const prev = get().board
      const draft = structuredClone(prev) as BoardDoc
      recipe(draft)
      const next = share(prev, draft, 3)
      if (next === prev) return undefined
      dirty = true
      if ((Object.keys(next) as (keyof BoardDoc)[]).some((k) => k !== "cameras" && next[k] !== prev[k])) contentDirty = true
      set({ board: next, saveState: "saving" })
      if (!inflight) schedule(SAVE_DEBOUNCE_MS)
      if (contentDirty) draftSoon()

      if (opts?.history === false) return undefined
      const now = Date.now()
      const last = past[past.length - 1]
      if (last && opts?.coalesce && last.coalesce === opts.coalesce && last.after === prev && now - last.at < COALESCE_MS) {
        last.after = next
        last.at = now
        future.length = 0
        syncHistory()
        return last.id
      }
      const entry: HistoryEntry = { id: `h${++historySeq}`, label: opts?.label ?? "Edit", before: prev, after: next, at: now, coalesce: opts?.coalesce }
      past.push(entry)
      if (past.length > HISTORY_MAX) past.shift()
      future.length = 0
      syncHistory()
      return entry.id
    },

    undoBoard: (entryId) => {
      if (get().status !== "ready") return null
      const i = entryId ? past.findIndex((e) => e.id === entryId) : past.length - 1
      if (i < 0) return null
      const [e] = past.splice(i, 1)
      const label = revert(e.after, e.before, e.label)
      // a specific (older) entry undone from a toast cannot be redone in order: only the newest goes to redo
      if (!entryId || i === past.length) future.push(e)
      syncHistory()
      return label
    },

    redoBoard: () => {
      if (get().status !== "ready") return null
      const e = future.pop()
      if (!e) return null
      const label = revert(e.before, e.after, e.label)
      past.push(e)
      syncHistory()
      return label
    },

    syncNow: () => {
      // my own save is on the wire: its result decides (a 409 merges the newer file); sync after it
      if (inflight) {
        syncAfterSave = true
        return
      }
      void poll()
    },

    reloadData: async (what) => {
      if (get().status !== "ready") return
      const files: DataFile[] = what?.length ? what : ["manifest", "extras", "tokens", "audit", "components"]
      const fetchJson = async <T>(name: string): Promise<T | null> => {
        const res = await fetch(dataUrl(`${name}.json`), { cache: "no-store" })
        if (res.status === 404) return null
        if (!res.ok) throw new Error(`${name}.json: ${res.status}`)
        return (await res.json()) as T
      }
      try {
        const patch: Partial<Store> = {}
        await Promise.all(
          files.map(async (f) => {
            if (f === "manifest") patch.manifest = boardManifest({ manifest: await fetchJson<Manifest>("manifest") })
            else if (f === "extras") patch.manifest = boardManifest({ extras: await fetchJson<ExtrasFile>("extras") })
            else if (f === "tokens") patch.tokens = await fetchJson<TokensFile>("tokens")
            else if (f === "audit") patch.audit = await fetchJson<AuditReport>("audit")
            else if (f === "components") patch.components = await fetchJson<ComponentsIndex>("components")
          }),
        )
        // both parts may have been read: the manifest is put together from the newest of each
        if (patch.manifest) patch.manifest = boardManifest({})
        // census / instances of re-captured frames are stale; the store subscription relayouts
        if (files.includes("manifest")) clearFrameDataCache()
        set(patch)
      } catch (err) {
        console.warn(`[design-board] reloading capture data failed: ${message(err)}`)
      }
    },
  }
}
