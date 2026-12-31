/** Changes page, client side: since when, which two versions of a screen, and what changed between them. */
import { create } from "zustand"
import type { FrameDiff, FrameMeta, Manifest } from "../../shared/types"
import { changedFrames, type ChangedFrame } from "../../shared/versions"
import { CHANGES_PAGE } from "../../shared/board-pages"
import { boundsOf, fitCamera, getCanvas, onCanvasReady } from "../canvas/controller"
import { apiGet, apiSend } from "../lib/api"
import { useStore } from "../store"

type Pair = { from: string; to: string }
export type DiffState = { state: "loading" } | { state: "ready"; diff: FrameDiff } | { state: "error"; message: string }

interface ChangesState {
  /** the run the comparison starts at; null = the newest */
  since: string | null
  pairs: Record<string, Pair>
  diffs: Record<string, DiffState>
  /** the change pointed at: frame id + number */
  at: { frame: string; n: number } | null
}

export const useChanges = create<ChangesState>()(() => ({ since: null, pairs: {}, diffs: {}, at: null }))

export const diffKey = (a: FrameMeta, b: FrameMeta) => `${a.id}@${a.capturedAt}..${b.id}@${b.capturedAt}`

export const changeNode = (frame: string, side: "before" | "after") => `change:${frame}:${side}`

/** The screens of the Changes page (those that turned out the same leave it once compared). */
export function changedScreens(m: Manifest | null, s: Pick<ChangesState, "since" | "pairs" | "diffs">): ChangedFrame[] {
  if (!m) return []
  return changedFrames(m.frames, s.since, s.pairs).filter((c) => {
    const d = s.diffs[diffKey(c.before, c.after)]
    return !(d?.state === "ready" && !d.diff.words && !s.pairs[c.frame.id])
  })
}

/** Ask the server what changed (once per pair). */
export function loadDiff(a: FrameMeta, b: FrameMeta): void {
  const key = diffKey(a, b)
  if (useChanges.getState().diffs[key]) return
  const put = (d: DiffState) => {
    useChanges.setState((s) => ({ diffs: { ...s.diffs, [key]: d } }))
    useStore.getState().relayout()
  }
  put({ state: "loading" })
  apiGet<FrameDiff>(`changes?${new URLSearchParams({ from: a.id, to: b.id })}`).then(
    (diff) => put({ state: "ready", diff }),
    (err) => put({ state: "error", message: err instanceof Error ? err.message : String(err) }),
  )
}

export function setSince(run: string | null): void {
  useChanges.setState({ since: run, pairs: {}, at: null })
  useStore.getState().relayout()
}

/** Compare any two versions of a screen on the Changes page. */
export function comparePair(frame: string, pair: Pair | null, opts: { go?: boolean } = {}): void {
  useChanges.setState((s) => {
    const pairs = { ...s.pairs }
    if (pair) pairs[frame] = pair
    else delete pairs[frame]
    // a drawing is one document: its other widths show the same day
    const frames = useStore.getState().manifest?.frames ?? []
    const v = frames.find((f) => f.id === pair?.from)?.origin
    if (pair && pair.to === frame && v?.kind === "version" && v.proposal)
      for (const f of frames) if (f.origin?.kind === "version" && f.origin.proposal === v.proposal && f.origin.run === v.run) pairs[f.origin.of] = { from: f.id, to: f.origin.of }
    return { pairs, at: null }
  })
  const st = useStore.getState()
  if (opts.go && st.page !== CHANGES_PAGE) st.setPage(CHANGES_PAGE)
  st.relayout()
  if (opts.go) showScreen(frame)
}

/** Both pictures of a screen, side by side, from the top. */
export function showScreen(frame: string): void {
  const s = useStore.getState()
  s.select([changeNode(frame, "after")])
  useChanges.setState({ at: null })
  onCanvasReady(() => {
    const ctl = getCanvas()
    const pair = useStore.getState().nodes.filter((n) => n.id === changeNode(frame, "before") || n.id === changeNode(frame, "after"))
    const b = boundsOf(pair)
    if (!ctl || !b) return
    const size = ctl.size()
    // the title and the captions stand above the pictures at a constant size
    const head = 110 * ((b.w * 1.12) / size.w)
    const h = Math.min(b.h, (b.w * size.h) / size.w - head)
    void ctl.setViewport(fitCamera({ x: b.x, y: b.y - head, w: b.w, h: h + head }, size, { padding: 40, maxZoom: 1 }), { duration: 300 })
  })
}

/** Zoom to one change: its place before and after, both in view when they are near each other. */
export function showChange(frame: string, n: number, diff: FrameDiff): void {
  const c = diff.changes.find((x) => x.n === n)
  if (!c) return
  const s = useStore.getState()
  if (s.entered) s.enter(null)
  s.select([changeNode(frame, c.after.length ? "after" : "before")])
  useChanges.setState({ at: { frame, n } })
  const ctl = getCanvas()
  const nodes = useStore.getState().nodes
  const na = nodes.find((x) => x.id === changeNode(frame, "before"))
  const nb = nodes.find((x) => x.id === changeNode(frame, "after"))
  if (!ctl || !na || !nb) return
  const size = ctl.size()
  const world = (node: typeof na, r?: [number, number, number, number]) => (r ? { x: node.x + r[0], y: node.y + r[1], w: r[2], h: r[3] } : null)
  const a = world(na, c.before[0])
  const b = world(nb, c.after[0])
  const both = a && b ? boundsOf([a, b]) : null
  const pairZoom = size.w / (nb.x + nb.w - na.x + 160)
  const target = both && both.h <= (size.h / pairZoom) * 0.9 ? both : (b ?? a)
  if (target) void ctl.setViewport(fitCamera(target, size, { padding: 72, maxZoom: 1 }), { duration: 300 })
}

/** Put an earlier version back as the current picture of its screen. */
export async function makeCurrent(version: FrameMeta): Promise<void> {
  await apiSend("POST", `versions/${encodeURIComponent(version.id)}/current`, { author: useStore.getState().author })
  await useStore.getState().reloadData(["manifest", "extras"])
  useChanges.setState({ since: null, pairs: {}, at: null })
  useStore.getState().relayout()
}

export async function deleteVersion(version: FrameMeta): Promise<void> {
  await apiSend("DELETE", `versions/${encodeURIComponent(version.id)}`)
  await useStore.getState().reloadData(["extras"])
}
