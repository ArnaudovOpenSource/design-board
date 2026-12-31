/**
 * Thumbnails of frames bound to a token set (FrameNodeData.tokenSet) on the canvas: the capture
 * thumbnail shows the shipped colours, so each bound frame on the current page is re-rendered
 * server-side with its set's CSS (POST /api/render — cached by content on the server, so a set
 * rendered before, by anyone, comes back at once).
 *
 *   - keyed `<frame>@<set>`: a frame never shows another set's render;
 *   - an edit of the set keeps the previous render on screen until the new one is in (no flicker),
 *     and waits until the edit settles (DEBOUNCE) and no colour picker is being dragged;
 *   - visible frames first, two at a time; a frame flipped to "shipped" needs no render.
 */
import { create } from "zustand"
import { postRender } from "../lib/api"
import { useStore } from "../store"
import type { FrameNodeData, Store } from "../store/contract"
import { frameIndex } from "../canvas/lod"
import { setCssOf, useTweak } from "./state"

interface BoundRenders {
  /** `<frame>@<set>` → object URL */
  thumbs: Record<string, string>
  /** set id → renders still to come for its current CSS (the Tweak panel shows "Updating thumbnails") */
  pending: Record<string, number>
}

export const useBoundRenders = create<BoundRenders>()(() => ({ thumbs: {}, pending: {} }))

export const boundKey = (frame: string, set: string) => `${frame}@${set}`

const DEBOUNCE_MS = 500
const CONCURRENCY = 2
const MAX_W = 960
const KEEP = 160

interface Job {
  key: string
  frame: string
  set: string
  css: string
  width: number
  visible: boolean
}

class BoundEngine {
  /** CSS each key's current thumbnail was rendered with */
  private rendered = new Map<string, string>()
  /** css that failed per key (not retried until the CSS changes) */
  private failed = new Map<string, string>()
  private inflight = new Map<string, { ctrl: AbortController; css: string }>()
  /** set id → [css, time it became current] */
  private cssSince = new Map<string, { css: string; at: number }>()
  private timer: ReturnType<typeof setTimeout> | undefined
  private unsubs: (() => void)[] = []
  private used = new Map<string, number>()

  start(): void {
    this.unsubs.push(
      useStore.subscribe((s, p) => {
        if (s.nodes !== p.nodes || s.visible !== p.visible || s.board.tokenSets !== p.board.tokenSets || s.tokens !== p.tokens || s.manifest !== p.manifest || s.compareView !== p.compareView || s.page !== p.page) this.plan()
      }),
      useTweak.subscribe((t, p) => {
        if (t.shipped !== p.shipped || t.dragging !== p.dragging) this.plan()
      }),
    )
    this.plan()
  }

  stop(): void {
    for (const u of this.unsubs) u()
    this.unsubs = []
    for (const f of this.inflight.values()) f.ctrl.abort()
    this.inflight.clear()
    clearTimeout(this.timer)
  }

  private jobs(s: Store): Job[] {
    if (s.compareView || !s.manifest) return []
    const shipped = useTweak.getState().shipped
    const metas = frameIndex(s.manifest)
    const visible = new Set(s.visible)
    const out: Job[] = []
    const seen = new Set<string>()
    for (const n of s.nodes) {
      if (n.kind !== "frame" || !(n as FrameNodeData).tokenSet || n.proposal) continue
      const setId = (n as FrameNodeData).tokenSet!
      const set = s.board.tokenSets.find((t) => t.id === setId)
      const meta = metas.get(n.frame)
      if (!set || !meta || shipped[setId]) continue
      const key = boundKey(n.frame, setId)
      if (seen.has(key)) continue
      seen.add(key)
      const css = setCssOf(set, s)
      if (!css) continue
      out.push({ key, frame: n.frame, set: setId, css, width: Math.min(meta.width, MAX_W), visible: visible.has(n.id) })
    }
    return out
  }

  private plan(): void {
    clearTimeout(this.timer)
    const s = useStore.getState()
    const jobs = this.jobs(s)
    const now = Date.now()
    const dragging = useTweak.getState().dragging
    let wait = 0
    const todo: Job[] = []
    const pending: Record<string, number> = {}
    for (const j of jobs) {
      this.used.set(j.key, now)
      const since = this.cssSince.get(j.set)
      if (!since || since.css !== j.css) this.cssSince.set(j.set, { css: j.css, at: since ? now : 0 })
      if (this.rendered.get(j.key) === j.css || this.failed.get(j.key) === j.css) continue
      pending[j.set] = (pending[j.set] ?? 0) + 1
      const fl = this.inflight.get(j.key)
      if (fl && fl.css === j.css) continue
      const settled = now - (this.cssSince.get(j.set)?.at ?? 0)
      // the first render of a set goes at once; edits wait until they settle (and the picker is released)
      if (dragging && this.rendered.has(j.key)) continue
      if (settled < DEBOUNCE_MS && this.rendered.has(j.key)) {
        wait = Math.max(wait, DEBOUNCE_MS - settled)
        continue
      }
      todo.push(j)
    }
    useBoundRenders.setState({ pending })
    // a render for CSS that is no longer current: stop it
    const want = new Map(jobs.map((j) => [j.key, j.css]))
    for (const [key, f] of this.inflight) {
      if (want.get(key) !== f.css) {
        f.ctrl.abort()
        this.inflight.delete(key)
      }
    }
    todo.sort((a, b) => Number(b.visible) - Number(a.visible))
    for (const j of todo) {
      if (this.inflight.size >= CONCURRENCY) break
      if (this.inflight.has(j.key)) continue
      this.run(j)
    }
    if (wait) this.timer = setTimeout(() => this.plan(), wait + 20)
    this.evict(new Set(want.keys()))
  }

  private run(j: Job): void {
    const ctrl = new AbortController()
    this.inflight.set(j.key, { ctrl, css: j.css })
    postRender({ frame: j.frame, css: j.css, width: j.width }, ctrl.signal)
      .then((blob) => {
        if (ctrl.signal.aborted) return
        this.rendered.set(j.key, j.css)
        this.failed.delete(j.key)
        const cur = useBoundRenders.getState().thumbs
        const old = cur[j.key]
        useBoundRenders.setState({ thumbs: { ...cur, [j.key]: URL.createObjectURL(blob) } })
        if (old) setTimeout(() => URL.revokeObjectURL(old), 2000)
      })
      .catch((err) => {
        if (ctrl.signal.aborted) return
        this.failed.set(j.key, j.css)
        console.warn(`[design-board] bound render failed for ${j.key}:`, err instanceof Error ? err.message : err)
      })
      .finally(() => {
        if (this.inflight.get(j.key)?.ctrl === ctrl) this.inflight.delete(j.key)
        this.plan()
      })
  }

  /** Keep at most KEEP thumbnails: the ones not on this page and seen least recently go first. */
  private evict(onPage: Set<string>): void {
    const thumbs = useBoundRenders.getState().thumbs
    const keys = Object.keys(thumbs)
    if (keys.length <= KEEP) return
    const drop = keys
      .filter((k) => !onPage.has(k))
      .sort((a, b) => (this.used.get(a) ?? 0) - (this.used.get(b) ?? 0))
      .slice(0, keys.length - KEEP)
    if (!drop.length) return
    const next = { ...thumbs }
    for (const k of drop) {
      setTimeout(() => URL.revokeObjectURL(next[k]), 2000)
      delete next[k]
      this.rendered.delete(k)
    }
    useBoundRenders.setState({ thumbs: next })
  }
}

let engine: BoundEngine | null = null

/** Starts the bound-frame render engine once (App mount). */
export function startBoundRenders(): () => void {
  if (!engine) {
    engine = new BoundEngine()
    engine.start()
  }
  return () => {
    engine?.stop()
    engine = null
  }
}
