/**
 * Page, filters, camera, tool, selection, entered frame and the laid-out nodes of the active page.
 * The layout function is injected (registerLayout) so the store never imports the page modules.
 */
import { nodeId as nid, parseFrameId, proposalOf } from "../../../shared/ids"
import type { Camera, Manifest, PageSpec } from "../../../shared/types"
import { boundsOf, centerCamera, fitCamera, getCanvas, onCanvasReady } from "../../canvas/controller"
import { elementRect } from "../../lib/api"
import type { LayoutContext } from "../../pages/types"
import type { CanvasNode, Store, ViewFilters, ViewSlice } from "../contract"
import type { SliceCreator } from "./_types"
import { useLiveStore } from "../../live/store"

type LayoutFn = (page: PageSpec, ctx: LayoutContext) => CanvasNode[]
let layoutFn: LayoutFn | null = null

/** Called once by the app shell with pages/index.ts#layoutPage. */
export function registerLayout(fn: LayoutFn): void {
  layoutFn = fn
}

// ── persistence of page + filters (per project, per browser) ────────────────

const VIEW_KEY = "loupe:view:"

interface PersistedView {
  page?: string
  filters?: Partial<ViewFilters>
}

function readPersisted(project: string): PersistedView {
  try {
    const raw = localStorage.getItem(VIEW_KEY + project)
    return raw ? (JSON.parse(raw) as PersistedView) : {}
  } catch {
    return {}
  }
}

function writePersisted(project: string | undefined, v: PersistedView): void {
  if (!project) return
  try {
    localStorage.setItem(VIEW_KEY + project, JSON.stringify(v))
  } catch {
    // private mode / quota — not important
  }
}

// ── cameras: per viewer (localStorage), never in the committed board.json — passive panning or a
// deep link must not rewrite a file that is reviewed in diffs and shared with other open boards ──

const CAMERA_KEY = "loupe:cameras:"

function readCameras(project: string | undefined): Record<string, Camera> {
  if (!project) return {}
  try {
    const raw = localStorage.getItem(CAMERA_KEY + project)
    const v = raw ? (JSON.parse(raw) as Record<string, Camera>) : {}
    return v && typeof v === "object" ? v : {}
  } catch {
    return {}
  }
}

function writeCamera(project: string | undefined, page: string, camera: Camera): void {
  if (!project) return
  try {
    const all = readCameras(project)
    all[page] = camera
    localStorage.setItem(CAMERA_KEY + project, JSON.stringify(all))
  } catch {
    // private mode / quota — the page is fitted next time instead
  }
}

/** The camera this viewer last had on a page (falls back to a camera an older board.json carries). */
export function savedCamera(s: Pick<Store, "project" | "board">, page: string): Camera | undefined {
  const c = readCameras(s.project?.name)[page] ?? s.board.cameras?.[page]
  return c && Number.isFinite(c.x) && Number.isFinite(c.y) && Number.isFinite(c.zoom) && c.zoom > 0 ? c : undefined
}

/** "#page=<id>&node=<nodeId>" */
export function parseHash(hash = typeof location === "undefined" ? "" : location.hash): { page?: string; node?: string } {
  const q = new URLSearchParams(hash.replace(/^#/, ""))
  return { page: q.get("page") ?? undefined, node: q.get("node") ?? undefined }
}

export function defaultFilters(m: Manifest): ViewFilters {
  return { themes: Object.keys(m.themes), viewports: Object.keys(m.viewports), locale: Object.keys(m.locales)[0] ?? "" }
}

/** Valid ids only, manifest order, never empty. */
export function sanitizeFilters(m: Manifest, f: Partial<ViewFilters> | undefined): ViewFilters {
  const d = defaultFilters(m)
  const pick = (want: string[] | undefined, all: string[]) => {
    const set = new Set((want ?? []).filter((x) => all.includes(x)))
    const out = all.filter((x) => set.has(x))
    return out.length ? out : all
  }
  return {
    themes: pick(f?.themes, d.themes),
    viewports: pick(f?.viewports, d.viewports),
    locale: f?.locale && f.locale in m.locales ? f.locale : d.locale,
  }
}

/** The first screens page that has captured frames (a config may declare pages it has not filled yet). */
export function defaultPage(m: Manifest): string {
  const filled = new Set(m.targets.filter((t) => m.frames.some((f) => f.target === t.id)).map((t) => t.page))
  const screens = m.pages.filter((p) => p.kind === "screens")
  return (screens.find((p) => filled.has(p.id)) ?? screens[0] ?? m.pages[0])?.id ?? ""
}

/** Page + filters for a freshly loaded manifest: deep link > localStorage > defaults. */
export function initialView(m: Manifest | null, project: string): { page: string; filters: ViewFilters } {
  if (!m) return { page: "", filters: { themes: [], viewports: [], locale: "" } }
  const persisted = readPersisted(project)
  const hash = parseHash()
  const ids = new Set(m.pages.map((p) => p.id))
  const page = hash.page && ids.has(hash.page) ? hash.page : persisted.page && ids.has(persisted.page) ? persisted.page : defaultPage(m)
  return { page, filters: sanitizeFilters(m, persisted.filters) }
}

// ── node helpers ─────────────────────────────────────────────────────────────

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (a && b && typeof a === "object" && typeof b === "object") return JSON.stringify(a) === JSON.stringify(b)
  return false
}

function sameNode(a: CanvasNode, b: CanvasNode): boolean {
  if (a === b) return true
  const ka = Object.keys(a)
  const kb = Object.keys(b)
  if (ka.length !== kb.length) return false
  const ra = a as unknown as Record<string, unknown>
  const rb = b as unknown as Record<string, unknown>
  for (const k of ka) if (!sameValue(ra[k], rb[k])) return false
  return true
}

/** Keeps previous node objects that did not change (stable references → no React Flow re-render). */
function shareNodes(prev: CanvasNode[], next: CanvasNode[]): CanvasNode[] {
  const byId = new Map(prev.map((n) => [n.id, n]))
  let changed = prev.length !== next.length
  const out = next.map((n, i) => {
    const p = byId.get(n.id)
    const keep = p && sameNode(p, n) ? p : n
    if (keep !== prev[i]) changed = true
    return keep
  })
  return changed ? out : prev
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

function frameOfNode(n: CanvasNode | undefined): string | null {
  return n && (n.kind === "frame" || n.kind === "clip") ? n.frame : null
}

function layoutOf(s: Store, page: PageSpec, filters: ViewFilters): CanvasNode[] {
  if (!layoutFn || !s.manifest) return []
  const ctx: LayoutContext = { manifest: s.manifest, components: s.components, tokens: s.tokens, audit: s.audit, board: s.board, filters, activeSet: s.activeSet, liveRev: useLiveStore.getState().layoutRev }
  try {
    return layoutFn(page, ctx)
  } catch (err) {
    console.error(`[design-board] layout of page "${page.id}" failed`, err)
    return []
  }
}

function roundCamera(c: Camera): Camera {
  return { x: Math.round(c.x), y: Math.round(c.y), zoom: Math.round(c.zoom * 10000) / 10000 }
}

const FOCUS_MS = 300

// ── slice ────────────────────────────────────────────────────────────────────

export const createViewSlice: SliceCreator<ViewSlice> = (set, get) => {
  let cameraTimer: ReturnType<typeof setTimeout> | undefined
  let pendingCamera: { page: string; camera: Camera } | null = null
  let focusToken = 0

  // while following someone the page, filters and camera are theirs: never save them as mine (a tab
  // closed mid-follow would otherwise wake up with the leader's view)
  const persistView = () => {
    const s = get()
    if (s.following) return
    writePersisted(s.project?.name, { page: s.page, filters: s.filters })
  }

  const flushCamera = () => {
    clearTimeout(cameraTimer)
    cameraTimer = undefined
    const p = pendingCamera
    pendingCamera = null
    if (!p || get().status !== "ready" || get().following) return
    writeCamera(get().project?.name, p.page, p.camera)
  }

  /** Fit everything on the page (or the saved camera of the page). */
  const restoreCamera = (page: string, preferSaved: boolean) => {
    onCanvasReady(() => {
      const ctl = getCanvas()
      if (!ctl || get().page !== page) return
      const saved = savedCamera(get(), page)
      const nodes = get().nodes
      if (preferSaved && saved && Number.isFinite(saved.zoom) && saved.zoom > 0) {
        // a saved camera that shows none of the page (its content moved or was deleted since) is useless: fit instead
        const sz = ctl.size()
        const view = { x: -saved.x / saved.zoom, y: -saved.y / saved.zoom, w: sz.w / saved.zoom, h: sz.h / saved.zoom }
        const seesSomething = nodes.some((n) => n.x < view.x + view.w && n.x + n.w > view.x && n.y < view.y + view.h && n.y + n.h > view.y)
        if (seesSomething || !nodes.length) {
          void ctl.setViewport(saved)
          return
        }
      }
      const b = boundsOf(nodes)
      if (!b) return
      const kind = get().manifest?.pages.find((p) => p.id === page)?.kind
      if (kind === "overview") {
        // a single text board: open it at a readable zoom (≥ 60 %), top-left, rather than fitted at 37 %
        // with 5 px text (Shift+1 still fits everything)
        const sz = ctl.size()
        const pad = 80
        const zoom = Math.min(1, Math.max(0.6, (sz.w - pad * 2) / Math.max(1, b.w)))
        const x = b.w * zoom > sz.w - pad * 2 ? pad - b.x * zoom : sz.w / 2 - (b.x + b.w / 2) * zoom
        void ctl.setViewport({ x, y: pad - b.y * zoom, zoom })
        return
      }
      void ctl.setViewport(fitCamera(b, ctl.size(), { padding: 80, maxZoom: 1 }))
    })
  }

  const switchPage = (page: string, restore: boolean) => {
    const s = get()
    if (!s.manifest?.pages.some((p) => p.id === page)) return
    if (page === s.page) {
      if (restore) restoreCamera(page, true)
      return
    }
    flushCamera()
    set({ page, selection: [], entered: null, visible: [] })
    persistView()
    get().relayout()
    if (restore) restoreCamera(page, true)
  }

  /** Which page shows this node id (current page first). */
  const pageOfNode = (id: string): string | null => {
    const s = get()
    const m = s.manifest
    if (!m) return null
    if (s.nodes.some((n) => n.id === id)) return s.page
    const colon = id.indexOf(":")
    const kind = colon > 0 ? id.slice(0, colon) : ""
    const rest = colon > 0 ? id.slice(colon + 1) : id
    const has = (p: string | undefined) => (p && m.pages.some((x) => x.id === p) ? p : null)
    if (kind === "frame") {
      const hit = get().locateFrame(rest)
      if (hit) return hit.page
    }
    if (kind === "section" || kind === "row" || kind === "native") {
      const p = has(rest.split(":")[0])
      if (p) return p
    }
    if (kind === "note") {
      const note = s.board.notes.find((n) => nid.note(n.id) === id)
      if (note && has(note.page)) return note.page
    }
    if (kind === "proposal") {
      const drawn = s.board.proposals.find((x) => x.id === proposalOf(id))?.sizes
      const p = m.pages.find((x) => x.kind === (drawn ? "drawn" : "proposals"))
      if (p) return p.id
    }
    for (const page of m.pages) {
      if (layoutOf(s, page, s.filters).some((n) => n.id === id)) return page.id
    }
    return null
  }

  /** Widen the filters so a frame id is shown (its theme + viewport, its locale). */
  const showFrameVariant = (frameId: string): boolean => {
    const s = get()
    const m = s.manifest
    const key = parseFrameId(frameId)
    if (!m || !key) return false
    const f = s.filters
    const themes = f.themes.includes(key.theme) || !(key.theme in m.themes) ? f.themes : [...f.themes, key.theme]
    const viewports = f.viewports.includes(key.viewport) || !(key.viewport in m.viewports) ? f.viewports : [...f.viewports, key.viewport]
    const locale = key.locale in m.locales ? key.locale : f.locale
    if (themes === f.themes && viewports === f.viewports && locale === f.locale) return false
    set({ filters: sanitizeFilters(m, { themes, viewports, locale }) })
    persistView()
    return true
  }

  return {
    page: "",
    filters: { themes: [], viewports: [], locale: "" },
    camera: { x: 0, y: 0, zoom: 1 },
    tool: "move",
    selection: [],
    entered: null,
    nodes: [],
    visible: [],

    setPage: (page) => switchPage(page, true),

    setFilters: (patch) => {
      const s = get()
      if (!s.manifest) {
        set({ filters: { ...s.filters, ...patch } })
        return
      }
      const next = sanitizeFilters(s.manifest, { ...s.filters, ...patch })
      if (sameIds(next.themes, s.filters.themes) && sameIds(next.viewports, s.filters.viewports) && next.locale === s.filters.locale) return
      set({ filters: next })
      persistView()
      get().relayout()
      const ids = new Set(get().nodes.map((n) => n.id))
      const selection = get().selection.filter((id) => ids.has(id))
      if (selection.length !== get().selection.length) set({ selection })
      if (get().entered && !ids.has(get().entered!)) set({ entered: null })
    },

    setCamera: (camera) => {
      const c = roundCamera(camera)
      const prev = get().camera
      if (prev.x === c.x && prev.y === c.y && prev.zoom === c.zoom) return
      set({ camera: c })
      const page = get().page
      if (!page || get().status !== "ready") return
      pendingCamera = { page, camera: c }
      clearTimeout(cameraTimer)
      cameraTimer = setTimeout(flushCamera, 1000)
    },

    setTool: (tool) => {
      if (get().tool === tool) return
      set(tool === "move" ? { tool } : { tool, entered: null })
    },

    select: (ids, additive) => {
      const cur = get().selection
      let next: string[]
      if (additive) {
        if (ids.length === 1 && cur.includes(ids[0])) next = cur.filter((x) => x !== ids[0])
        else next = [...new Set([...cur, ...ids])]
      } else next = [...new Set(ids)]
      if (sameIds(cur, next)) return
      set({ selection: next })
    },

    enter: (node) => {
      const s = get()
      if (node === s.entered) return
      if (!node) {
        set({ entered: null })
        return
      }
      const n = s.nodes.find((x) => x.id === node)
      if (!n || (n.kind !== "frame" && n.kind !== "clip")) return
      const captured = !!s.manifest?.frames.some((f) => f.id === n.frame)
      if (!captured && !(n.kind === "frame" && (n.proposal || n.live))) return
      set({ entered: node, tool: "move", selection: s.selection.length === 1 && s.selection[0] === node ? s.selection : [node] })
      if (s.rightTab !== "design") s.setRightTab("design")
    },

    setVisible: (ids) => {
      if (sameIds(get().visible, ids)) return
      set({ visible: ids })
    },

    relayout: () => {
      const s = get()
      const page = s.manifest?.pages.find((p) => p.id === s.page)
      if (!page) {
        if (s.nodes.length) set({ nodes: [] })
        return
      }
      const pos = s.board.positions
      const laid = layoutOf(s, page, s.filters).map((n) => {
        const p = n.kind === "note" ? undefined : pos[n.id]
        return p && Number.isFinite(p.x) && Number.isFinite(p.y) ? { ...n, x: p.x, y: p.y } : n
      })
      const nodes = shareNodes(s.nodes, laid)
      if (nodes !== s.nodes) set({ nodes })
    },

    focusNode: (id, opts = {}) => {
      const s = get()
      if (!s.manifest) return
      const token = ++focusToken
      const page = pageOfNode(id)
      if (!page) {
        console.warn(`[design-board] focusNode: no page shows ${id}`)
        return
      }
      const switched = page !== s.page
      if (switched) switchPage(page, false)
      // a frame hidden by the filters (other theme / viewport / locale) → widen them
      const fid = id.startsWith("frame:") ? id.slice("frame:".length) : null
      if (fid && !get().nodes.some((n) => n.id === id) && showFrameVariant(fid)) get().relayout()
      const node = get().nodes.find((n) => n.id === id)
      if (!node) return
      get().select([id])
      if (get().entered && get().entered !== id) set({ entered: null })

      onCanvasReady(() => {
        void (async () => {
          const ctl = getCanvas()
          if (!ctl || token !== focusToken) return
          const size = ctl.size()
          let target: Camera
          const frameId = frameOfNode(node)
          const r = opts.el && frameId ? await elementRect(frameId, opts.el) : null
          if (token !== focusToken) return
          if (r) {
            // element rect → world rect (clips show rect-local px scaled to the node width)
            let world = { x: node.x + r.x, y: node.y + r.y, w: r.w, h: r.h }
            if (node.kind === "clip") {
              const k = node.w / Math.max(1, node.rect.w)
              world = { x: node.x + (r.x - node.rect.x) * k, y: node.y + (r.y - node.rect.y) * k, w: r.w * k, h: r.h * k }
            }
            target = opts.zoom
              ? centerCamera(world, size, opts.zoom)
              : fitCamera(world, size, { padding: Math.min(size.w, size.h) * 0.3, maxZoom: 1.5, minZoom: Math.min(1, (size.w * 0.6) / node.w) })
          } else if (opts.zoom) {
            target = centerCamera(node, size, opts.zoom)
          } else {
            target = fitCamera(node, size, { padding: 72, maxZoom: node.kind === "note" || node.kind === "label" ? 1 : 1.25 })
          }
          // within a page the camera glides; after a page switch the old camera means nothing → jump
          await ctl.setViewport(target, { duration: switched ? 0 : FOCUS_MS })
          if (token !== focusToken) return
          if (opts.enter) get().enter(id)
          if (opts.el) get().flashEls(id, [opts.el])
        })()
      })
    },

    locateFrame: (frameId) => {
      const s = get()
      const m = s.manifest
      if (!m) return null
      const key = parseFrameId(frameId)
      const target = key ? m.targets.find((t) => t.id === key.target) : undefined
      const home = target ? m.pages.find((p) => p.id === target.page) : undefined
      if (home?.kind === "screens") return { page: home.id, node: nid.frame(frameId) }
      // other pages (components, proposals, …): search their layouts with the frame's variant shown
      const filters = key ? sanitizeFilters(m, { themes: [...s.filters.themes, key.theme], viewports: [...s.filters.viewports, key.viewport], locale: key.locale }) : s.filters
      const order = [...m.pages].sort((a, b) => Number(b.kind === "screens") - Number(a.kind === "screens"))
      for (const page of order) {
        const nodes = page.id === s.page && filters === s.filters ? s.nodes : layoutOf(s, page, filters)
        const hit = nodes.find((n) => (n.kind === "frame" && n.frame === frameId && !n.proposal) || (n.kind === "clip" && n.frame === frameId))
        if (hit) return { page: page.id, node: hit.id }
      }
      return null
    },
  }
}

/** Fit all nodes of the page (Shift+1). */
export function fitAll(nodes: readonly CanvasNode[], duration = FOCUS_MS): void {
  const ctl = getCanvas()
  const b = boundsOf(nodes)
  if (!ctl || !b) return
  void ctl.setViewport(fitCamera(b, ctl.size(), { padding: 80, maxZoom: 1 }), { duration })
}

/** Fit the selected nodes (Shift+2); falls back to fit all. */
export function fitSelection(nodes: readonly CanvasNode[], selection: readonly string[], duration = FOCUS_MS): void {
  const ids = new Set(selection)
  const sel = nodes.filter((n) => ids.has(n.id))
  if (!sel.length) return fitAll(nodes, duration)
  const ctl = getCanvas()
  const b = boundsOf(sel)
  if (!ctl || !b) return
  void ctl.setViewport(fitCamera(b, ctl.size(), { padding: 72, maxZoom: 2 }), { duration })
}
