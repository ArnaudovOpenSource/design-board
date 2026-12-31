/**
 * Thumbnails of the Compare view's panes (docs/COLLAB.md §8). A pane that shows a token set needs its
 * frames re-rendered server-side with that set's CSS (POST /api/render — the request the canvas makes
 * for an active set, so the server's content cache is shared: a set rendered before, by anyone, comes
 * back at once). Proposals are rendered in every pane, the captured one too: their file is edited, the
 * source's capture thumbnail would show the wrong screen.
 *
 * Bounded by what is on screen, so ~1,000 frames on a page cost nothing until they are looked at:
 *   - only VISIBLE frames are queued, the largest on screen first; a frame that scrolls away before its
 *     turn leaves the queue (it comes back when visible again);
 *   - two widths: 480 px while the frame is small on screen (the capture's small thumbnail size),
 *     ≤ 960 px once it is bigger — a far-zoomed page never decodes hundreds of full-size bitmaps;
 *   - at most KEEP thumbnails per set; the ones seen least recently are released first;
 *   - an edit of a set (Tokens panel) re-renders after a short pause and keeps the previous thumbnails
 *     until the new ones arrive (no flicker while a slider moves); renders of another set are never shown.
 */
import { create } from "zustand"
import { parseRef, pictureKey, proposalOf } from "../../shared/ids"
import type { FrameMeta } from "../../shared/types"
import { postRender } from "../lib/api"
import { buildOverrideCss } from "../lib/overrides"
import { frameIndex } from "../canvas/lod"
import { useStore } from "../store"
import type { CanvasNode, Store } from "../store/contract"
import { paneRenderKey } from "./pane"

export interface SetRenderProgress {
  /** renders of this batch (the current CSS of the set, the frames seen since) */
  total: number
  done: number
  failed: number
  running: boolean
}

interface RendersState {
  /** paneRenderKey(render key, set id) → object URL */
  thumbs: Record<string, string>
  /** width (px) of each thumbnail in `thumbs` */
  widths: Record<string, number>
  /** paneRenderKey → true: the render failed (the node shows the capture thumbnail, flagged) */
  failed: Record<string, true>
  /** set id ("" = the captured tokens) → progress */
  progress: Record<string, SetRenderProgress>
}

export const useCompareRenders = create<RendersState>()(() => ({ thumbs: {}, widths: {}, failed: {}, progress: {} }))

const DEBOUNCE_MS = 600
const CONCURRENCY = 2
const SMALL_W = 480
const MAX_W = 960
const KEEP = 240
/** Below this on-screen width (CSS px) a frame is a dot (canvas/lod.ts LOD.dot): not worth a render. */
export const RENDER_MIN_SCREEN_W = 28

interface Job {
  key: string
  /** frame id or proposal:<id> */
  rk: string
  /** set id, "" = captured */
  set: string
  width: number
  /** screen area of the node: bigger first */
  area: number
}

interface SetState {
  /** CSS of the set right now */
  css: string
  /** CSS the renders use (css after the debounce) */
  applied: string
  timer?: ReturnType<typeof setTimeout>
  total: number
  done: number
  failed: number
}

interface KeyState {
  /** CSS and width the current thumbnail was rendered with */
  css?: string
  width?: number
  seen: number
}

const isProposalKey = (rk: string) => rk.startsWith("proposal:")

function renderKeyOf(n: CanvasNode): string | null {
  if (n.kind === "frame") return pictureKey(n)
  if (n.kind === "clip") return n.frame
  return null
}

/** The width a render of this node needs at this zoom (device px of the whole frame on screen). */
function neededWidth(n: CanvasNode, meta: FrameMeta | undefined, zoom: number, dpr: number): number {
  if (!meta) return MAX_W
  const frameScreenW = n.kind === "clip" ? meta.width * (n.w / Math.max(1, n.rect.w)) * zoom : n.w * zoom
  const need = frameScreenW * dpr
  const full = Math.min(meta.width, MAX_W)
  return need <= SMALL_W * 1.05 ? Math.min(SMALL_W, full) : full
}

class Engine {
  private sets = new Map<string, SetState>()
  private keys = new Map<string, KeyState>()
  private queue: Job[] = []
  private inflight = new Map<string, { ctrl: AbortController; css: string; width: number; set: string }>()
  private page = ""
  private unsub: (() => void) | null = null
  private stopped = false
  /** time of the last plan(): keys seen then are on screen and never evicted */
  private planAt = 0

  start(): void {
    this.unsub = useStore.subscribe((s, prev) => this.onStore(s, prev))
    this.refreshSets(useStore.getState(), true)
    this.page = useStore.getState().page
    this.plan()
  }

  stop(): void {
    this.stopped = true
    this.unsub?.()
    for (const f of this.inflight.values()) f.ctrl.abort()
    this.inflight.clear()
    for (const st of this.sets.values()) clearTimeout(st.timer)
    this.queue = []
    const urls = Object.values(useCompareRenders.getState().thumbs)
    useCompareRenders.setState({ thumbs: {}, widths: {}, failed: {}, progress: {} })
    setTimeout(() => urls.forEach((u) => URL.revokeObjectURL(u)), 2000)
  }

  private onStore(s: Store, prev: Store): void {
    if (this.stopped || !s.compareView) return
    let replan = false
    if (s.page !== this.page) {
      this.page = s.page
      this.leavePage()
      replan = true
    }
    if (s.compareView !== prev.compareView || s.board.tokenSets !== prev.board.tokenSets || s.tokens !== prev.tokens || s.manifest !== prev.manifest) {
      if (this.refreshSets(s, false)) replan = true
    }
    if (s.proposalHtml !== prev.proposalHtml || s.proposalVersion !== prev.proposalVersion) {
      const ids = new Set<string>()
      for (const id of Object.keys(s.proposalHtml)) if (s.proposalHtml[id] !== prev.proposalHtml[id]) ids.add(id)
      for (const id of Object.keys(s.proposalVersion)) if (s.proposalVersion[id] !== prev.proposalVersion[id]) ids.add(id)
      if (ids.size) {
        this.invalidate((rk) => ids.has(proposalOf(rk) ?? ""))
        replan = true
      }
    }
    if (replan || s.visible !== prev.visible || s.nodes !== prev.nodes || s.camera.zoom !== prev.camera.zoom) this.plan()
  }

  /** Sets shown by the panes and their CSS. Returns true when the render plan changed. */
  private refreshSets(s: Store, first: boolean): boolean {
    const shown = new Set((s.compareView?.panes ?? []).map((p) => p.setId ?? ""))
    let changed = false
    // a set no pane shows any more: stop its work, release its thumbnails
    for (const [id, st] of this.sets) {
      if (shown.has(id)) continue
      clearTimeout(st.timer)
      this.sets.delete(id)
      this.dropKeys((k) => k.endsWith(`@${id}`))
      changed = true
    }
    const themes = s.manifest?.themes
    const locales = Object.keys(s.manifest?.locales ?? {})
    for (const id of shown) {
      const set = id ? (s.board.tokenSets.find((t) => t.id === id) ?? null) : null
      const css = set ? buildOverrideCss(set, s.tokens, themes, locales) : ""
      const st = this.sets.get(id)
      if (!st) {
        this.sets.set(id, { css, applied: css, total: 0, done: 0, failed: 0 })
        changed = true
        continue
      }
      if (st.css === css) continue
      st.css = css
      clearTimeout(st.timer)
      if (first) {
        st.applied = css
        changed = true
        continue
      }
      // edits come in bursts (sliders, typing): render the settled value
      st.timer = setTimeout(() => {
        st.timer = undefined
        if (this.stopped || this.sets.get(id) !== st || st.applied === st.css) return
        st.applied = st.css
        st.total = st.done = st.failed = 0
        for (const [k, f] of this.inflight) {
          if (f.set === id) {
            f.ctrl.abort()
            this.inflight.delete(k)
          }
        }
        this.queue = this.queue.filter((j) => j.set !== id)
        this.plan()
      }, DEBOUNCE_MS)
    }
    return changed
  }

  /** The page changed: everything of the old page goes (the server cache makes a revisit quick). */
  private leavePage(): void {
    for (const f of this.inflight.values()) f.ctrl.abort()
    this.inflight.clear()
    this.queue = []
    for (const st of this.sets.values()) st.total = st.done = st.failed = 0
    this.dropKeys(() => true)
  }

  /** Stale renders (a proposal saved): keep showing them, render again. */
  private invalidate(match: (rk: string) => boolean): void {
    for (const [key, ks] of this.keys) {
      const rk = key.slice(0, key.lastIndexOf("@"))
      if (match(rk)) ks.css = undefined
    }
    for (const [key, f] of this.inflight) {
      if (match(key.slice(0, key.lastIndexOf("@")))) {
        f.ctrl.abort()
        this.inflight.delete(key)
      }
    }
  }

  private dropKeys(match: (key: string) => boolean): void {
    const st = useCompareRenders.getState()
    const thumbs = { ...st.thumbs }
    const widths = { ...st.widths }
    const failed = { ...st.failed }
    const revoke: string[] = []
    let touched = false
    for (const key of [...this.keys.keys()]) {
      if (!match(key)) continue
      this.keys.delete(key)
      if (thumbs[key]) revoke.push(thumbs[key])
      if (key in thumbs || key in failed) touched = true
      delete thumbs[key]
      delete widths[key]
      delete failed[key]
    }
    for (const key of Object.keys(failed)) {
      if (match(key)) {
        delete failed[key]
        touched = true
      }
    }
    if (touched) useCompareRenders.setState({ thumbs, widths, failed })
    if (revoke.length) setTimeout(() => revoke.forEach((u) => URL.revokeObjectURL(u)), 2000)
  }

  /** Queue the visible frames that lack an up-to-date render, biggest on screen first. */
  private plan(): void {
    if (this.stopped) return
    const s = useStore.getState()
    if (!s.compareView || !s.manifest) return
    const frames = frameIndex(s.manifest)
    const zoom = s.camera.zoom > 0 ? s.camera.zoom : 1
    const dpr = typeof window !== "undefined" && window.devicePixelRatio > 0 ? window.devicePixelRatio : 1
    const byId = new Map(s.nodes.map((n) => [n.id, n]))
    const now = Date.now()
    this.planAt = now
    const jobs = new Map<string, Job>()
    for (const id of s.visible) {
      const n = byId.get(id)
      if (!n || n.w * zoom < RENDER_MIN_SCREEN_W) continue
      const rk = renderKeyOf(n)
      if (!rk) continue
      const source = n.kind === "frame" && n.proposal ? s.board.proposals.find((p) => p.id === n.proposal)?.source : n.kind === "frame" || n.kind === "clip" ? n.frame : undefined
      const meta = source ? frames.get(source) : undefined
      if (!meta) continue
      const width = neededWidth(n, meta, zoom, dpr)
      const area = n.w * n.h * zoom * zoom
      for (const [set, st] of this.sets) {
        if (!set && !isProposalKey(rk)) continue // captured frames have their capture thumbnails
        const key = paneRenderKey(rk, set || null)
        const ks = this.keys.get(key) ?? { seen: now }
        ks.seen = now
        this.keys.set(key, ks)
        const fresh = ks.css === st.applied && (ks.width ?? 0) >= width
        const flight = this.inflight.get(key)
        if (fresh || (flight && flight.css === st.applied && flight.width >= width)) continue
        if (useCompareRenders.getState().failed[key] && ks.css === st.applied) continue
        const prevJob = jobs.get(key)
        if (!prevJob || prevJob.area < area) jobs.set(key, { key, rk, set, width, area })
      }
    }
    // keep the batch counts honest: jobs that left the view are no longer part of it
    const left = this.queue.filter((j) => !jobs.has(j.key))
    for (const j of left) {
      const st = this.sets.get(j.set)
      if (st) st.total = Math.max(st.done, st.total - 1)
    }
    const queued = new Set(this.queue.map((j) => j.key))
    for (const j of jobs.values()) {
      if (queued.has(j.key)) continue
      const st = this.sets.get(j.set)
      if (st) st.total++
    }
    this.queue = [...jobs.values()].sort((a, b) => b.area - a.area || a.set.localeCompare(b.set))
    this.evict()
    this.pump()
    this.publishProgress()
  }

  /** At most KEEP thumbnails per set: release the ones seen least recently — never one on screen now
   *  (a far zoom over more than KEEP frames keeps them all rather than render them again and again). */
  private evict(): void {
    const perSet = new Map<string, [string, KeyState][]>()
    for (const [key, ks] of this.keys) {
      const set = key.slice(key.lastIndexOf("@") + 1)
      const list = perSet.get(set) ?? []
      list.push([key, ks])
      perSet.set(set, list)
    }
    const drop = new Set<string>()
    for (const list of perSet.values()) {
      if (list.length <= KEEP) continue
      list.sort((a, b) => a[1].seen - b[1].seen)
      for (const [key, ks] of list.slice(0, list.length - KEEP)) {
        if (ks.seen >= this.planAt) break
        if (!this.inflight.has(key)) drop.add(key)
      }
    }
    if (drop.size) this.dropKeys((k) => drop.has(k))
  }

  private pump(): void {
    while (this.inflight.size < CONCURRENCY && this.queue.length) {
      const job = this.queue.shift()!
      const st = this.sets.get(job.set)
      if (!st) continue
      const css = st.applied
      const ctrl = new AbortController()
      this.inflight.set(job.key, { ctrl, css, width: job.width, set: job.set })
      const body = isProposalKey(job.rk) ? { proposal: proposalOf(job.rk)!, at: parseRef(job.rk).width, css, width: job.width } : { frame: job.rk, css, width: job.width }
      postRender(body, ctrl.signal)
        .then((blob) => {
          if (ctrl.signal.aborted || this.stopped || this.sets.get(job.set) !== st) return
          st.done++
          this.setThumb(job.key, URL.createObjectURL(blob), job.width, css)
        })
        .catch((err) => {
          if (ctrl.signal.aborted || this.stopped || this.sets.get(job.set) !== st) return
          st.done++
          st.failed++
          const ks = this.keys.get(job.key)
          if (ks) ks.css = css
          const cur = useCompareRenders.getState()
          useCompareRenders.setState({ failed: { ...cur.failed, [job.key]: true } })
          console.warn(`[design-board] compare render failed for ${job.key}:`, err instanceof Error ? err.message : err)
        })
        .finally(() => {
          if (this.inflight.get(job.key)?.ctrl === ctrl) this.inflight.delete(job.key)
          if (this.stopped) return
          this.pump()
          this.publishProgress()
        })
    }
  }

  private setThumb(key: string, url: string, width: number, css: string): void {
    const ks = this.keys.get(key) ?? { seen: Date.now() }
    ks.css = css
    ks.width = width
    this.keys.set(key, ks)
    const cur = useCompareRenders.getState()
    const old = cur.thumbs[key]
    const failed = cur.failed[key] ? { ...cur.failed } : cur.failed
    if (failed !== cur.failed) delete failed[key]
    useCompareRenders.setState({ thumbs: { ...cur.thumbs, [key]: url }, widths: { ...cur.widths, [key]: width }, failed })
    if (old) setTimeout(() => URL.revokeObjectURL(old), 2000) // let the node swap first
  }

  private publishProgress(): void {
    const progress: Record<string, SetRenderProgress> = {}
    for (const [id, st] of this.sets) {
      const running = this.queue.some((j) => j.set === id) || [...this.inflight.values()].some((f) => f.set === id) || !!st.timer
      if (!st.total && !running) continue
      progress[id] = { total: Math.max(st.total, st.done), done: st.done, failed: st.failed, running }
    }
    const cur = useCompareRenders.getState().progress
    if (JSON.stringify(cur) !== JSON.stringify(progress)) useCompareRenders.setState({ progress })
  }
}

let engine: Engine | null = null

/** Started by the Compare view while it is mounted; returns the stop function. */
export function startCompareRenders(): () => void {
  engine?.stop()
  const e = new Engine()
  engine = e
  e.start()
  return () => {
    e.stop()
    if (engine === e) engine = null
  }
}
