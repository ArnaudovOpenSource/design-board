/**
 * Live components, shared by the server (proxy, thumbnail renderer) and the board app: ids, URLs and
 * the in-page measuring of a story. Isomorphic (no Node APIs); `measureStory` runs inside the story
 * document (Playwright page.evaluate or the board's same-origin iframe), so it is self-contained.
 */
import type { LiveArgValue, LiveFit, LiveStory } from "./types"
import { LIVE_URL } from "./types"

/** Node id of the live frame laid out for `slot` (a story id) at viewport × theme. */
export function liveNodeId(slot: string, viewport: string, theme: string): string {
  return `live:${slot}:${viewport}:${theme}`
}

/** Frame id of a live frame: the theme and locale stay the last two `--` parts, so token-set CSS scoped
 *  by `html[data-loupe-frame$="--dark--en"]` applies to live frames as it does to captured ones. */
export function liveFrameId(slot: string, viewport: string, theme: string, locale: string): string {
  return `live~${slot}--${viewport}--${theme}--${locale}`
}

export function isLiveFrameId(id: string): boolean {
  return id.startsWith("live~")
}

/** "<story>|<viewport>|<locale>" — the key of a measured size (theme rarely changes it). */
export function liveSizeKey(story: string, viewport: string, locale: string): string {
  return `${story}|${viewport}|${locale}`
}

/** Storybook only accepts [A-Za-z0-9 _-] in URL globals and args. */
const URL_SAFE = /^[A-Za-z0-9 _-]+$/

/** The `globals=` URL value: theme, locale, motion and the alternatives (`alts.Name:alt`). */
export function liveGlobalsParam(g: { theme: string; locale: string; motion?: "on" | "off"; alts?: Record<string, string> }): string {
  const parts = [`theme:${g.theme}`, `locale:${g.locale}`]
  if (g.motion) parts.push(`motion:${g.motion}`)
  for (const [k, v] of Object.entries(g.alts ?? {}).sort()) if (URL_SAFE.test(k) && URL_SAFE.test(v) && v !== "current") parts.push(`alts.${k}:${v}`)
  return parts.join(";")
}

/** The proxied story document. */
export function liveStoryUrl(story: string, g: { theme: string; locale: string; motion?: "on" | "off"; alts?: Record<string, string> }, base = LIVE_URL): string {
  return `${base}iframe.html?id=${encodeURIComponent(story)}&viewMode=story&globals=${encodeURIComponent(liveGlobalsParam(g)).replace(/%3A/g, ":").replace(/%3B/g, ";")}`
}

/** Effective alternatives of a frame: board-wide, then the frame's own; "current" entries are dropped. */
export function mergeAlts(...layers: (Record<string, string> | undefined)[]): Record<string, string> {
  const out: Record<string, string> = {}
  for (const l of layers) for (const [k, v] of Object.entries(l ?? {})) out[k] = v
  for (const [k, v] of Object.entries(out)) if (v === "current") delete out[k]
  return out
}

/** Stable JSON of a small record (sorted keys) — cache keys. */
export function stableRecord(r: Record<string, string | LiveArgValue> | undefined): string {
  if (!r) return "{}"
  return JSON.stringify(Object.keys(r).sort().map((k) => [k, r[k]]))
}

/** Viewports a story is shown at: its pinned one; unpinned screens at desktop and mobile; anything
 *  else at the desktop width (the width Storybook shows it at). */
export function storyViewports(s: LiveStory, available: string[]): string[] {
  const desk = available.includes("desktop") ? "desktop" : available[0]
  if (s.viewport && available.includes(s.viewport)) return [s.viewport]
  if (s.title.startsWith("Screens/") || s.layout === "fullscreen") {
    const both = ["desktop", "mobile"].filter((v) => available.includes(v))
    return both.length ? both : [desk]
  }
  return [desk]
}

/**
 * Measures the rendered story in its document. Self-contained: it is serialized into Playwright pages.
 *  - fullscreen layout (screens): the full page, `vw × scrollHeight`
 *  - something visible outside the story root (a dialog, sheet or popover portal): the viewport
 *  - else the union of the story root's top-level boxes (what the workbench reports as natural size)
 */
export function measureStory(target?: { doc: Document; win: Window } | null): { fit: LiveFit; x: number; y: number; w: number; h: number; vw: number; vh: number } {
  const doc = target ? target.doc : document
  const window_ = target ? target.win : window
  const vw = window_.innerWidth
  const vh = window_.innerHeight
  const body = doc.body
  const root = doc.getElementById("storybook-root")
  if (!body || !root) return { fit: "v", x: 0, y: 0, w: vw, h: vh, vw, vh }
  if (body.classList.contains("sb-main-fullscreen")) {
    return { fit: "f", x: 0, y: 0, w: vw, h: Math.max(vh, doc.documentElement.scrollHeight), vw, vh }
  }
  const skip = (el: Element) =>
    el === root ||
    /^(SCRIPT|STYLE|LINK|TEMPLATE|NOSCRIPT)$/.test(el.tagName) ||
    el.id === "storybook-docs" ||
    el.id === "loupe-inspect-shield" ||
    el.hasAttribute("data-loupe-editor") ||
    /\bsb-(preparing-story|preparing-docs|nopreview|errordisplay|wrapper)\b/.test(el.className && typeof el.className === "string" ? el.className : "")
  for (const el of Array.from(body.children)) {
    if (skip(el)) continue
    const r = el.getBoundingClientRect()
    const cs = window_.getComputedStyle(el)
    if (r.width > 1 && r.height > 1 && cs.visibility !== "hidden" && cs.display !== "none") return { fit: "v", x: 0, y: 0, w: vw, h: vh, vw, vh }
    // a portal wrapper with a fixed child (Radix): look one level down
    for (const c of Array.from(el.children)) {
      const cr = c.getBoundingClientRect()
      if (cr.width > 1 && cr.height > 1 && window_.getComputedStyle(c).visibility !== "hidden") return { fit: "v", x: 0, y: 0, w: vw, h: vh, vw, vh }
    }
  }
  let l = Infinity
  let t = Infinity
  let r = -Infinity
  let b = -Infinity
  for (const el of Array.from(root.children)) {
    if (/^(SCRIPT|STYLE|TEMPLATE)$/.test(el.tagName)) continue
    const box = el.getBoundingClientRect()
    if (box.width === 0 || box.height === 0) continue
    l = Math.min(l, box.left)
    t = Math.min(t, box.top)
    r = Math.max(r, box.right)
    b = Math.max(b, box.bottom)
  }
  if (!Number.isFinite(l)) return { fit: "c", x: 0, y: 0, w: 0, h: 0, vw, vh }
  const sx = window_.scrollX
  const sy = window_.scrollY
  const x = Math.max(0, Math.floor(l + sx))
  const y = Math.max(0, Math.floor(t + sy))
  return { fit: "c", x, y, w: Math.ceil(r + sx) - x, h: Math.ceil(b + sy) - y, vw, vh }
}

/** Smallest box a live frame is drawn at (a story that renders nothing visible). */
export const LIVE_MIN = { w: 240, h: 64 }
/** Tallest full-page live frame. */
export const LIVE_MAX_H = 8000
