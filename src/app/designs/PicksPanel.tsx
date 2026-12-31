/** Choosing on the board: the bar over every option (constant size) and the Design panel of the Choose page. */
import { useEffect, useState } from "react"
import { ArrowLeft, Check, Trash2, Undo2, X } from "lucide-react"
import type { PickGroup, PickOption } from "../../shared/types"
import { chosenOf, missingWidth, notChosenOf, openOf, pickAgentStatus, widthsOf } from "../../shared/picks"
import { dayTime } from "../../shared/versions"
import { PICKS_PAGE } from "../../shared/board-pages"
import { useScreenWidthAtLeast } from "../canvas/lod"
import { Button, Hint, IconBtn, PanelScroll, Section, cx } from "../panels/design/ui"
import { useStore } from "../store"
import { giveVerdict, giveWords, parsePickNode, pickState, removePick, showGroup, showOption } from "./picks"

function standing(g: PickGroup, o: PickOption): "yes" | "no" | "open" {
  if (chosenOf(g)?.id === o.id) return "yes"
  return notChosenOf(g).some((x) => x.id === o.id) ? "no" : "open"
}

// ── on the canvas ────────────────────────────────────────────────────────────

export function PickBar({ node, group, option }: { node: { w: number }; group: string; option: string }) {
  const g = useStore((s) => s.board.picks?.find((x) => x.id === group))
  const o = g?.options.find((x) => x.id === option)
  const wide = useScreenWidthAtLeast(node.w, 330)
  const mid = useScreenWidthAtLeast(node.w, 270)
  const some = useScreenWidthAtLeast(node.w, 120)
  if (!g || !o) return null
  const st = standing(g, o)
  const stop = (e: React.SyntheticEvent) => e.stopPropagation()
  const act = (v: "yes" | "no" | null) => (e: React.MouseEvent) => {
    e.stopPropagation()
    giveVerdict(g.id, o.id, v)
  }
  return (
    <div className="lp-pickbar nodrag" data-state={st} onPointerDown={stop} onDoubleClick={stop}>
      <button type="button" className="lp-pickbar-name" onClick={(e) => (stop(e), showOption(g.id, o.id))} title={o.title ? `${o.title}, show it whole` : "Show it whole"}>
        <b>{o.label}</b>
        {mid && o.title ? <span>{o.title}</span> : null}
      </button>
      {st === "yes" ? (
        <span className="lp-pickbar-chosen">
          <Check size={13} strokeWidth={2.5} /> {some ? "Chosen" : ""}
        </span>
      ) : some ? (
        <button type="button" className="lp-pickbar-yes" onClick={act("yes")} title="This one">
          {wide ? "This one" : <Check size={13} strokeWidth={2.5} />}
        </button>
      ) : null}
      {some && (st !== "open" ? (
        o.verdict ? (
          <button type="button" onClick={act(null)} title="Take it back">
            <Undo2 size={13} />
          </button>
        ) : null
      ) : (
        <button type="button" onClick={act("no")} title="Not this">
          {wide ? "Not this" : <X size={13} strokeWidth={2.5} />}
        </button>
      ))}
    </div>
  )
}

// ── in the panel ─────────────────────────────────────────────────────────────

export function PicksPanel() {
  const picks = useStore((s) => s.board.picks)
  const selected = useStore((s) => (s.selection.length === 1 ? s.selection[0] : undefined))
  const list = picks ?? []
  const at = parsePickNode(selected)
  const prefix = `section:${PICKS_PAGE}:`
  const id = at?.group ?? (selected?.startsWith(prefix) ? selected.slice(prefix.length).split(":")[0] : undefined)
  const one = list.find((g) => g.id === id) ?? (list.length === 1 ? list[0] : undefined)
  if (!list.length) {
    return (
      <PanelScroll>
        <Section title="Choose">
          <Hint>Nothing to choose from yet. When there are several designs of one screen, they stand here side by side, each one whole.</Hint>
        </Section>
      </PanelScroll>
    )
  }
  if (one) return <OneGroup g={one} at={at?.option} back={list.length > 1} />
  const waiting = list.filter((g) => openOf(g).length)
  const done = list.filter((g) => !openOf(g).length)
  const rows = (gs: PickGroup[]) => (
    <div className="-mx-2 flex flex-col">
      {gs.map((g) => (
        <button key={g.id} type="button" onClick={() => showGroup(g.id)} className="flex flex-col gap-0.5 rounded-md px-2 py-1.5 text-left hover:bg-hover">
          <span className="text-2xs font-medium text-fg">{g.title}</span>
          <span className="text-2xs text-fg-2">{pickState(g)}</span>
        </button>
      ))}
    </div>
  )
  return (
    <PanelScroll>
      {waiting.length ? (
        <Section title="Waiting for your choice" count={waiting.length}>
          {rows(waiting)}
        </Section>
      ) : null}
      {done.length ? (
        <Section title="Decided" count={done.length}>
          {rows(done)}
        </Section>
      ) : null}
    </PanelScroll>
  )
}

function OneGroup({ g, at, back }: { g: PickGroup; at?: string; back: boolean }) {
  const agent = useStore((s) => s.collabServer?.agent.name ?? "Claude")
  const [confirm, setConfirm] = useState(false)
  const status = pickAgentStatus(g)
  const yes = chosenOf(g)
  const open = openOf(g)
  const no = notChosenOf(g)
  const cards = (list: PickOption[]) => (
    <div className="flex flex-col gap-2">
      {list.map((o) => (
        <OptionCard key={o.id} g={g} o={o} on={o.id === at} />
      ))}
    </div>
  )
  return (
    <PanelScroll>
      <Section
        title={g.title}
        right={
          back ? (
            <IconBtn label="All choices" onClick={() => useStore.getState().select([])}>
              <ArrowLeft size={13} />
            </IconBtn>
          ) : null
        }
      >
        {g.question ? <p className="mb-1 whitespace-pre-wrap text-2xs leading-4 text-fg-2">{g.question}</p> : null}
        <Hint>
          {g.author ? `From ${g.author}, ` : ""}
          {dayTime(g.createdAt)}
        </Hint>
        {status !== "none" ? (
          <p className="mt-1.5 text-2xs leading-4 text-fg-2">
            {status === "open" ? `${agent} gets your choice from the board.` : status === "working" ? `${agent} is working on it.` : `${agent}: ${g.agentDone?.text ?? "done."}`}
          </p>
        ) : null}
      </Section>
      {yes ? <Section title="Chosen">{cards([yes])}</Section> : null}
      {open.length ? <Section title="Options">{cards(open)}</Section> : null}
      {no.length ? <Section title="Not chosen">{cards(no)}</Section> : null}
      <div className="px-4 py-3">
        {confirm ? (
          <div className="flex gap-1.5">
            <Button tone="danger" className="flex-1" onClick={() => removePick(g.id)}>
              Remove it
            </Button>
            <Button className="flex-1" onClick={() => setConfirm(false)}>
              Keep
            </Button>
          </div>
        ) : (
          <Button className="w-full" onClick={() => setConfirm(true)} title="The designs themselves stay on the board">
            <Trash2 size={12} /> Remove this choice
          </Button>
        )}
      </div>
    </PanelScroll>
  )
}

function OptionCard({ g, o, on }: { g: PickGroup; o: PickOption; on: boolean }) {
  const st = standing(g, o)
  const [words, setWords] = useState(o.words ?? "")
  const lacks = useStore((s) => missingWidth(widthsOf(o, s.manifest?.frames ?? [], s.board.proposals)))
  useEffect(() => setWords(o.words ?? ""), [o.words])
  return (
    <div className={cx("rounded-md bg-panel-2 p-2", on && "ring-1 ring-[var(--ui-accent)]")}>
      <button type="button" onClick={() => showOption(g.id, o.id)} className="mb-2 flex w-full items-center gap-2 text-left text-2xs text-fg" title="Show it whole">
        <b className={cx("flex h-5 min-w-5 items-center justify-center rounded px-1 text-[11px]", st === "yes" ? "bg-[#12804a] text-white" : "bg-active text-fg")}>{o.label}</b>
        <span className={cx("min-w-0 flex-1 truncate", st === "no" && "text-fg-3")}>{o.title ?? `Option ${o.label}`}</span>
        <span className="shrink-0 text-fg-3">Show</span>
      </button>
      {lacks ? <Hint className="mb-1.5">{lacks === "phone" ? "It has no phone width yet." : "It has no computer width yet."}</Hint> : null}
      <div className="flex gap-1.5">
        {st === "yes" ? (
          <Button className="flex-1 !bg-active hover:!bg-hover" onClick={() => giveVerdict(g.id, o.id, null)}>
            <Undo2 size={12} /> Take it back
          </Button>
        ) : (
          <>
            <Button primary={st === "open"} className={cx("flex-1", st !== "open" && "!bg-active hover:!bg-hover")} onClick={() => giveVerdict(g.id, o.id, "yes")}>
              This one
            </Button>
            {o.verdict === "no" ? (
              <Button className="flex-1 !bg-active hover:!bg-hover" onClick={() => giveVerdict(g.id, o.id, null)}>
                Take it back
              </Button>
            ) : st === "open" ? (
              <Button className="flex-1 !bg-active hover:!bg-hover" onClick={() => giveVerdict(g.id, o.id, "no")}>
                Not this
              </Button>
            ) : null}
          </>
        )}
      </div>
      <textarea
        value={words}
        rows={words.length > 80 ? 4 : 2}
        aria-label={`Your words about ${o.label}`}
        placeholder="Your words, if you want to add something"
        onChange={(e) => setWords(e.target.value)}
        onBlur={() => giveWords(g.id, o.id, words)}
        className="mt-1.5 w-full resize-y rounded-[5px] bg-panel px-1.5 py-1 text-2xs leading-4 text-fg outline-none placeholder:text-fg-3 focus:ring-1 focus:ring-[var(--ui-accent)]"
      />
    </div>
  )
}
