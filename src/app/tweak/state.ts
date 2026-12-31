/**
 * Sections bound to a token set (TargetMeta.tokenSet, TokenSet.mirror): their frames render with that
 * set whatever set the viewer has active. This module holds the viewer's own tweak state (never in
 * board.json): which set the Tweak panel edits, which bound sets are flipped to the shipped colours
 * ("before"), the theme tab — and the CSS of a set, memoised per set object.
 */
import { create } from "zustand"
import type { TokenSet } from "../../shared/types"
import { buildOverrideCss } from "../lib/overrides"
import { useStore } from "../store"
import type { Store } from "../store/contract"

export interface TweakState {
  /** set the Tweak panel edits; null = closed */
  panelSet: string | null
  /** the panel was opened by selecting a bound section / frame (it closes again when the selection leaves) */
  panelAuto: boolean
  /** bound sets shown with the shipped colours (before / after), per viewer */
  shipped: Record<string, true>
  /** theme tab of the panel ("" = the first theme) */
  theme: string
  /** a colour picker is being dragged: thumbnails wait for the release */
  dragging: boolean
  /** the panel is folded to its header (Compare opens it folded, so both panes stay visible) */
  folded: boolean
}

export const useTweak = create<TweakState>()(() => ({ panelSet: null, panelAuto: false, shipped: {}, theme: "", dragging: false, folded: false }))

export function openTweak(setId: string, auto = false): void {
  // a deliberate open (a button) unfolds the panel; a selection keeps it as it was
  useTweak.setState(auto ? { panelSet: setId, panelAuto: true } : { panelSet: setId, panelAuto: false, folded: false })
}

export function closeTweak(): void {
  useTweak.setState({ panelSet: null, panelAuto: false })
}

/** Flip a bound set between the experiment and the shipped colours (`on` forces a side). */
export function toggleShipped(setId: string, on?: boolean): void {
  const cur = useTweak.getState().shipped
  const next = on ?? !cur[setId]
  if (!!cur[setId] === next) return
  const copy = { ...cur }
  if (next) copy[setId] = true
  else delete copy[setId]
  useTweak.setState({ shipped: copy })
}

// ── CSS of a set (memoised per set object: an edit makes a new object) ─────────────────────────────

const cssCache = new WeakMap<TokenSet, { tokens: unknown; themes: unknown; css: string }>()

export function setCssOf(set: TokenSet, s: Pick<Store, "tokens" | "manifest">): string {
  const themes = s.manifest?.themes
  const hit = cssCache.get(set)
  if (hit && hit.tokens === s.tokens && hit.themes === themes) return hit.css
  const css = buildOverrideCss(set, s.tokens, themes, Object.keys(s.manifest?.locales ?? {}))
  cssCache.set(set, { tokens: s.tokens, themes, css })
  return css
}

/**
 * The CSS a node bound to `setId` paints with: the set's CSS, "" while the viewer flipped it to the
 * shipped colours (or the set is gone), undefined for an unbound node (it follows the active set).
 */
export function useBoundCss(setId: string | undefined): string | undefined {
  const set = useStore((s) => (setId ? s.board.tokenSets.find((t) => t.id === setId) : undefined))
  const tokens = useStore((s) => s.tokens)
  const manifest = useStore((s) => s.manifest)
  const shipped = useTweak((t) => (setId ? !!t.shipped[setId] : false))
  if (!setId) return undefined
  if (!set || shipped) return ""
  return setCssOf(set, { tokens, manifest })
}
