/**
 * The Compare view's state (docs/COLLAB.md §8): which token set each pane shows. Per person, never in
 * board.json: localStorage "loupe:compare:<project>" keeps the last panes and whether compare was open,
 * so a reload or Shift+C brings the same comparison back.
 *   - only pages whose content is frames (screens, components, proposals) can be compared — a token set
 *     changes frames, not the generated boards; switching to another page closes compare
 *   - a pane whose set was deleted (by anyone) falls back to the captured tokens
 *   - entering a frame (Inspect, an audit "show me", a deep link) needs the canvas: compare closes
 *   - closing hands the panes' camera to the canvas (compare/sync.ts), so the view does not jump
 */
import { nodeId } from "../../../shared/ids"
import { boundsOf, fitCamera, getCanvas, onCanvasReady, registerCanvas } from "../../canvas/controller"
import { handOffCamera, isCompareController } from "../../compare/sync"
import { useShell } from "../../shell/state"
import type { CompareSlice, ComparePane, Store } from "../contract"
import type { SliceCreator } from "./_types"

const PANE_IDS = ["a", "b", "c"] as const
export const MAX_PANES = 3
export const MIN_PANES = 2
/** Page kinds whose content is frames — the only ones a token set changes. */
export const COMPARE_PAGE_KINDS: ReadonlySet<string> = new Set(["screens", "components", "proposals"])

const STORAGE_KEY = "loupe:compare:"

interface Persisted {
  open: boolean
  panes: (string | null)[]
}

function readPersisted(project: string | undefined): Persisted | null {
  if (!project) return null
  try {
    const raw = localStorage.getItem(STORAGE_KEY + project)
    if (!raw) return null
    const v = JSON.parse(raw) as Partial<Persisted>
    const panes = Array.isArray(v.panes) ? v.panes.map((x) => (typeof x === "string" ? x : null)) : []
    return { open: v.open === true, panes }
  } catch {
    return null
  }
}

function writePersisted(project: string | undefined, v: Persisted): void {
  if (!project) return
  try {
    localStorage.setItem(STORAGE_KEY + project, JSON.stringify(v))
  } catch {
    // private mode / quota: the comparison lasts for this session
  }
}

function panesOf(sets: readonly (string | null)[]): ComparePane[] {
  return sets.slice(0, MAX_PANES).map((setId, i) => ({ id: PANE_IDS[i], setId }))
}

/** Can this page be compared (is its content frames)? */
export function comparablePage(s: Pick<Store, "manifest" | "page">, page: string = s.page): boolean {
  const kind = s.manifest?.pages.find((p) => p.id === page)?.kind
  return !!kind && COMPARE_PAGE_KINDS.has(kind)
}

/** Sets, most recently edited first. */
function byRecent(s: Store) {
  return [...s.board.tokenSets].sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""))
}

/** Captured | my active set — or, with two or more sets, Captured | Set A | Set B (my active set first,
 *  then the most recently edited other set). Without any set: Captured | Captured (a pane's menu makes one). */
export function defaultPanes(s: Store): (string | null)[] {
  const recent = byRecent(s)
  const first = s.activeSet && s.board.tokenSets.some((t) => t.id === s.activeSet) ? s.activeSet : (recent[0]?.id ?? null)
  if (!first) return [null, null]
  // a set named like the first one (two "Mira's set"s) would give two panes nobody can tell apart
  const firstName = s.board.tokenSets.find((t) => t.id === first)?.name.trim().toLowerCase()
  const second = (recent.find((t) => t.id !== first && t.name.trim().toLowerCase() !== firstName) ?? recent.find((t) => t.id !== first))?.id
  return second ? [null, first, second] : [null, first]
}

function toast(text: string): void {
  useShell.getState().toast(text)
}

export const createCompareSlice: SliceCreator<CompareSlice> = (set, get, api) => {
  const persist = () => {
    const s = get()
    const cv = s.compareView
    const panes = cv ? cv.panes.map((p) => p.setId) : (readPersisted(s.project?.name)?.panes ?? [])
    writePersisted(s.project?.name, { open: !!cv, panes })
  }

  const validSet = (id: string | null | undefined): string | null => (id && get().board.tokenSets.some((t) => t.id === id) ? id : null)

  /** The panes this person compared last, when they still make sense. */
  const remembered = (): (string | null)[] | null => {
    const p = readPersisted(get().project?.name)
    if (!p || p.panes.length < MIN_PANES) return null
    const list = p.panes.slice(0, MAX_PANES)
    // its sets are gone, or it compared nothing while sets exist now: start from the defaults
    if (list.some((id) => id !== null && !validSet(id))) return null
    if (!list.some((id) => id !== null) && get().board.tokenSets.length) return null
    return list
  }

  const setPanes = (panes: ComparePane[]) => {
    set({ compareView: { panes } })
    persist()
  }

  api.subscribe((s, prev) => {
    // a loaded board: reopen the comparison this person had open
    if (s.status === "ready" && prev.status !== "ready") {
      const p = readPersisted(s.project?.name)
      if (p?.open && !s.compareView && comparablePage(s)) get().openCompare(remembered() ?? undefined)
      return
    }
    const cv = s.compareView
    if (!cv) return
    // a page that is not frames: compare closes (the remembered panes stay for next time)
    if (s.page !== prev.page && !comparablePage(s)) {
      get().closeCompare()
      const title = s.manifest?.pages.find((p) => p.id === s.page)?.title ?? "This page"
      toast(`Compare closed — ${title} has no screens to compare`)
      return
    }
    // entering a frame needs the canvas (Inspect, an audit "show me", a deep link)
    if (s.entered && !prev.entered) {
      get().closeCompare()
      return
    }
    // a set deleted by anyone: its pane shows the captured tokens
    if (s.board.tokenSets !== prev.board.tokenSets) {
      const gone = (id: string | null) => !!id && !s.board.tokenSets.some((t) => t.id === id)
      if (cv.panes.some((p) => gone(p.setId))) setPanes(cv.panes.map((p) => (gone(p.setId) ? { ...p, setId: null } : p)))
    }
  })

  return {
    compareView: null,

    openCompare: (sets) => {
      const s = get()
      if (!comparablePage(s)) {
        toast("Compare works on pages with screens — open a Screens, Components or Proposals page")
        return
      }
      const list = sets && sets.length >= MIN_PANES ? sets.map(validSet) : (remembered() ?? defaultPanes(s))
      if (s.entered) s.enter(null)
      setPanes(panesOf(list))
    },

    closeCompare: () => {
      const s = get()
      if (!s.compareView) return
      const ctl = getCanvas()
      if (isCompareController(ctl)) {
        // the canvas that replaces the panes opens on the same world rect; camera work queued from now
        // on (focusNode, a fit) waits for that canvas instead of moving the panes on their way out
        const camera = handOffCamera(ctl, s.page)
        registerCanvas(null)
        if (camera) s.setCamera(camera)
      }
      set({ compareView: null })
      persist()
    },

    setComparePane: (index, setId) => {
      const cv = get().compareView
      if (!cv || !cv.panes[index] || cv.panes[index].setId === setId) return
      setPanes(cv.panes.map((p, i) => (i === index ? { ...p, setId: validSet(setId) } : p)))
    },

    addComparePane: (setId) => {
      const s = get()
      const cv = s.compareView
      if (!cv || cv.panes.length >= MAX_PANES) return
      // by default the next set not shown yet (most recently edited first)
      const shown = new Set(cv.panes.map((p) => p.setId))
      const next = setId !== undefined ? validSet(setId) : (byRecent(s).find((t) => !shown.has(t.id))?.id ?? null)
      setPanes(panesOf([...cv.panes.map((p) => p.setId), next]))
    },

    removeComparePane: (index) => {
      const cv = get().compareView
      if (!cv || cv.panes.length <= MIN_PANES || !cv.panes[index]) return
      setPanes(panesOf(cv.panes.filter((_, i) => i !== index).map((p) => p.setId)))
    },

    compareProposal: (proposalId) => {
      const s = get()
      const page = s.manifest?.pages.find((p) => p.kind === "proposals")
      if (!page || !s.board.proposals.some((p) => p.id === proposalId)) return
      // the pair already sits side by side on the Proposals page: frame both on the canvas
      if (s.compareView) get().closeCompare()
      const switched = get().page !== page.id
      if (switched) get().setPage(page.id)
      const ids = new Set([`source:${proposalId}`, nodeId.proposal(proposalId)])
      const pair = get().nodes.filter((n) => ids.has(n.id))
      if (!pair.length) return
      get().select(pair.map((n) => n.id))
      onCanvasReady(() => {
        const ctl = getCanvas()
        const b = boundsOf(pair)
        if (!ctl || !b) return
        void ctl.setViewport(fitCamera(b, ctl.size(), { padding: 72, maxZoom: 1 }), { duration: switched ? 0 : 300 })
      })
    },
  }
}
