/**
 * The Compare view (docs/COLLAB.md §8): replaces the canvas (App.tsx CanvasArea) while `compareView` is
 * set — 2–3 panes of the current page side by side, one token set each (Captured | Set A | Set B).
 *   - every pane is the board canvas in pane mode (canvas/Canvas.tsx) in its own ReactFlowProvider, over
 *     the same laid-out nodes; PaneContext gives its node views the pane's set (live CSS, re-renders);
 *   - one camera (compare/sync.ts): the panes are equal in size, a move in any pane moves all of them in
 *     the same frame; the canvas controller is a composite while comparing;
 *   - one selection (the store's), outlined in every pane, and the hovered node outlined everywhere;
 *   - a header strip per pane: its set picker, render progress, "open in canvas with this set", × to
 *     remove (min 2); the last pane adds + (max 3) and "Exit compare";
 *   - opening keeps what you were looking at (the selection, else the canvas's view) in every pane.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { ReactFlowProvider } from "@xyflow/react"
import { ChevronDown, Maximize2, Pencil, Plus, SwatchBook, X } from "lucide-react"
import type { Camera, TokenSet } from "../../shared/types"
import { useStore } from "../store"
import { MAX_PANES, MIN_PANES } from "../store/slices/compare"
import { Canvas } from "../canvas/Canvas"
import { LIVE_BUDGET } from "../canvas/live"
import { boundsOf, getCanvas } from "../canvas/controller"
import { buildOverrideCss, setTouched } from "../lib/overrides"
import { Divider, IconButton, Menu, MenuItem, MenuLabel, MenuSeparator, Spinner, cx } from "../shell/ui"
import { PaneContext, type PaneInfo } from "./pane"
import { PaneSync, cameraShowing, isCompareController, visibleRect } from "./sync"
import { startCompareRenders, useCompareRenders } from "./renders"
import { openInCanvas } from "./actions"
import "./compare.css"

/** Height of a pane's header strip (px): the canvas below it is the pane's size. */
const HEADER_H = 32
const CAPTURED = "Captured tokens"
/** Store camera updates while the panes move (toolbar zoom, presence): at most this often. */
const CAMERA_MS = 100

/** Every pane gets the same share of the live-iframe budget (a frame is live in all panes or none). */
function budgetFor(panes: number): number {
  return Math.max(2, Math.ceil(LIVE_BUDGET / Math.max(1, panes)))
}

function changedCount(t: TokenSet): number {
  const { overridden, added } = setTouched(t)
  return overridden.length + added.length
}

/** Below this the panes show specks: nobody can tell two palettes apart (about 7 % is where they do). */
const MIN_OPEN_ZOOM = 0.1

/** The camera the panes open on: the selection when there is one (what I want to compare), else the
 *  world rect the canvas showed — unless that is a far overview (a page fitted at 1–4 %): then the
 *  section nearest the middle of the view, its top-left corner, at a zoom where colours are readable. */
function openingCamera(full: { w: number; h: number }, panes: number): Camera {
  const s = useStore.getState()
  const pane = { w: Math.max(1, full.w / panes), h: Math.max(1, full.h - HEADER_H) }
  const ids = new Set(s.selection)
  const sel = ids.size ? s.nodes.filter((n) => ids.has(n.id)) : []
  const b = boundsOf(sel)
  if (b) return cameraShowing(b, pane, 40, 1)
  const view = visibleRect(s.camera, full)
  const cam = cameraShowing(view, pane)
  if (cam.zoom >= MIN_OPEN_ZOOM) return cam
  const cx = view.x + view.w / 2
  const cy = view.y + view.h / 2
  const dist = (r: { x: number; y: number; w: number; h: number }) => Math.hypot(Math.max(r.x - cx, 0, cx - r.x - r.w), Math.max(r.y - cy, 0, cy - r.y - r.h))
  const pick = (kind: string) =>
    s.nodes
      .filter((n) => n.kind === kind && n.w > 0 && n.h > 0)
      .sort((a, c) => dist(a) - dist(c))[0]
  const target = pick("section") ?? pick("frame")
  if (!target) return cam
  const pad = 40
  const zoom = Math.min(1, Math.max(MIN_OPEN_ZOOM, (pane.w - 2 * pad) / target.w, Math.min((pane.w - 2 * pad) / target.w, (pane.h - 2 * pad) / target.h)))
  // the whole section when it fits at that zoom (centred), else its top-left corner
  const fitsW = target.w * zoom <= pane.w - 2 * pad
  const fitsH = target.h * zoom <= pane.h - 2 * pad
  const x = fitsW ? pane.w / 2 - (target.x + target.w / 2) * zoom : pad - target.x * zoom
  const y = fitsH ? pane.h / 2 - (target.y + target.h / 2) * zoom : pad - target.y * zoom
  return { x, y, zoom }
}

export function CompareView() {
  const panes = useStore((s) => s.compareView?.panes)
  const sets = useStore((s) => s.board.tokenSets)
  const tokens = useStore((s) => s.tokens)
  const themes = useStore((s) => s.manifest?.themes)
  const locales = useStore((s) => s.manifest?.locales)
  const rootRef = useRef<HTMLDivElement>(null)
  const [sync, setSync] = useState<PaneSync | null>(null)
  const count = panes?.length ?? 0

  // measure first: the panes open on a camera computed for their real size
  useLayoutEffect(() => {
    const el = rootRef.current
    if (!el || sync) return
    const full = () => ({ w: el.clientWidth, h: el.clientHeight })
    setSync(new PaneSync(openingCamera(full(), Math.max(MIN_PANES, count)), full))
  }, [sync, count])

  // the composite controller goes when the view goes
  useEffect(() => () => sync?.dispose(), [sync])

  // the store camera follows the panes (toolbar zoom %, presence, the camera saved for the page)
  useEffect(() => {
    if (!sync) return
    let timer: ReturnType<typeof setTimeout> | undefined
    let last = 0
    const push = () => {
      timer = undefined
      last = performance.now()
      useStore.getState().setCamera(sync.camera)
    }
    sync.onCamera(() => {
      if (timer) return
      timer = setTimeout(push, Math.max(0, CAMERA_MS - (performance.now() - last)))
    })
    // the camera the panes opened on (fit to the selection) is news too: the toolbar's zoom % shows it
    push()
    return () => {
      sync.onCamera(null)
      clearTimeout(timer)
    }
  }, [sync])

  // re-renders of the frames under each pane's set
  useEffect(() => startCompareRenders(), [])

  // a pane added or removed: every pane changes width — keep the world point in the middle in the middle
  const prevCount = useRef(count)
  useLayoutEffect(() => {
    const before = prevCount.current
    prevCount.current = count
    const el = rootRef.current
    const ctl = getCanvas()
    if (!el || before === count || !isCompareController(ctl) || !before || !count) return
    const dx = (el.clientWidth / count - el.clientWidth / before) / 2
    const cam = ctl.getViewport()
    void ctl.setViewport({ x: cam.x + dx, y: cam.y, zoom: cam.zoom })
  }, [count])

  // pane infos: stable objects while nothing a pane shows changed (node views re-render on identity)
  const infoCache = useRef(new Map<string, PaneInfo>())
  const infos = useMemo(() => {
    const out: PaneInfo[] = []
    const localeIds = Object.keys(locales ?? {})
    const budget = budgetFor(panes?.length ?? 0)
    for (const [index, p] of (panes ?? []).entries()) {
      const set = p.setId ? sets.find((t) => t.id === p.setId) : undefined
      const overrideCss = set ? buildOverrideCss(set, tokens, themes, localeIds) : ""
      const label = set?.name ?? CAPTURED
      const prev = infoCache.current.get(p.id)
      const info =
        prev && prev.index === index && prev.setId === (set ? p.setId : null) && prev.overrideCss === overrideCss && prev.liveBudget === budget && prev.label === label
          ? prev
          : { id: p.id, index, setId: set ? p.setId : null, overrideCss, liveBudget: budget, label }
      infoCache.current.set(p.id, info)
      out.push(info)
    }
    return out
  }, [panes, sets, tokens, themes, locales])

  if (!panes) return null
  return (
    <div ref={rootRef} className="lp-cmp" style={{ gridTemplateColumns: `repeat(${panes.length}, minmax(0, 1fr))` }} aria-label="Compare token sets">
      {sync &&
        infos.map((info) => (
          <section key={info.id} className="lp-cmp-pane" aria-label={`Pane: ${info.label}`}>
            <PaneHeader info={info} count={panes.length} last={info.index === panes.length - 1} />
            <div className="lp-cmp-body">
              <ReactFlowProvider>
                <PaneContext.Provider value={info}>
                  <Canvas pane={{ sync, index: info.index, initialViewport: sync.camera }} />
                </PaneContext.Provider>
              </ReactFlowProvider>
            </div>
          </section>
        ))}
    </div>
  )
}

// ── pane header ──────────────────────────────────────────────────────────────────────────────────

function openTokensPanel(): void {
  const s = useStore.getState()
  s.setRightTab("tokens")
  if (s.rightCollapsed) s.toggleRight()
}

function PaneHeader({ info, count, last }: { info: PaneInfo; count: number; last: boolean }) {
  const sets = useStore((s) => s.board.tokenSets)
  const activeSet = useStore((s) => s.activeSet)
  const progress = useCompareRenders((s) => s.progress[info.setId ?? ""])
  const set = info.setId ? sets.find((t) => t.id === info.setId) : undefined
  const s = useStore.getState

  const choose = (id: string | null) => s().setComparePane(info.index, id)
  // a new set starts from what this pane shows; the Tokens panel edits it (it becomes my active set)
  const newSet = () => {
    const name = set ? `${set.name} copy` : `Experiment ${sets.length + 1}`
    const id = s().createTokenSet(name, set?.id ?? null)
    s().setComparePane(info.index, id)
    s().activateTokenSet(id)
    openTokensPanel()
  }
  const edit = () => {
    if (!set) return
    s().activateTokenSet(set.id)
    openTokensPanel()
  }
  const editing = !!set && set.id === activeSet

  return (
    <div className="lp-cmp-head" style={{ height: HEADER_H }}>
      <Menu
        label="Token set of this pane"
        minWidth={248}
        trigger={(p) => (
          <button
            {...p}
            type="button"
            data-tip={set ? `This pane shows “${set.name}” · ${changedCount(set)} changed tokens` : "This pane shows the captured tokens"}
            className={cx(
              "flex h-6 min-w-[88px] max-w-full shrink items-center gap-1.5 rounded-md px-2 text-2xs font-medium hover:bg-hover data-[open]:bg-active",
              set ? "text-accent-fg" : "text-fg-2 hover:text-fg",
            )}
          >
            <SwatchBook size={13} strokeWidth={1.75} className="shrink-0" />
            <span className="truncate">{info.label}</span>
            <ChevronDown size={12} className="shrink-0 text-fg-3" />
          </button>
        )}
      >
        {(close) => (
          <>
            <MenuLabel>Token set in this pane</MenuLabel>
            <MenuItem
              checked={!set}
              hint="as captured"
              onSelect={() => {
                choose(null)
                close()
              }}
            >
              {CAPTURED}
            </MenuItem>
            {sets.length > 0 && <MenuSeparator />}
            {sets.map((t) => (
              <MenuItem
                key={t.id}
                checked={t.id === info.setId}
                hint={`${changedCount(t)} changed`}
                onSelect={() => {
                  choose(t.id)
                  close()
                }}
              >
                {t.name}
              </MenuItem>
            ))}
            <MenuSeparator />
            <MenuItem
              icon={<Plus size={13} strokeWidth={1.75} />}
              onSelect={() => {
                close()
                newSet()
              }}
            >
              {set ? "New set from this one" : "New token set"}
            </MenuItem>
            {set && (
              <MenuItem
                icon={<Pencil size={12} strokeWidth={1.75} />}
                onSelect={() => {
                  close()
                  edit()
                }}
              >
                Edit in the Tokens panel
              </MenuItem>
            )}
          </>
        )}
      </Menu>
      {editing && (
        <span className="lp-cmp-editing" data-tip="The Tokens panel edits this set — changes show here live">
          <Pencil size={10} strokeWidth={2} />
          Editing
        </span>
      )}
      {!set && sets.length === 0 && info.index > 0 && (
        <button type="button" className="lp-cmp-cta" onClick={newSet} data-tip="Make a token set and tune it in the Tokens panel">
          <Plus size={12} strokeWidth={2} />
          Create a token set
        </button>
      )}
      {progress?.running && (
        <span className="flex shrink-0 items-center gap-1.5 text-2xs tabular-nums text-fg-3" data-tip={`Re-rendering frames with ${info.label} (visible first) · ${progress.done}/${progress.total}`}>
          <Spinner size={11} />
          <span className="lp-cmp-roomy">
            {progress.done}/{progress.total}
          </span>
        </span>
      )}
      {!progress?.running && !!progress?.failed && (
        <span className="shrink-0 text-2xs text-danger" data-tip="Some frames could not be re-rendered: they show the capture thumbnail">
          {progress.failed} failed
        </span>
      )}
      <div className="lp-cmp-grow" />
      <IconButton
        size={24}
        className="lp-cmp-roomy"
        label={`Open in canvas with ${info.label} (double-click a frame to inspect it)`}
        onClick={() => openInCanvas(null, info.setId)}
      >
        <Maximize2 size={12} strokeWidth={1.75} />
      </IconButton>
      {count > MIN_PANES && (
        <IconButton size={24} label="Remove this pane" onClick={() => s().removeComparePane(info.index)}>
          <X size={13} strokeWidth={1.75} />
        </IconButton>
      )}
      {last && (
        <>
          {count < MAX_PANES && (
            <IconButton size={24} label="Add a pane" onClick={() => s().addComparePane()}>
              <Plus size={14} strokeWidth={1.75} />
            </IconButton>
          )}
          <Divider className="mx-1" />
          <button type="button" className="lp-cmp-exit" data-tip="Close the Compare view" data-tip-kbd="⇧C" onClick={() => s().closeCompare()}>
            Exit<span className="lp-cmp-roomy"> compare</span>
          </button>
        </>
      )}
    </div>
  )
}
