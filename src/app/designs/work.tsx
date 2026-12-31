/** State of work on the board: the bar over a screen on the Work page, the chooser in the panel, the filter. */
import { useState } from "react"
import { ChevronDown, ListFilter } from "lucide-react"
import { create } from "zustand"
import { WORK_STATES, setWork, workLabel, workOf, type WorkKey } from "../../shared/work"
import { useScreenWidthAtLeast } from "../canvas/lod"
import { Menu as PanelMenu, Row } from "../panels/design/ui"
import { Menu, MenuItem, MenuLabel } from "../shell/ui"
import { useStore } from "../store"

export const useWorkFilter = create<{ only: WorkKey | null }>(() => ({ only: null }))

export function changeWork(key: string, state: WorkKey): void {
  const s = useStore.getState()
  s.updateBoard((d) => setWork(d, key, state, s.author || undefined), { label: workLabel(state) })
}

/** A dot in the colour of the state: grey, blue, orange, green. */
export const WORK_DOT: Record<WorkKey, string> = { todo: "#8a8f98", progress: "#2f7de1", waiting: "#d97a06", approved: "#12804a" }

const Dot = ({ s }: { s: WorkKey }) => <span className="inline-block h-2 w-2 shrink-0 rounded-full" style={{ background: WORK_DOT[s] }} />

export function WorkSelect({ of, className }: { of: string; className?: string }) {
  const state = useStore((s) => workOf(s.board, of))
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  return (
    <>
      <button
        type="button"
        aria-haspopup="menu"
        aria-label="State of work"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation()
          setAnchor(anchor ? null : e.currentTarget)
        }}
        className={className ?? "flex h-6 min-w-0 flex-1 items-center gap-1.5 rounded-[5px] bg-panel-2 px-1.5 text-left text-2xs text-fg hover:bg-active"}
      >
        <Dot s={state} />
        <span className="min-w-0 flex-1 truncate">{workLabel(state)}</span>
        <ChevronDown size={12} className="shrink-0 text-fg-3" />
      </button>
      {anchor ? <PanelMenu anchor={anchor} width={190} onClose={() => setAnchor(null)} items={WORK_STATES.map((x) => ({ label: x.label, checked: x.id === state, onSelect: () => changeWork(of, x.id) }))} /> : null}
    </>
  )
}

export function WorkRow({ of }: { of: string }) {
  return (
    <Row label="State">
      <WorkSelect of={of} />
    </Row>
  )
}

/** Native node of the Work page (`key` is React's own: the layout passes the screen as `of`). */
export function WorkBarNode({ node, of, title, open }: { node: { w: number }; of: string; title: string; open: string }) {
  const some = useScreenWidthAtLeast(node.w, 90)
  const wide = useScreenWidthAtLeast(node.w, 340)
  const state = useStore((s) => workOf(s.board, of))
  if (!some) return null
  return (
    <div className={`lp-pickbar lp-workbar nodrag${wide ? "" : " lp-workbar--small"}`} style={wide ? undefined : { maxWidth: `calc(${node.w}px * var(--z))` }} onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
      <button type="button" className="lp-pickbar-name" title={`Open ${title}`} onClick={(e) => (e.stopPropagation(), useStore.getState().focusNode(open))}>
        {!wide && <Dot s={state} />}
        <span>{title}</span>
      </button>
      {wide && <WorkSelect of={of} className="lp-workbar-state" />}
    </div>
  )
}

/** Toolbar: only the screens in one state. */
export function WorkFilter() {
  const only = useWorkFilter((s) => s.only)
  const set = (v: WorkKey | null) => {
    useWorkFilter.setState({ only: v })
    useStore.getState().relayout()
  }
  return (
    <Menu
      label="State of work"
      minWidth={180}
      trigger={(p) => (
        <button {...p} type="button" data-tip="Only the screens in one state" className="flex h-7 items-center gap-1.5 rounded-md px-2 text-2xs font-medium text-fg-2 hover:bg-hover hover:text-fg data-[open]:bg-active data-[open]:text-fg">
          {only ? <Dot s={only} /> : <ListFilter size={13} strokeWidth={1.75} />}
          <span>{only ? workLabel(only) : "All"}</span>
          <ChevronDown size={12} className="text-fg-3" />
        </button>
      )}
    >
      {(close) => (
        <>
          <MenuLabel>Show</MenuLabel>
          {[null, ...WORK_STATES.map((s) => s.id)].map((id) => (
            <MenuItem
              key={id ?? "all"}
              checked={only === id}
              onSelect={() => {
                set(id)
                close()
              }}
            >
              {id ? workLabel(id) : "All screens"}
            </MenuItem>
          ))}
        </>
      )}
    </Menu>
  )
}

