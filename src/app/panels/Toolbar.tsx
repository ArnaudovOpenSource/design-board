/**
 * Top bar (44 px): mark + project + page · tools · filters (screens/components pages) · token set ·
 * zoom menu · save state · chrome theme · panel toggles · shortcuts.
 */
import { WorkFilter } from "../designs/work"
import type { ReactNode } from "react"
import {
  ChevronDown,
  CircleHelp,
  Hand,
  Languages,
  MessageCircle,
  Monitor,
  Moon,
  MousePointer2,
  PanelLeft,
  PanelRight,
  Smartphone,
  StickyNote,
  Sun,
  SwatchBook,
  Tablet,
} from "lucide-react"
import { useStore } from "../store"
import type { Tool } from "../store/contract"
import type { TokenSet } from "../../shared/types"
import { setTouched } from "../lib/overrides"
import { fitAll, fitSelection } from "../store/slices/view"
import { useShell } from "../shell/state"
import { zoomBy, zoomTo } from "../shell/keyboard"
import { Chip, ChipGroup, Divider, IconButton, BoardMark, MOD, Menu, MenuItem, MenuLabel, MenuSeparator, Spinner, cx } from "../shell/ui"
import { Boundary } from "../shell/Boundary"
import { PANEL_KEYS } from "../shell/panels"
// collaboration mount points (docs/COLLAB.md): presence avatars + Present, the Compare toggle
import { PresenceBar } from "../collab/PresenceBar"
import { CompareSetsMenuItem, CompareToggle } from "../compare/CompareToggle"
// sharing: the Share button + popover
import { ShareButton } from "../share/ShareButton"

const TOOLS: { id: Tool; label: string; kbd: string; icon: ReactNode }[] = [
  { id: "move", label: "Move", kbd: "V", icon: <MousePointer2 size={16} strokeWidth={1.75} /> },
  { id: "hand", label: "Hand", kbd: "H", icon: <Hand size={16} strokeWidth={1.75} /> },
  { id: "comment", label: "Comment", kbd: "C", icon: <MessageCircle size={16} strokeWidth={1.75} /> },
  { id: "note", label: "Sticky note", kbd: "N", icon: <StickyNote size={16} strokeWidth={1.75} /> },
]

function ToolGroup() {
  const tool = useStore((s) => s.tool)
  const setTool = useStore((s) => s.setTool)
  return (
    <div role="toolbar" aria-label="Tools" className="flex items-center gap-0.5">
      {TOOLS.map((t) => (
        <IconButton key={t.id} label={t.label} kbd={t.kbd} active={tool === t.id} onClick={() => setTool(t.id)}>
          {t.icon}
        </IconButton>
      ))}
    </div>
  )
}

function viewportIcon(width: number) {
  if (width < 600) return <Smartphone size={13} strokeWidth={1.75} />
  if (width < 1100) return <Tablet size={13} strokeWidth={1.75} />
  return <Monitor size={13} strokeWidth={1.75} />
}

function Filters() {
  const manifest = useStore((s) => s.manifest)
  const filters = useStore((s) => s.filters)
  const setFilters = useStore((s) => s.setFilters)
  const kind = useStore((s) => s.manifest?.pages.find((p) => p.id === s.page)?.kind)
  if (!manifest) return null
  const themes = Object.entries(manifest.themes)
  const viewports = Object.entries(manifest.viewports)
  const locales = Object.entries(manifest.locales)
  const toggle = (list: string[], id: string, all: string[]) => {
    const on = list.includes(id)
    if (on && list.length === 1) return list // keep at least one
    const next = on ? list.filter((x) => x !== id) : [...list, id]
    return all.filter((x) => next.includes(x))
  }
  const locale = manifest.locales[filters.locale]
  return (
    <div className="flex shrink-0 items-center gap-2 max-[959px]:hidden">
      {themes.length > 1 && (
        <ChipGroup label="Themes">
          {themes.map(([id, t]) => (
            <Chip
              key={id}
              active={filters.themes.includes(id)}
              data-tip={`${filters.themes.includes(id) ? "Hide" : "Show"} ${t.label} frames`}
              onClick={() => setFilters({ themes: toggle(filters.themes, id, themes.map(([k]) => k)) })}
            >
              {t.colorScheme === "dark" ? <Moon size={12} strokeWidth={1.75} /> : <Sun size={12} strokeWidth={1.75} />}
              <span className="max-[1439px]:hidden">{t.label}</span>
            </Chip>
          ))}
        </ChipGroup>
      )}
      {viewports.length > 1 && (
        <ChipGroup label="Viewports">
          {viewports.map(([id, v]) => (
            <Chip
              key={id}
              active={filters.viewports.includes(id)}
              data-tip={`${filters.viewports.includes(id) ? "Hide" : "Show"} ${v.label ?? id} (${v.width} × ${v.height})`}
              onClick={() => setFilters({ viewports: toggle(filters.viewports, id, viewports.map(([k]) => k)) })}
            >
              {viewportIcon(v.width)}
              <span className="max-[1439px]:hidden">{v.label ?? id}</span>
            </Chip>
          ))}
        </ChipGroup>
      )}
      {kind === "screens" && <WorkFilter />}
      {locales.length > 1 && (
        <Menu
          label="Locale"
          minWidth={180}
          trigger={(p) => (
            <button
              {...p}
              type="button"
              data-tip="Locale"
              className="flex h-7 items-center gap-1.5 rounded-md px-2 text-2xs font-medium text-fg-2 hover:bg-hover hover:text-fg data-[open]:bg-active data-[open]:text-fg"
            >
              <Languages size={13} strokeWidth={1.75} />
              <span className="uppercase tracking-wide">{filters.locale}</span>
              <span className="text-fg-3 max-[1499px]:hidden">{locale?.label}</span>
              <ChevronDown size={12} className="text-fg-3" />
            </button>
          )}
        >
          {(close) => (
            <>
              <MenuLabel>Locale</MenuLabel>
              {locales.map(([id, l]) => (
                <MenuItem
                  key={id}
                  checked={filters.locale === id}
                  hint={l.prefix || "/"}
                  onSelect={() => {
                    setFilters({ locale: id })
                    close()
                  }}
                >
                  {l.label} <span className="opacity-60">· {id}</span>
                </MenuItem>
              ))}
            </>
          )}
        </Menu>
      )}
    </div>
  )
}

/** Changed TOKENS (as the Tokens panel counts them), not per-theme overrides. */
function changedLabel(t: TokenSet): string {
  const { overridden, added } = setTouched(t)
  const n = overridden.length + added.length
  return `${n} changed`
}

function TokenSetPicker() {
  const sets = useStore((s) => s.board.tokenSets)
  const active = useStore((s) => s.activeSet)
  const activate = useStore((s) => s.activateTokenSet)
  const progress = useStore((s) => s.renderProgress)
  const setRightTab = useStore((s) => s.setRightTab)
  const rightCollapsed = useStore((s) => s.rightCollapsed)
  const toggleRight = useStore((s) => s.toggleRight)
  const current = sets.find((t) => t.id === active)
  return (
    <div className="flex items-center gap-1.5">
      {progress?.running && (
        <span className="flex items-center gap-1.5 text-2xs text-fg-3 tabular-nums" data-tip="Re-rendering thumbnails with the token set">
          <Spinner size={12} />
          {progress.done}/{progress.total}
        </span>
      )}
      <Menu
        label="Token set"
        align="end"
        minWidth={240}
        trigger={(p) => (
          <button
            {...p}
            type="button"
            data-tip="Token set applied to every frame"
            className={cx(
              "flex h-7 max-w-[220px] items-center gap-1.5 rounded-md px-2 text-2xs font-medium hover:bg-hover data-[open]:bg-active",
              current ? "text-accent-fg" : "text-fg-2 hover:text-fg",
            )}
          >
            <SwatchBook size={14} strokeWidth={1.75} />
            <span className="truncate max-[1199px]:hidden">{current ? current.name : "Captured tokens"}</span>
            <ChevronDown size={12} className="shrink-0 text-fg-3" />
          </button>
        )}
      >
        {(close) => (
          <>
            <MenuLabel>Token set</MenuLabel>
            <MenuItem
              checked={!current}
              hint="as captured"
              onSelect={() => {
                activate(null)
                close()
              }}
            >
              Captured tokens
            </MenuItem>
            {sets.length > 0 && <MenuSeparator />}
            {sets.map((t) => (
              <MenuItem
                key={t.id}
                checked={t.id === active}
                hint={changedLabel(t)}
                onSelect={() => {
                  activate(t.id)
                  close()
                }}
              >
                {t.name}
              </MenuItem>
            ))}
            <MenuSeparator />
            <MenuItem
              onSelect={() => {
                setRightTab("tokens")
                if (rightCollapsed) toggleRight()
                close()
              }}
            >
              Edit token sets…
            </MenuItem>
            {/* collaboration mount point (docs/COLLAB.md §8): open the sets side by side */}
            <CompareSetsMenuItem close={close} />
          </>
        )}
      </Menu>
    </div>
  )
}

function ZoomMenu() {
  const zoom = useStore((s) => s.camera.zoom)
  const pct = Math.round(zoom * 100)
  return (
    <Menu
      label="Zoom"
      align="end"
      minWidth={220}
      trigger={(p) => (
        <button
          {...p}
          type="button"
          data-tip="Zoom"
          className="flex h-7 items-center gap-1 rounded-md px-2 text-2xs font-medium tabular-nums text-fg-2 hover:bg-hover hover:text-fg data-[open]:bg-active data-[open]:text-fg"
        >
          <span className="min-w-[30px] text-right">{pct < 10 ? (zoom * 100).toFixed(1) : pct}%</span>
          <ChevronDown size={12} className="text-fg-3" />
        </button>
      )}
    >
      {(close) => {
        const run = (fn: () => void) => () => {
          fn()
          close()
        }
        const s = () => useStore.getState()
        return (
          <>
            <MenuItem shortcut={`${MOD}+`} onSelect={run(() => zoomBy(2))}>
              Zoom in
            </MenuItem>
            <MenuItem shortcut={`${MOD}−`} onSelect={run(() => zoomBy(0.5))}>
              Zoom out
            </MenuItem>
            <MenuSeparator />
            <MenuItem shortcut="⇧1" onSelect={run(() => fitAll(s().nodes))}>
              Zoom to fit
            </MenuItem>
            <MenuItem shortcut="⇧2" disabled={!s().selection.length} onSelect={run(() => fitSelection(s().nodes, s().selection))}>
              Zoom to selection
            </MenuItem>
            <MenuSeparator />
            <MenuItem onSelect={run(() => zoomTo(0.5))}>Zoom to 50%</MenuItem>
            <MenuItem shortcut="⇧0" onSelect={run(() => zoomTo(1))}>
              Zoom to 100%
            </MenuItem>
            <MenuItem onSelect={run(() => zoomTo(2))}>Zoom to 200%</MenuItem>
          </>
        )
      }}
    </Menu>
  )
}

function SaveState() {
  const state = useStore((s) => s.saveState)
  const label = state === "saved" ? "All changes saved to board.json" : state === "saving" ? "Saving…" : "Couldn’t save board.json — retrying"
  return (
    <div className="flex h-7 items-center gap-1.5 px-1.5" data-tip={label} role="status" aria-label={label}>
      <span
        className={cx(
          "h-[7px] w-[7px] rounded-full",
          state === "saved" && "bg-ok/70",
          state === "saving" && "bg-accent",
          state === "error" && "bg-danger",
        )}
        style={state === "saving" ? { animation: "lp-pulse 1s ease-in-out infinite" } : undefined}
      />
      {state === "error" && <span className="text-2xs font-medium text-danger">Not saved</span>}
    </div>
  )
}

export function Toolbar() {
  const status = useStore((s) => s.status)
  const project = useStore((s) => s.project)
  const page = useStore((s) => s.manifest?.pages.find((p) => p.id === s.page))
  const uiTheme = useStore((s) => s.uiTheme)
  const setUiTheme = useStore((s) => s.setUiTheme)
  const leftCollapsed = useStore((s) => s.leftCollapsed)
  const rightCollapsed = useStore((s) => s.rightCollapsed)
  const toggleLeft = useStore((s) => s.toggleLeft)
  const toggleRight = useStore((s) => s.toggleRight)
  const setShortcuts = useShell((s) => s.setShortcutsOpen)
  const hasManifest = useStore((s) => !!s.manifest)
  const ready = status === "ready" && hasManifest
  const showFilters = ready && (page?.kind === "screens" || page?.kind === "components" || page?.kind === "changes")

  return (
    <header className="relative z-20 flex h-11 shrink-0 select-none items-center gap-1 border-b border-line bg-panel px-2">
      {/* narrow windows: the project name goes first, then the page title (the left panel shows it) */}
      <div className="flex w-[236px] min-w-0 shrink-0 items-center gap-2 pl-1 max-[1279px]:w-auto max-[1279px]:max-w-[200px] max-[1199px]:pr-1">
        <BoardMark size={20} />
        <div className="flex min-w-0 items-baseline gap-1.5 text-xs max-[1199px]:hidden">
          <span className="truncate font-semibold text-fg max-[1279px]:hidden">{project?.name ?? "Design Board"}</span>
          {page && (
            <>
              <span className="text-fg-3 max-[1279px]:hidden">/</span>
              <span className="truncate text-fg-2">{page.title}</span>
            </>
          )}
        </div>
      </div>
      {ready && (
        <>
          <ToolGroup />
          {showFilters && (
            <>
              <Divider className="mx-2 max-[959px]:hidden" />
              <Filters />
            </>
          )}
        </>
      )}
      <div className="min-w-2 flex-1" />
      {ready && (
        <>
          <Boundary name="Presence" silent>
            <PresenceBar />
          </Boundary>
          <Boundary name="Share" silent>
            <ShareButton />
          </Boundary>
          <TokenSetPicker />
          <Boundary name="Compare toggle" silent>
            <CompareToggle />
          </Boundary>
          <Divider />
          <ZoomMenu />
          <SaveState />
          <Divider />
        </>
      )}
      <IconButton
        label={uiTheme === "dark" ? "Light chrome" : "Dark chrome"}
        onClick={() => setUiTheme(uiTheme === "dark" ? "light" : "dark")}
        size={28}
      >
        {uiTheme === "dark" ? <Sun size={15} strokeWidth={1.75} /> : <Moon size={15} strokeWidth={1.75} />}
      </IconButton>
      <IconButton label={leftCollapsed ? "Show left panel" : "Hide left panel"} kbd={PANEL_KEYS.left} onClick={toggleLeft} size={28} className={leftCollapsed ? "text-fg-3" : undefined}>
        <PanelLeft size={15} strokeWidth={1.75} />
      </IconButton>
      <IconButton label={rightCollapsed ? "Show right panel" : "Hide right panel"} kbd={PANEL_KEYS.right} onClick={toggleRight} size={28} className={rightCollapsed ? "text-fg-3" : undefined}>
        <PanelRight size={15} strokeWidth={1.75} />
      </IconButton>
      <IconButton label="Keyboard shortcuts" kbd="?" onClick={() => setShortcuts(true)} size={28}>
        <CircleHelp size={15} strokeWidth={1.75} />
      </IconButton>
    </header>
  )
}
