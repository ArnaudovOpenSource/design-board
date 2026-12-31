/** Left panel (resizable, collapsible — shell/panels.tsx): pages, then the layers tree of the current
 *  page with search. Both sections fold independently (per person). */
import { memo, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode } from "react"
import {
  Blocks,
  BookOpen,
  ChevronRight,
  Component,
  Crop,
  Frame,
  GitCompareArrows,
  GitFork,
  ImageIcon,
  ImageOff,
  Images,
  LayoutPanelTop,
  Globe,
  Kanban,
  ListChecks,
  PenLine,
  MonitorSmartphone,
  Palette,
  PencilRuler,
  Rows3,
  ScanSearch,
  Search,
  Shapes,
  StickyNote,
  X,
} from "lucide-react"
import type { PageKind, PageSpec } from "../../shared/types"
import { useStore, type Store } from "../store"
import { useLayerHover } from "../canvas/live"
import { ancestorsIndex, buildLayerTree, filterTree, type LayerItem, type LayerKind } from "../shell/layers"
import { cx } from "../shell/ui"
import { PanelCollapseButton } from "../shell/panels"
// collaboration mount point (docs/COLLAB.md §4): who is on each page
import { PageAvatars } from "../collab/PageAvatars"
import { useLiveStore } from "../live/store"
import { changedScreens, useChanges } from "../designs/changes"
import { openOf } from "../../shared/picks"
import { workOf } from "../../shared/work"

const PAGE_ICONS: Record<PageKind, ReactNode> = {
  overview: <BookOpen size={14} strokeWidth={1.75} />,
  foundations: <Palette size={14} strokeWidth={1.75} />,
  components: <Component size={14} strokeWidth={1.75} />,
  screens: <MonitorSmartphone size={14} strokeWidth={1.75} />,
  audit: <ScanSearch size={14} strokeWidth={1.75} />,
  references: <Images size={14} strokeWidth={1.75} />,
  proposals: <PencilRuler size={14} strokeWidth={1.75} />,
  live: <Blocks size={14} strokeWidth={1.75} />,
  picks: <ListChecks size={14} strokeWidth={1.75} />,
  drawn: <PenLine size={14} strokeWidth={1.75} />,
  beside: <Globe size={14} strokeWidth={1.75} />,
  work: <Kanban size={14} strokeWidth={1.75} />,
  changes: <GitCompareArrows size={14} strokeWidth={1.75} />,
}

const LAYER_ICONS: Record<LayerKind, ReactNode> = {
  section: <LayoutPanelTop size={13} strokeWidth={1.75} />,
  label: <Rows3 size={13} strokeWidth={1.75} />,
  frame: <Frame size={13} strokeWidth={1.75} />,
  proposal: <GitFork size={13} strokeWidth={1.75} />,
  missing: <ImageOff size={13} strokeWidth={1.75} />,
  clip: <Crop size={13} strokeWidth={1.75} />,
  image: <ImageIcon size={13} strokeWidth={1.75} />,
  native: <Shapes size={13} strokeWidth={1.75} />,
  note: <StickyNote size={13} strokeWidth={1.75} />,
}

/** count + its unit, the same unit the page itself shows (screens: frames of the shown locale) */
function pageCount(p: PageSpec, s: Store): { n: number; unit: string } | null {
  const m = s.manifest
  if (!m) return null
  switch (p.kind) {
    case "screens": {
      const targets = new Set(m.targets.filter((t) => t.page === p.id).map((t) => t.id))
      const locale = m.locales[s.filters.locale]?.label ?? s.filters.locale
      return { n: m.frames.filter((f) => targets.has(f.target) && f.locale === s.filters.locale).length, unit: `frames (${locale})` }
    }
    case "components":
      return s.components ? { n: s.components.components.length, unit: "components" } : null
    case "foundations":
      return s.tokens ? { n: s.tokens.tokens.length, unit: "tokens" } : null
    case "references":
      return { n: m.references.filter((g) => g.page === p.id).reduce((n, g) => n + g.images.length, 0), unit: "images" }
    case "proposals":
      return { n: s.board.proposals.filter((x) => !x.sizes).length, unit: "proposals" }
    case "live": {
      const n = useLiveStore.getState().index?.stories.length
      return n ? { n, unit: "stories" } : null
    }
    case "drawn":
      return { n: s.board.proposals.filter((x) => x.sizes).length, unit: "drawings" }
    case "beside":
      return { n: new Set(m.frames.map((f) => (f.origin?.kind === "reference" ? f.origin.group : null)).filter(Boolean)).size, unit: "pages" }
    case "work":
      return { n: m.targets.filter((t) => workOf(s.board, t.id) === "waiting").length + s.board.proposals.filter((p) => p.sizes && workOf(s.board, `proposal:${p.id}`) === "waiting").length, unit: "waiting for you" }
    case "picks":
      return { n: s.board.picks?.filter((g) => openOf(g).length).length ?? 0, unit: "waiting for your choice" }
    case "changes":
      return { n: changedScreens(m, useChanges.getState()).length, unit: "changed screens" }
    default:
      return null
  }
}

function plural(n: number, unit: string): string {
  return `${n} ${n === 1 ? unit.replace(/s(\s|$)/, "$1") : unit}`
}

/** A foldable section header ("Pages", "Layers"): the chevron and the title fold it. */
function SectionHeader({ title, folded, onToggle, hint, children }: { title: string; folded: boolean; onToggle(): void; hint?: string; children?: ReactNode }) {
  return (
    <div className="flex h-9 shrink-0 items-center gap-1 pl-2 pr-2">
      <button
        type="button"
        aria-expanded={!folded}
        onClick={onToggle}
        data-tip={folded ? `Show ${title.toLowerCase()}` : `Fold ${title.toLowerCase()}`}
        className="group flex h-7 min-w-0 flex-1 items-center gap-1 rounded-md pl-0.5 pr-1.5 text-left hover:bg-hover"
      >
        <span className="flex h-5 w-4 shrink-0 items-center justify-center text-fg-3 group-hover:text-fg">
          <ChevronRight size={11} strokeWidth={2} className={cx("transition-transform duration-100", !folded && "rotate-90")} />
        </span>
        <span className="shrink-0 text-2xs font-semibold text-fg">{title}</span>
        {folded && hint && <span className="ml-1 min-w-0 truncate text-2xs text-fg-3">{hint}</span>}
      </button>
      {children}
    </div>
  )
}

function PageList() {
  const pages = useStore((s) => s.manifest?.pages ?? [])
  const current = useStore((s) => s.page)
  const setPage = useStore((s) => s.setPage)
  const counts = useStore((s) => s.manifest?.pages.map((p) => JSON.stringify(pageCount(p, s))).join("\n"))
  const countList = (counts?.split("\n") ?? []).map((c) => JSON.parse(c) as { n: number; unit: string } | null)
  return (
    <nav aria-label="Pages" className="flex flex-col gap-px px-2 pb-2">
      {pages.map((p, i) => {
        const active = p.id === current
        const count = countList[i]
        // a screens/references page with nothing on it yet: dimmed, with the next step in the tooltip
        const empty = !!count && count.n === 0 && (p.kind === "screens" || p.kind === "references")
        const tip = [p.description, count ? plural(count.n, count.unit) : "", empty ? `Nothing captured here yet: add targets with page: "${p.id}" to the config, then run design-board capture.` : ""].filter(Boolean).join(" · ")
        return (
          <button
            key={p.id}
            type="button"
            aria-current={active ? "page" : undefined}
            onClick={() => setPage(p.id)}
            data-tip={tip}
            className={cx(
              "group flex h-7 items-center gap-2 rounded-md px-2 text-left text-2xs transition-colors duration-100",
              active ? "bg-active font-medium text-fg" : empty ? "text-fg-3 hover:bg-hover hover:text-fg-2" : "text-fg-2 hover:bg-hover hover:text-fg",
            )}
          >
            <span className={cx("shrink-0", active ? "text-fg" : "text-fg-3 group-hover:text-fg-2")}>{PAGE_ICONS[p.kind]}</span>
            <span className="min-w-0 flex-1 truncate">{p.title}</span>
            <PageAvatars page={p.id} />
            {count && count.n > 0 && <span className="shrink-0 text-[10px] text-fg-3 tabular-nums">{count.n}</span>}
          </button>
        )
      })}
    </nav>
  )
}

interface RowProps {
  item: LayerItem
  depth: number
  open: boolean
  selected: boolean
  onToggle(id: string): void
  onClick(item: LayerItem, e: ReactMouseEvent): void
  onDouble(item: LayerItem): void
}

const LayerRow = memo(function LayerRow({ item, depth, open, selected, onToggle, onClick, onDouble }: RowProps) {
  const setHover = useLayerHover((s) => s.setHover)
  const hasKids = item.children.length > 0
  return (
    <div
      role="treeitem"
      aria-level={depth + 1}
      aria-expanded={hasKids ? open : undefined}
      aria-selected={selected}
      tabIndex={-1}
      data-layer={item.id}
      onClick={(e) => onClick(item, e)}
      onDoubleClick={() => onDouble(item)}
      onMouseEnter={() => setHover(item.id)}
      onMouseLeave={() => setHover(null)}
      className={cx(
        "group flex h-7 cursor-default items-center gap-1.5 rounded-md pr-2 text-2xs outline-none",
        selected ? "bg-accent-soft text-fg" : "text-fg-2 hover:bg-hover hover:text-fg",
        "focus-visible:shadow-[inset_0_0_0_1.5px_var(--ui-accent)]",
        item.kind === "section" && "font-medium text-fg",
      )}
      style={{ paddingLeft: 4 + depth * 14 }}
    >
      <button
        type="button"
        tabIndex={-1}
        aria-label={open ? "Collapse" : "Expand"}
        onClick={(e) => {
          e.stopPropagation()
          if (hasKids) onToggle(item.id)
        }}
        className={cx("flex h-5 w-4 shrink-0 items-center justify-center rounded text-fg-3 hover:text-fg", !hasKids && "invisible")}
      >
        <ChevronRight size={11} strokeWidth={2} className={cx("transition-transform duration-100", open && "rotate-90")} />
      </button>
      <span className={cx("shrink-0", selected ? "text-accent-fg" : item.kind === "missing" ? "text-warn" : item.kind === "proposal" ? "text-proposal" : "text-fg-3")}>
        {LAYER_ICONS[item.kind]}
      </span>
      <span className={cx("min-w-0 flex-1 truncate", item.kind === "missing" && "text-fg-3")}>{item.name}</span>
      {item.meta && <span className="max-w-[45%] shrink truncate text-[10px] text-fg-3">{item.meta}</span>}
    </div>
  )
})

function Layers({ folded }: { folded: boolean }) {
  const page = useStore((s) => s.manifest?.pages.find((p) => p.id === s.page))
  const nodes = useStore((s) => s.nodes)
  const manifest = useStore((s) => s.manifest)
  const notes = useStore((s) => s.board.notes)
  const selection = useStore((s) => s.selection)
  const [query, setQuery] = useState("")
  const [searching, setSearching] = useState(false)
  const [open, setOpen] = useState<Record<string, boolean>>({})
  const treeRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  const tree = useMemo(() => buildLayerTree(page, nodes, manifest, { notes }), [page, nodes, manifest, notes])
  const shown = useMemo(() => filterTree(tree, query), [tree, query])
  const ancestors = useMemo(() => ancestorsIndex(tree), [tree])
  const kinds = useMemo(() => {
    const out = new Map<string, LayerKind>()
    const walk = (list: LayerItem[]) => list.forEach((it) => (out.set(it.id, it.kind), walk(it.children)))
    walk(tree)
    return out
  }, [tree])
  const selected = useMemo(() => new Set(selection), [selection])
  /** sections start open, rows and the rest closed */
  const openState = (id: string) => open[id] ?? kinds.get(id) === "section"
  const isOpen = (it: LayerItem) => (query ? true : openState(it.id))

  // reveal a selection made on the canvas: open its ancestors and scroll it into view
  useEffect(() => {
    if (!selection.length) return
    const closed = new Set<string>()
    for (const id of selection) for (const a of ancestors.get(id) ?? []) if (!openState(a)) closed.add(a)
    if (closed.size) setOpen((o) => ({ ...o, ...Object.fromEntries([...closed].map((id) => [id, true])) }))
    const last = selection[selection.length - 1]
    requestAnimationFrame(() => {
      treeRef.current?.querySelector<HTMLElement>(`[data-layer="${CSS.escape(last)}"]`)?.scrollIntoView({ block: "nearest" })
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selection, ancestors])

  const toggle = (id: string) => setOpen((o) => ({ ...o, [id]: !(o[id] ?? kinds.get(id) === "section") }))

  const onClick = (item: LayerItem, e: ReactMouseEvent) => {
    const st = useStore.getState()
    if (e.shiftKey || e.metaKey || e.ctrlKey) {
      st.select([item.id], true)
      return
    }
    st.focusNode(item.id)
  }
  const onDouble = (item: LayerItem) => {
    const st = useStore.getState()
    if (item.kind === "frame" || item.kind === "clip" || item.kind === "proposal") st.focusNode(item.id, { enter: true })
  }

  const rows: { item: LayerItem; depth: number }[] = []
  const walk = (list: LayerItem[], depth: number) => {
    for (const it of list) {
      rows.push({ item: it, depth })
      if (it.children.length && isOpen(it)) walk(it.children, depth + 1)
    }
  }
  walk(shown, 0)

  const onTreeKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(treeRef.current?.querySelectorAll<HTMLElement>("[data-layer]") ?? [])
    const i = items.indexOf(document.activeElement as HTMLElement)
    const at = (j: number) => items[Math.max(0, Math.min(items.length - 1, j))]
    const cur = i >= 0 ? rows[i] : undefined
    if (e.key === "ArrowDown") at(i + 1)?.focus()
    else if (e.key === "ArrowUp") at(i - 1)?.focus()
    else if (e.key === "ArrowRight" && cur?.item.children.length && !isOpen(cur.item)) toggle(cur.item.id)
    else if (e.key === "ArrowLeft" && cur?.item.children.length && isOpen(cur.item)) toggle(cur.item.id)
    else if (e.key === "Enter" && cur) {
      if (e.altKey) onDouble(cur.item)
      else useStore.getState().focusNode(cur.item.id)
    } else return
    e.preventDefault()
    e.stopPropagation()
  }

  return (
    <div className={cx("flex flex-col", folded ? "shrink-0" : "min-h-0 flex-1")}>
      {searching && !folded ? (
        <div className="flex h-9 shrink-0 items-center gap-1 pl-4 pr-2">
          <div className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md bg-panel-2 px-2 shadow-[inset_0_0_0_1px_var(--ui-line-soft)] focus-within:shadow-[inset_0_0_0_1px_var(--ui-accent)]">
            <Search size={12} className="shrink-0 text-fg-3" />
            <input
              ref={inputRef}
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  setQuery("")
                  setSearching(false)
                  e.stopPropagation()
                }
              }}
              placeholder="Find layer…"
              aria-label="Find layer"
              className="h-full min-w-0 flex-1 bg-transparent text-2xs text-fg outline-none placeholder:text-fg-3"
            />
            <button
              type="button"
              aria-label="Close search"
              onClick={() => {
                setQuery("")
                setSearching(false)
              }}
              className="text-fg-3 hover:text-fg"
            >
              <X size={12} />
            </button>
          </div>
        </div>
      ) : (
        <SectionHeader title="Layers" folded={folded} onToggle={() => useStore.getState().toggleFold("layers")}>
          {!folded && (
            <button
              type="button"
              data-tip="Find layer"
              aria-label="Find layer"
              onClick={() => setSearching(true)}
              className="flex h-6 w-6 items-center justify-center rounded-md text-fg-3 hover:bg-hover hover:text-fg"
            >
              <Search size={13} strokeWidth={1.75} />
            </button>
          )}
        </SectionHeader>
      )}
      {!folded && (
      <div ref={treeRef} role="tree" aria-label="Layers" onKeyDown={onTreeKey} className="lp-scroll min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {rows.length === 0 ? (
          <div className="px-2 py-6 text-center text-2xs text-fg-3">{query ? "No layers match" : "This page is empty"}</div>
        ) : (
          rows.map(({ item, depth }) => (
            <LayerRow
              key={item.id}
              item={item}
              depth={depth}
              open={isOpen(item)}
              selected={selected.has(item.id)}
              onToggle={toggle}
              onClick={onClick}
              onDouble={onDouble}
            />
          ))
        )}
      </div>
      )}
    </div>
  )
}

export function LeftPanel() {
  const status = useStore((s) => s.status)
  const ready = useStore((s) => s.status === "ready" && !!s.manifest)
  const pagesFolded = useStore((s) => s.pagesFolded)
  const layersFolded = useStore((s) => s.layersFolded)
  const pageTitle = useStore((s) => s.manifest?.pages.find((p) => p.id === s.page)?.title)
  return (
    <aside aria-label="Pages and layers" className="relative z-10 flex h-full w-full min-w-0 shrink-0 select-none flex-col border-r border-line bg-panel">
      <SectionHeader title="Pages" folded={pagesFolded} onToggle={() => useStore.getState().toggleFold("pages")} hint={pageTitle}>
        <PanelCollapseButton side="left" />
      </SectionHeader>
      {ready ? (
        <>
          {!pagesFolded && (
            <div className={cx("lp-scroll overflow-y-auto", layersFolded ? "min-h-0" : "max-h-[42%] shrink-0")}>
              <PageList />
            </div>
          )}
          <div className="h-px shrink-0 bg-line" />
          <Layers folded={layersFolded} />
        </>
      ) : status === "loading" ? (
        <div className="space-y-1.5 px-4 py-2" aria-hidden>
          {[72, 56, 88, 64, 48].map((w, i) => (
            <div key={i} className="h-3 rounded bg-hover" style={{ width: `${w}%`, animation: "lp-pulse 1.4s ease-in-out infinite" }} />
          ))}
        </div>
      ) : (
        <div className="px-4 py-2 text-2xs text-fg-3">{status === "error" ? "Board not loaded" : "No pages until the first capture"}</div>
      )}
    </aside>
  )
}
