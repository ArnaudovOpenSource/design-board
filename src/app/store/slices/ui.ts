/**
 * Board chrome state: right panel tab, collapsed panels and their widths, the left panel's folded
 * sections, chrome theme. Persisted per browser ("loupe:ui").
 */
import type { RightTab, UiSlice } from "../contract"
import type { SliceCreator } from "./_types"

const UI_KEY = "loupe:ui"

/** Panel widths (px): default, drag limits. */
export const PANEL_LIMITS = {
  left: { def: 248, min: 200, max: 420 },
  right: { def: 296, min: 272, max: 480 },
} as const

/** Below these window widths a panel collapses on its own (the saved choice is kept). */
export const NARROW = { right: 1100, left: 760 } as const

interface PersistedUi {
  rightTab?: RightTab
  leftCollapsed?: boolean
  rightCollapsed?: boolean
  leftWidth?: number
  rightWidth?: number
  pagesFolded?: boolean
  layersFolded?: boolean
  uiTheme?: "dark" | "light"
}

function read(): PersistedUi {
  try {
    const raw = localStorage.getItem(UI_KEY)
    return raw ? (JSON.parse(raw) as PersistedUi) : {}
  } catch {
    return {}
  }
}

function write(patch: PersistedUi): void {
  try {
    localStorage.setItem(UI_KEY, JSON.stringify({ ...read(), ...patch }))
  } catch {
    // ignore
  }
}

/** Puts the chrome theme on <html data-ui> (styles.css keys every chrome token off it). */
export function applyUiTheme(theme: "dark" | "light"): void {
  if (typeof document === "undefined") return
  const root = document.documentElement
  root.dataset.ui = theme
  root.style.colorScheme = theme
  const meta = document.querySelector('meta[name="theme-color"]')
  if (meta) meta.setAttribute("content", theme === "dark" ? "#2c2c2c" : "#ffffff")
}

export function clampPanelWidth(side: "left" | "right", px: number): number {
  const l = PANEL_LIMITS[side]
  if (!Number.isFinite(px)) return l.def
  return Math.round(Math.min(l.max, Math.max(l.min, px)))
}

const TABS: RightTab[] = ["design", "tokens", "audit", "comments"]

export const createUiSlice: SliceCreator<UiSlice> = (set, get) => {
  const saved = read()
  const uiTheme = saved.uiTheme === "light" ? "light" : "dark"
  applyUiTheme(uiTheme)
  // panels collapsed by a narrow window (not by the person): reopened when the window widens again
  const auto = { left: false, right: false }
  const wasNarrow: { left: boolean | null; right: boolean | null } = { left: null, right: null }
  return {
    rightTab: saved.rightTab && TABS.includes(saved.rightTab) ? saved.rightTab : "design",
    setRightTab: (rightTab) => {
      if (get().rightTab === rightTab) return
      set({ rightTab })
      write({ rightTab })
    },
    leftCollapsed: !!saved.leftCollapsed,
    rightCollapsed: !!saved.rightCollapsed,
    toggleLeft: () => {
      const leftCollapsed = !get().leftCollapsed
      auto.left = false
      set({ leftCollapsed })
      write({ leftCollapsed })
    },
    toggleRight: () => {
      const rightCollapsed = !get().rightCollapsed
      auto.right = false
      set({ rightCollapsed })
      write({ rightCollapsed })
    },
    leftWidth: clampPanelWidth("left", saved.leftWidth ?? PANEL_LIMITS.left.def),
    rightWidth: clampPanelWidth("right", saved.rightWidth ?? PANEL_LIMITS.right.def),
    setPanelWidth: (side, px, opts) => {
      const w = clampPanelWidth(side, px)
      if (side === "left") {
        if (get().leftWidth !== w) set({ leftWidth: w })
        if (opts?.persist) write({ leftWidth: w })
      } else {
        if (get().rightWidth !== w) set({ rightWidth: w })
        if (opts?.persist) write({ rightWidth: w })
      }
    },
    pagesFolded: !!saved.pagesFolded,
    layersFolded: !!saved.layersFolded,
    toggleFold: (section) => {
      if (section === "pages") {
        const pagesFolded = !get().pagesFolded
        set({ pagesFolded })
        write({ pagesFolded })
      } else {
        const layersFolded = !get().layersFolded
        set({ layersFolded })
        write({ layersFolded })
      }
    },
    fitPanelsToWindow: (width) => {
      const s = get()
      const patch: { leftCollapsed?: boolean; rightCollapsed?: boolean } = {}
      for (const side of ["right", "left"] as const) {
        const key = side === "left" ? "leftCollapsed" : "rightCollapsed"
        const narrow = width < NARROW[side]
        // only on crossing the threshold: a panel opened by hand in a narrow window stays open
        if (narrow === wasNarrow[side]) continue
        wasNarrow[side] = narrow
        if (narrow && !s[key]) {
          patch[key] = true
          auto[side] = true
        } else if (!narrow && s[key] && auto[side]) {
          patch[key] = false
          auto[side] = false
        }
      }
      // not persisted: the saved choice is the person's, the window only overrides it for now
      if (Object.keys(patch).length) set(patch)
    },
    uiTheme,
    setUiTheme: (t) => {
      set({ uiTheme: t })
      applyUiTheme(t)
      write({ uiTheme: t })
    },
  }
}
