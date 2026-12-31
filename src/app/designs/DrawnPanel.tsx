/** The Design panel for a drawing, and for the Drawn page when nothing is selected. */
import { useState } from "react"
import { Copy, History, Trash2 } from "lucide-react"
import type { Proposal } from "../../shared/types"
import { nodeId } from "../../shared/ids"
import { dayTime } from "../../shared/versions"
import { DRAWN_PAGE } from "../../shared/board-pages"
import { apiSend } from "../lib/api"
import { flushSave } from "../lib/dom-edit"
import { Button, Hint, PanelScroll, Row, Section } from "../panels/design/ui"
import { useStore } from "../store"
import { WorkRow } from "./work"

export async function copyDrawing(id: string): Promise<void> {
  await flushSave(id)
  const s = useStore.getState()
  const { proposal } = await apiSend<{ proposal: Proposal }>("POST", `drawings/${encodeURIComponent(id)}/copy`, { author: s.author })
  // the server put it on the board already; the insert is idempotent
  s.updateBoard((d) => void (d.proposals = [...d.proposals.filter((p) => p.id !== proposal.id), proposal]), { history: false })
  s.focusNode(nodeId.proposal(proposal.id))
}

/** The state it has now gets a version of its own: pictures and measurements with the changes by hand. */
export async function keepDrawing(id: string): Promise<void> {
  await flushSave(id)
  await apiSend("POST", `drawings/${encodeURIComponent(id)}/settle`, {})
  await useStore.getState().reloadData(["extras"])
}

export function DrawingSection({ p }: { p: Proposal }) {
  const [confirm, setConfirm] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [keeping, setKeeping] = useState(false)
  const s = useStore.getState
  const keep = async () => {
    setKeeping(true)
    setError(null)
    await keepDrawing(p.id).catch((e) => setError(e instanceof Error ? e.message : String(e)))
    setKeeping(false)
  }
  const update = (patch: { title?: string; notes?: string }) =>
    s().updateBoard((d) => {
      const x = d.proposals.find((q) => q.id === p.id)
      if (!x) return
      if (patch.title?.trim()) x.title = patch.title.trim()
      if (patch.notes !== undefined) {
        if (patch.notes.trim()) x.notes = patch.notes
        else delete x.notes
      }
      x.updatedAt = new Date().toISOString()
    })
  return (
    <Section title="Drawing">
      <Row label="Name">
        <input key={p.title} defaultValue={p.title} aria-label="Name" onBlur={(e) => e.target.value !== p.title && update({ title: e.target.value })} onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} className="h-6 min-w-0 flex-1 rounded-[5px] bg-panel-2 px-1.5 text-2xs text-fg outline-none focus:ring-1 focus:ring-accent" />
      </Row>
      <WorkRow of={`proposal:${p.id}`} />
      <Row label="Widths">
        <span className="text-fg-2">{p.sizes!.map((z) => z.w).join(", ")}</span>
      </Row>
      {p.brand ? (
        <Row label="Brand">
          <span className="truncate text-fg-2">{p.brand}</span>
        </Row>
      ) : null}
      <Row label="Changed">
        <span className="truncate text-fg-2">
          {dayTime(p.updatedAt)}
          {p.updatedBy ? ` by ${p.updatedBy}` : ""}
        </span>
      </Row>
      <textarea key={p.notes ?? ""} defaultValue={p.notes ?? ""} aria-label="Notes" placeholder="Notes about this drawing" rows={2} onBlur={(e) => e.target.value !== (p.notes ?? "") && update({ notes: e.target.value })} className="mb-1.5 mt-1 w-full resize-y rounded-[5px] bg-panel-2 px-1.5 py-1 text-2xs leading-4 text-fg outline-none placeholder:text-fg-3 focus:ring-1 focus:ring-accent" />
      {error ? <Hint className="mb-1.5 text-danger">{error}</Hint> : null}
      {confirm ? (
        <div className="flex gap-1.5">
          <Button tone="danger" className="flex-1" onClick={() => void s().deleteProposal(p.id)}>
            Delete it
          </Button>
          <Button className="flex-1" onClick={() => setConfirm(false)}>
            Keep
          </Button>
        </div>
      ) : (
        <div className="flex gap-1.5">
          <Button className="flex-1" onClick={() => copyDrawing(p.id).catch((e) => setError(e instanceof Error ? e.message : String(e)))}>
            <Copy size={12} /> Duplicate
          </Button>
          <Button className="flex-1" disabled={keeping} title="The state it has now stays among the earlier versions when it changes" onClick={() => void keep()}>
            <History size={12} /> {keeping ? "Keeping…" : "Keep"}
          </Button>
          <Button className="flex-1" onClick={() => setConfirm(true)}>
            <Trash2 size={12} /> Delete
          </Button>
        </div>
      )}
    </Section>
  )
}

export function DrawnPanel() {
  const all = useStore((s) => s.board.proposals)
  const selected = useStore((s) => (s.selection.length === 1 ? s.selection[0] : ""))
  const list = all.filter((p) => p.sizes)
  const one = list.find((p) => selected === nodeId.section(DRAWN_PAGE, p.id))
  return (
    <PanelScroll>
      {one ? <DrawingSection p={one} /> : null}
      <Section title="Drawn" count={list.length}>
        {list.length ? (
          <>
            <Hint className="mb-2">Double-click a frame to change its text, colours, spacing, sizes and corners.</Hint>
            <div className="-mx-2 flex flex-col">
              {[...list].reverse().map((p) => (
                <button key={p.id} type="button" onClick={() => useStore.getState().focusNode(nodeId.section(DRAWN_PAGE, p.id))} className="flex flex-col gap-0.5 rounded-md px-2 py-1.5 text-left hover:bg-hover">
                  <span className="text-2xs font-medium text-fg">{p.title}</span>
                  <span className="text-2xs text-fg-2">
                    {p.sizes!.map((z) => z.w).join(", ")} wide, {dayTime(p.updatedAt)}
                  </span>
                </button>
              ))}
            </div>
          </>
        ) : (
          <Hint>Nothing is drawn yet. Ask Claude for a new frame and it appears here, ready to be changed by hand.</Hint>
        )}
      </Section>
    </PanelScroll>
  )
}
