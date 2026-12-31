/**
 * Live components on the board (ARCHITECTURE.md, "Live components"), client side: the workbench's story
 * index, measured sizes, server-rendered thumbnails (requested by the frames on screen, polled until the
 * render is ready; a stale thumbnail stays up while a newer one renders), and what each live frame's
 * document reports (design alternatives, the story's args). Its own small zustand store, like the
 * canvas's live-slot store: camera-paced churn never touches the main store. The page layout reads it
 * through liveLayoutInput(); the view relayouts on `layoutRev`.
 */
import { create } from "zustand"
import type { LiveArgValue, LiveIndex, LiveServerInfo, LiveSize, LiveStory, LiveThumbRequest, LiveThumbResult, LiveThumbsResponse, Manifest, PageSpec } from "../../shared/types"
import { API_URL } from "../../shared/types"
import { liveSizeKey, stableRecord } from "../../shared/live"

export interface ThumbEntry {
  /** code version it was rendered at (≠ the current one = stale, still shown until the new one is ready) */
  version: string
  url: string
  small: string
  size: LiveSize
  scale: number
}

/** One design-alternatives component as a live document reports it (design-system/lib/alternatives.tsx). */
export interface AltComponent {
  name: string
  label: string
  alternatives: string[]
  labels: Record<string, string>
  description?: string
}

/** A Storybook argType, reduced to what the Design panel can edit. */
export interface ArgControl {
  name: string
  kind: "select" | "boolean" | "text" | "number"
  options?: (string | number | boolean)[]
  description?: string
}

export interface FrameDocState {
  components: AltComponent[]
  /** components with alternatives rendered in the document right now */
  present: string[]
  choices: Record<string, string>
  /** the story the document shows right now */
  story: string | null
  controls: ArgControl[]
  args: Record<string, unknown>
  initialArgs: Record<string, unknown>
}

interface LiveState {
  info: LiveServerInfo | null
  index: LiveIndex | null
  version: string
  stories: Map<string, LiveStory>
  byTitle: Map<string, LiveStory[]>
  /** sizes measured by live frames on this board (fresher than the index) */
  measured: Record<string, LiveSize>
  thumbs: Record<string, ThumbEntry>
  thumbErrors: Record<string, string>
  /** bumps when something the layout reads changed (index, sizes) */
  layoutRev: number
  docs: Record<string, FrameDocState>
  setDoc(node: string, patch: Partial<FrameDocState> | null): void
  measure(key: string, size: LiveSize): void
}

export const useLiveStore = create<LiveState>()((set, get) => ({
  info: null,
  index: null,
  version: "",
  stories: new Map(),
  byTitle: new Map(),
  measured: {},
  thumbs: {},
  thumbErrors: {},
  layoutRev: 0,
  docs: {},
  setDoc(node, patch) {
    const cur = get().docs
    if (!patch) {
      if (!(node in cur)) return
      const next = { ...cur }
      delete next[node]
      set({ docs: next })
      return
    }
    const prev = cur[node] ?? { components: [], present: [], choices: {}, story: null, controls: [], args: {}, initialArgs: {} }
    set({ docs: { ...cur, [node]: { ...prev, ...patch } } })
  },
  measure(key, size) {
    const cur = get().measured[key] ?? get().index?.sizes[key]
    if (cur && cur.w === size.w && cur.h === size.h && cur.x === size.x && cur.y === size.y && cur.vh === size.vh && cur.fit === size.fit) return
    set({ measured: { ...get().measured, [key]: size } })
    scheduleRelayout()
  },
}))

let relayoutTimer: ReturnType<typeof setTimeout> | undefined
let relayoutDue = 0
/** Sizes arrive in bursts (a batch of thumbnails, a frame settling): one relayout of the page per
 *  burst — a relayout of ~2,000 live frames is not free. */
function scheduleRelayout(): void {
  const now = Date.now()
  if (!relayoutDue) relayoutDue = now + 1500
  clearTimeout(relayoutTimer)
  relayoutTimer = setTimeout(
    () => {
      relayoutDue = 0
      useLiveStore.setState((s) => ({ layoutRev: s.layoutRev + 1 }))
    },
    Math.max(0, Math.min(400, relayoutDue - now)),
  )
}

// ── setup / index ────────────────────────────────────────────────────────────────────────────────

/** StateResponse.live arrived (or not): remember it and load the story index. */
export function setLiveInfo(info: LiveServerInfo | null | undefined): void {
  useLiveStore.setState({ info: info ?? null })
  if (info) void loadLiveIndex()
}

/** The manifest with the live page inserted (pages come from the capture; the live page from the server). */
export function withLivePage(m: Manifest | null): Manifest | null {
  const info = useLiveStore.getState().info
  if (!m || !info || m.pages.some((p) => p.id === info.page.id)) return m
  const pages: PageSpec[] = [...m.pages]
  const at = info.after ? pages.findIndex((p) => p.id === info.after) : -1
  pages.splice(at >= 0 ? at + 1 : pages.length, 0, info.page)
  return { ...m, pages }
}

let indexLoading: Promise<void> | null = null
export function loadLiveIndex(): Promise<void> {
  indexLoading ??= (async () => {
    try {
      const res = await fetch(`${API_URL}live/index`, { cache: "no-store" })
      if (!res.ok) throw new Error(`live index: ${res.status}`)
      const index = (await res.json()) as LiveIndex
      const stories = new Map(index.stories.map((s) => [s.id, s]))
      const byTitle = new Map<string, LiveStory[]>()
      for (const s of index.stories) {
        const list = byTitle.get(s.title)
        if (list) list.push(s)
        else byTitle.set(s.title, [s])
      }
      useLiveStore.setState((st) => ({ index, stories, byTitle, version: index.version, layoutRev: st.layoutRev + 1 }))
    } catch (err) {
      console.warn(`[design-board] live components: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      indexLoading = null
    }
  })()
  return indexLoading
}

/** A `live` push: the workbench's code changed — thumbnails re-render (the stale ones stay up meanwhile). */
export function liveCodeChanged(version: string): void {
  if (!useLiveStore.getState().info) return
  if (version && version !== useLiveStore.getState().version) {
    useLiveStore.setState({ version, thumbErrors: {} })
    // the index carries the version too; refresh the story list (stories may have been added)
    void loadLiveIndex()
  }
}

// the push channel may be off (old server, dropped socket): look for code changes now and then
setInterval(() => {
  if (useLiveStore.getState().info && document.visibilityState === "visible") void loadLiveIndex()
}, 30_000)

/** The size a slot is laid out at: measured on this board, else by the server, else a guess. */
export function liveSize(story: LiveStory | undefined, storyId: string, viewport: string, locale: string, alts?: Record<string, string>): { size: LiveSize; measured: boolean } {
  const st = useLiveStore.getState()
  const key = liveSizeKey(storyId, viewport, locale)
  const altsKey = stableRecord(alts)
  const withAlts = altsKey !== "{}" ? st.measured[`${key}|${altsKey}`] : undefined
  const known = withAlts ?? st.measured[key] ?? st.index?.sizes[key]
  if (known) return { size: known, measured: true }
  const vp = st.info?.viewports[viewport] ?? { width: 1440, height: 900 }
  const screen = !!story && (story.title.startsWith("Screens/") || story.layout === "fullscreen")
  if (screen) return { size: { w: vp.width, h: vp.height, x: 0, y: 0, vw: vp.width, vh: vp.height, fit: "f" }, measured: false }
  return { size: { w: 360, h: 220, x: 0, y: 0, vw: vp.width, vh: vp.height, fit: "c" }, measured: false }
}

// ── thumbnails ───────────────────────────────────────────────────────────────────────────────────

export function thumbKey(r: LiveThumbRequest): string {
  return [r.story, r.viewport, r.theme, r.locale, stableRecord(r.alts), stableRecord(r.args as Record<string, LiveArgValue> | undefined)].join("|")
}

const wanted = new Map<string, LiveThumbRequest>()
let pollTimer: ReturnType<typeof setTimeout> | undefined
let polling = false

/** Ask for a thumbnail (deduped; polled until it is ready). */
export function requestThumb(r: LiveThumbRequest): void {
  const key = thumbKey(r)
  const st = useLiveStore.getState()
  const have = st.thumbs[key]
  if ((have && have.version === st.version) || st.thumbErrors[key] || wanted.has(key)) return
  wanted.set(key, r)
  schedulePoll(60)
}

/** The frame scrolled off: stop asking for it (renders already queued on the server still finish). */
export function forgetThumb(r: LiveThumbRequest): void {
  wanted.delete(thumbKey(r))
}

function schedulePoll(ms: number): void {
  if (polling) return
  clearTimeout(pollTimer)
  pollTimer = setTimeout(() => void poll(), ms)
}

async function poll(): Promise<void> {
  if (!wanted.size) return
  polling = true
  try {
    // newest asks first (what is on screen now), at most 120 per request
    const batch = [...wanted.entries()].slice(-120).reverse()
    const res = await fetch(`${API_URL}live/thumbs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ items: batch.map(([, r]) => r) }),
    })
    if (!res.ok) throw new Error(String(res.status))
    const body = (await res.json()) as LiveThumbsResponse
    const thumbs = { ...useLiveStore.getState().thumbs }
    const errors = { ...useLiveStore.getState().thumbErrors }
    const measured: [string, LiveSize][] = []
    let changed = false
    body.results.forEach((r: LiveThumbResult, i) => {
      const [key, req] = batch[i] ?? []
      if (!key || !req) return
      if (r.state === "ready") {
        thumbs[key] = { version: body.version, url: r.url, small: r.small, size: r.size, scale: r.scale }
        wanted.delete(key)
        changed = true
        if (!req.args) {
          const altsKey = stableRecord(req.alts)
          measured.push([liveSizeKey(req.story, req.viewport, req.locale) + (altsKey !== "{}" ? `|${altsKey}` : ""), r.size])
        }
      } else if (r.state === "error") {
        errors[key] = r.message
        wanted.delete(key)
        changed = true
      }
    })
    if (changed) useLiveStore.setState({ thumbs, thumbErrors: errors, ...(body.version !== useLiveStore.getState().version ? { version: body.version } : {}) })
    for (const [k, s] of measured) useLiveStore.getState().measure(k, s)
  } catch {
    // server busy / offline: try again a little later
  } finally {
    polling = false
    if (wanted.size) schedulePoll(900)
  }
}
