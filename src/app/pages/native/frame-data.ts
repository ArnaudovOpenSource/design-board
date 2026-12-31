/**
 * Lazy per-frame data the generated pages need beyond the bootstrap state:
 *   - census rows (element rects / text for contrast clips, type specimens, comment export)
 *   - the captured app's @font-face rules (so type specimens render in the real font)
 * plus navigation helpers (jump to an occurrence, focus a board).
 *
 * Layout functions are synchronous: they read what is cached and call `requestCensus()` for what is
 * missing; when those files arrive the active page is relaid out once (batched).
 */
import { useSyncExternalStore } from "react"
import { DATA_URL } from "../../../shared/types"
import type { CensusRow, Occurrence } from "../../../shared/types"
import { useStore } from "../../store"
import { cachedCensusRows, clearFrameDataCache, fetchCensus } from "../../lib/api"

type Rows = Map<string, CensusRow>

// rows live in the one census cache of lib/api.ts (bounded LRU); this module adds the
// relayout-on-arrival batching and remembers frames that have no census
const inflight = new Map<string, Promise<Rows | null>>()
const failed = new Set<string>()
const listeners = new Set<() => void>()
let version = 0
let relayoutTimer: ReturnType<typeof setTimeout> | null = null

// a new capture (manifest object) makes every cached census stale
useStore.subscribe((s, prev) => {
  if (s.manifest === prev.manifest) return
  clearFrameDataCache()
  failed.clear()
  inflight.clear()
})

function notify(relayout: boolean) {
  version++
  for (const l of listeners) l()
  if (!relayout || relayoutTimer) return
  relayoutTimer = setTimeout(() => {
    relayoutTimer = null
    try {
      useStore.getState().relayout()
    } catch {
      /* store not ready */
    }
  }, 30)
}

/** Cached census rows of a frame (undefined until loaded). */
export function censusRows(frame: string): Rows | undefined {
  return cachedCensusRows(frame)
}

export function censusRow(frame: string, el: string): CensusRow | undefined {
  return cachedCensusRows(frame)?.get(el)
}

export function hasCensus(frame: string): boolean {
  return !!cachedCensusRows(frame) || failed.has(frame)
}

/** Load one frame's census (cached, de-duplicated). Resolves null when it cannot be loaded. */
export function loadCensus(frame: string, opts: { relayout?: boolean } = {}): Promise<Rows | null> {
  const hit = cachedCensusRows(frame)
  if (hit) return Promise.resolve(hit)
  if (failed.has(frame)) return Promise.resolve(null)
  const running = inflight.get(frame)
  if (running) return running
  const manifest = useStore.getState().manifest
  if (manifest && !manifest.frames.some((f) => f.id === frame)) {
    failed.add(frame)
    return Promise.resolve(null)
  }
  const p = fetchCensus(frame)
    .then((c) => {
      inflight.delete(frame)
      const rows = c ? cachedCensusRows(frame) : undefined
      if (!rows) {
        failed.add(frame)
        notify(false)
        return null
      }
      notify(!!opts.relayout)
      return rows
    })
    .catch(() => {
      inflight.delete(frame)
      failed.add(frame)
      return null
    })
  inflight.set(frame, p)
  return p
}

/**
 * Called from layout functions: fetch missing census files, relayout once they are in. With `page`,
 * only while that page is the active one — the view slice also lays out other pages when it searches
 * for a node, and that must not prefetch their data.
 */
export function requestCensus(frames: Iterable<string>, page?: string): void {
  if (page) {
    try {
      if (useStore.getState().page !== page) return
    } catch {
      return
    }
  }
  for (const f of frames) if (!cachedCensusRows(f) && !failed.has(f) && !inflight.has(f)) void loadCensus(f, { relayout: true })
}

function subscribe(l: () => void) {
  listeners.add(l)
  return () => listeners.delete(l)
}

/** Re-render when any census file arrives (components that show census text). */
export function useCensusVersion(): number {
  return useSyncExternalStore(subscribe, () => version)
}

// ── element rects for clips ─────────────────────────────────────────────────

export interface Box {
  x: number
  y: number
  w: number
  h: number
}

/** Element box from the census, or undefined while the census is not loaded. */
export function elementBox(frame: string, el: string): Box | undefined {
  const r = censusRow(frame, el)?.r
  return r ? { x: r[0], y: r[1], w: r[2], h: r[3] } : undefined
}

/** Grow `box` around its centre to at least minW × minH, clamped to the frame. */
export function contextBox(box: Box, minW: number, minH: number, frameW: number, frameH: number, pad = 16): Box {
  let w = Math.max(box.w + pad * 2, minW)
  let h = Math.max(box.h + pad * 2, minH)
  w = Math.min(w, frameW)
  h = Math.min(h, frameH)
  let x = box.x + box.w / 2 - w / 2
  let y = box.y + box.h / 2 - h / 2
  x = Math.max(0, Math.min(x, frameW - w))
  y = Math.max(0, Math.min(y, frameH - h))
  return { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) }
}

// ── captured fonts ──────────────────────────────────────────────────────────

let fontsPromise: Promise<void> | null = null
const fontListeners = new Set<() => void>()
let fontsVersion = 0

const FONT_FACE_RE = /@font-face\s*\{[^{}]*\}/g

/**
 * Inject the captured app's @font-face rules into the board document once, so specimens that use
 * the census family names ("__Geist_5b4e3c", "Inter") render in the real font. Reads the stylesheets
 * of one frame per target (asset URLs inside frames are root-absolute, so they work here as-is).
 */
export function ensureCapturedFonts(): Promise<void> {
  if (fontsPromise) return fontsPromise
  fontsPromise = (async () => {
    const manifest = useStore.getState().manifest
    if (!manifest || typeof document === "undefined") return
    const seen = new Set<string>()
    const frames: string[] = []
    for (const f of manifest.frames) {
      if (seen.has(f.target)) continue
      seen.add(f.target)
      frames.push(f.html)
    }
    const cssUrls = new Set<string>()
    const inline: string[] = []
    await Promise.all(
      frames.slice(0, 12).map(async (html) => {
        try {
          const text = await (await fetch(DATA_URL + html)).text()
          const doc = new DOMParser().parseFromString(text, "text/html")
          doc.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]').forEach((l) => {
            const href = l.getAttribute("href")
            if (href) cssUrls.add(href)
          })
          doc.querySelectorAll("style").forEach((s) => {
            if (s.id !== "loupe-freeze" && s.textContent?.includes("@font-face")) inline.push(s.textContent)
          })
        } catch {
          /* frame missing */
        }
      }),
    )
    const sheets = await Promise.all(
      [...cssUrls].map(async (u) => {
        try {
          const r = await fetch(u)
          return r.ok ? await r.text() : ""
        } catch {
          return ""
        }
      }),
    )
    const faces = new Set<string>()
    for (const css of [...sheets, ...inline]) for (const m of css.match(FONT_FACE_RE) ?? []) faces.add(m)
    if (!faces.size) return
    const style = document.createElement("style")
    style.id = "loupe-captured-fonts"
    style.textContent = [...faces].join("\n")
    document.head.appendChild(style)
    try {
      await document.fonts.ready
    } catch {
      /* ignore */
    }
    fontsVersion++
    for (const l of fontListeners) l()
  })()
  return fontsPromise
}

/** Re-render once captured fonts are injected. */
export function useCapturedFonts(): number {
  return useSyncExternalStore(
    (l) => {
      fontListeners.add(l)
      void ensureCapturedFonts()
      return () => fontListeners.delete(l)
    },
    () => fontsVersion,
  )
}

// ── navigation ──────────────────────────────────────────────────────────────

/** Jump to an occurrence: the frame's node (screens first), entered, element flashed. */
export function goToOccurrence(o: Occurrence): boolean {
  const s = useStore.getState()
  const loc = s.locateFrame(o.frame)
  if (!loc) return false
  s.focusNode(loc.node, { el: o.el, enter: true })
  return true
}

/** Center a node (e.g. a board on the Audit page), switching pages when needed. */
export function goToNode(node: string, zoom?: number): void {
  useStore.getState().focusNode(node, zoom ? { zoom } : undefined)
}

/** Frame title + variant labels: "Project board · Default — Desktop · Light · English" */
export function frameLabel(frame: string): string {
  const m = useStore.getState().manifest
  const f = m?.frames.find((x) => x.id === frame)
  if (!m || !f) return frame
  const parts = [m.viewports[f.viewport]?.label ?? f.viewport, m.themes[f.theme]?.label ?? f.theme]
  if (Object.keys(m.locales).length > 1) parts.push(m.locales[f.locale]?.label ?? f.locale)
  return `${f.title} — ${parts.join(" · ")}`
}

/** Compact variant label: "Project board · Default · Desktop/Dark/BG" */
export function frameShort(frame: string): string {
  const m = useStore.getState().manifest
  const f = m?.frames.find((x) => x.id === frame)
  if (!m || !f) return frame
  const v = [m.viewports[f.viewport]?.label ?? f.viewport, m.themes[f.theme]?.label ?? f.theme]
  if (Object.keys(m.locales).length > 1) v.push(f.locale.toUpperCase())
  return `${f.title} · ${v.join("/")}`
}
