/** The Design panel on the Work page: every screen by its state, each with its chooser. */
import { useMemo } from "react"
import { WORK_STATES, workOf } from "../../shared/work"
import { Hint, PanelScroll, Section } from "../panels/design/ui"
import { workCards } from "../pages/work"
import { useStore } from "../store"
import { WorkSelect } from "./work"

export function WorkPanel() {
  const manifest = useStore((s) => s.manifest)
  const board = useStore((s) => s.board)
  const cards = useMemo(() => (manifest ? workCards({ manifest, board }) : []), [manifest, board])
  return (
    <PanelScroll>
      {WORK_STATES.map((st) => {
        const list = cards.filter((c) => workOf(board, c.key) === st.id)
        return (
          <Section key={st.id} title={st.label} count={list.length}>
            {!list.length ? <Hint>{st.id === "waiting" ? "Nothing waits for you." : st.id === "approved" ? "Nothing yet. Give a screen this state when it is good as it is." : "None."}</Hint> : null}
            {list.map((c) => (
              <div key={c.key} className="flex h-8 items-center gap-2">
                <button type="button" title={`Open ${c.title}`} onClick={() => useStore.getState().focusNode(c.open)} className="min-w-0 flex-1 truncate text-left text-2xs text-fg hover:underline">
                  {c.title}
                </button>
                <span className="flex w-[134px] shrink-0">
                  <WorkSelect of={c.key} />
                </span>
              </div>
            ))}
          </Section>
        )
      })}
    </PanelScroll>
  )
}
