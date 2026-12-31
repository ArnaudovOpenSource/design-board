/**
 * The Design panel on the Changes page: since when, the screens that changed, and for the one looked at
 * every change in plain words. VersionsSection is the same for one frame anywhere on the board.
 */
import { useEffect, useMemo, useState } from "react"
import { ArrowLeft, ArrowRight, ChevronDown, History, RotateCcw, Trash2 } from "lucide-react"
import type { FrameChange, FrameMeta } from "../../shared/types"
import { changeRuns, dayTime, versionsByFrame, type ChangedFrame } from "../../shared/versions"
import { cssColorHex, Button, Hint, IconBtn, Menu, PanelScroll, Section, Swatch, cx, useToast } from "../panels/design/ui"
import { useStore } from "../store"
import { changedScreens, comparePair, deleteVersion, diffKey, loadDiff, makeCurrent, setSince, showChange, showScreen, useChanges } from "./changes"
import { toneOf } from "./ChangeMarks"

export function Picker({ label, value, items }: { label: string; value: string; items: { id: string; label: string; hint?: string; on: boolean; pick: () => void }[] }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  return (
    <>
      <button
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        onClick={(e) => setAnchor(anchor ? null : e.currentTarget)}
        className="flex h-7 min-w-0 flex-1 items-center gap-1 rounded-[5px] bg-panel-2 px-2 text-left text-2xs text-fg hover:bg-active"
      >
        <span className="min-w-0 flex-1 truncate">{value}</span>
        <ChevronDown size={12} className="shrink-0 text-fg-3" />
      </button>
      {anchor ? <Menu anchor={anchor} width={260} onClose={() => setAnchor(null)} items={items.map((i) => ({ label: i.label, hint: i.hint, checked: i.on, onSelect: i.pick }))} /> : null}
    </>
  )
}

const nameOfVersion = (f: FrameMeta) => (f.origin?.kind === "version" ? dayTime(f.capturedAt) : `Now, ${dayTime(f.capturedAt)}`)

export function ChangesPanel() {
  const manifest = useStore((s) => s.manifest)
  const since = useChanges((s) => s.since)
  const pairs = useChanges((s) => s.pairs)
  const diffs = useChanges((s) => s.diffs)
  const picked = useStore((s) => {
    const id = s.selection.length === 1 ? s.selection[0] : ""
    return id.startsWith("change:") ? id.slice("change:".length).replace(/:(before|after)$/, "") : null
  })
  const [toast, say] = useToast()
  const screens = useMemo(() => changedScreens(manifest, { since, pairs, diffs }), [manifest, since, pairs, diffs])
  const runs = useMemo(() => changeRuns(manifest?.frames ?? []).filter((r) => !r.drawing), [manifest])
  useEffect(() => {
    for (const c of screens) loadDiff(c.before, c.after)
  }, [screens])

  const one = screens.find((c) => c.frame.id === picked)
  if (!runs.length && !screens.length) {
    return (
      <PanelScroll>
        <Section title="Changes">
          <Hint>Nothing has changed yet. The next capture keeps every screen that changed and shows it here, before beside after. So does a drawing that is drawn anew.</Hint>
        </Section>
      </PanelScroll>
    )
  }
  const from: (typeof runs)[number] | undefined = runs.find((r) => r.run === since) ?? runs[0]
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <PanelScroll>
        {one ? (
          <OneScreen c={one} say={say} />
        ) : (
          <>
            {from ? (
              <Section title="What changed since">
                <Picker
                  label="Since when"
                  value={runLabel(from, runs[0].run)}
                  items={runs.map((r) => ({ id: r.run, label: runLabel(r, runs[0].run), hint: `${r.frames}`, on: r.run === from.run, pick: () => setSince(r.run === runs[0].run ? null : r.run) }))}
                />
              </Section>
            ) : null}
            <Section title="Changed screens" count={screens.length}>
              <div className="-mx-2 flex flex-col">
                {screens.map((c) => (
                  <ScreenRow key={c.frame.id} c={c} />
                ))}
              </div>
              {screens.length ? null : <Hint>No screen looks different from then.</Hint>}
            </Section>
          </>
        )}
      </PanelScroll>
      {toast}
    </div>
  )
}

const runLabel = (r: { run: string; at: string; why: string }, newest: string) => `${r.run === newest ? (r.why === "restore" ? "The last step back" : "The last capture") : r.why === "restore" ? "Step back" : "Capture"}, ${dayTime(r.at)}`

function useNames(f: FrameMeta): { screen: string; brand: string; variant: string } {
  const m = useStore((s) => s.manifest)
  const t = m?.targets.find((x) => x.id === f.target)
  const vp = m?.viewports[f.viewport]?.label ?? f.viewport
  const theme = m && Object.keys(m.themes).length > 1 ? `, ${m.themes[f.theme]?.label ?? f.theme}` : ""
  return { screen: f.title, brand: f.origin?.kind === "draft" ? "Drawn" : (m?.pages.find((p) => p.id === t?.page)?.title ?? t?.section ?? ""), variant: vp + theme }
}

function ScreenRow({ c }: { c: ChangedFrame }) {
  const n = useNames(c.frame)
  const d = useChanges((s) => s.diffs[diffKey(c.before, c.after)])
  return (
    <button type="button" onClick={() => showScreen(c.frame.id)} className="flex flex-col gap-0.5 rounded-md px-2 py-1.5 text-left hover:bg-hover">
      <span className="flex items-baseline gap-1.5 text-2xs">
        <span className="min-w-0 truncate font-medium text-fg">{n.brand ? `${n.brand}, ${n.screen}` : n.screen}</span>
        <span className="ml-auto shrink-0 text-fg-3">{n.variant}</span>
      </span>
      <span className="text-2xs text-fg-2">{d?.state === "ready" ? d.diff.words || "Nothing changed" : d?.state === "error" ? `Not compared: ${d.message}` : "Comparing…"}</span>
    </button>
  )
}

function OneScreen({ c, say }: { c: ChangedFrame; say: (m: string) => void }) {
  const n = useNames(c.frame)
  const d = useChanges((s) => s.diffs[diffKey(c.before, c.after)])
  const at = useChanges((s) => (s.at?.frame === c.frame.id ? s.at.n : null))
  const [busy, setBusy] = useState(false)
  const all = [c.frame, ...c.versions]
  const choose = (side: "from" | "to", id: string) => comparePair(c.frame.id, { from: side === "from" ? id : c.before.id, to: side === "to" ? id : c.after.id })
  const options = (side: "from" | "to") => {
    const cur = side === "from" ? c.before.id : c.after.id
    const other = side === "from" ? c.after.id : c.before.id
    return all.filter((f) => f.id !== other).map((f) => ({ id: f.id, label: nameOfVersion(f), on: f.id === cur, pick: () => choose(side, f.id) }))
  }
  const old = c.before.origin?.kind === "version" ? c.before : c.after.origin?.kind === "version" ? c.after : null
  const back = async () => {
    if (!old) return
    setBusy(true)
    try {
      await makeCurrent(old)
      say("This version is the current one again")
    } catch (err) {
      say(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <Section
        title={n.brand ? `${n.brand}, ${n.screen}` : n.screen}
        right={
          <IconBtn label="All changed screens" onClick={() => useStore.getState().select([])}>
            <ArrowLeft size={13} />
          </IconBtn>
        }
      >
        <div className="mb-2 text-2xs text-fg-3">{n.variant}</div>
        <div className="flex items-center gap-1.5">
          <Picker label="Before" value={nameOfVersion(c.before)} items={options("from")} />
          <ArrowRight size={12} className="shrink-0 text-fg-3" />
          <Picker label="After" value={nameOfVersion(c.after)} items={options("to")} />
        </div>
        {old ? (
          <Button className="mt-1.5 w-full" disabled={busy} onClick={() => void back()} title="The picture of now is kept as a version">
            <RotateCcw size={12} /> Make {dayTime(old.capturedAt)} current again
          </Button>
        ) : null}
      </Section>
      <Section title="What changed" count={d?.state === "ready" ? d.diff.changes.length + d.diff.more : undefined}>
        {d?.state === "ready" ? (
          <>
            {d.diff.words ? <Hint className="mb-1.5">{d.diff.words}</Hint> : <Hint>These two look the same.</Hint>}
            <ol className="-mx-2 flex flex-col">
              {d.diff.changes.map((x) => (
                <ChangeRow key={x.n} c={x} on={at === x.n} onPick={() => showChange(c.frame.id, x.n, d.diff)} />
              ))}
            </ol>
            {d.diff.more ? <Hint className="mt-1.5">{d.diff.more} smaller changes further down are not listed.</Hint> : null}
          </>
        ) : (
          <Hint>{d?.state === "error" ? `Not compared: ${d.message}` : "Comparing the two pictures…"}</Hint>
        )}
      </Section>
    </>
  )
}

const TONE = { new: "bg-[#12a150]", gone: "bg-[#d63a25]", changed: "bg-accent" }

function ChangeRow({ c, on, onPick }: { c: FrameChange; on: boolean; onPick: () => void }) {
  const colours = c.kind === "colour" ? [cssColorHex(c.from), cssColorHex(c.to)] : null
  return (
    <li>
      <button type="button" onClick={onPick} aria-current={on || undefined} className={cx("flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left", on ? "bg-active" : "hover:bg-hover")}>
        <span className={cx("mt-px flex h-4 min-w-4 shrink-0 items-center justify-center rounded-[3px] px-1 text-[10px] font-semibold text-white tabular-nums", TONE[toneOf(c.kind)])}>{c.n}</span>
        <span className="min-w-0 flex-1 text-2xs leading-4 text-fg [overflow-wrap:anywhere]">
          {c.say}
          {colours ? (
            <span className="mt-1 flex items-center gap-1.5">
              {c.from ? <Swatch color={colours[0]} /> : null}
              {c.from && c.to ? <ArrowRight size={11} className="text-fg-3" /> : null}
              {c.to ? <Swatch color={colours[1]} /> : null}
            </span>
          ) : null}
        </span>
      </button>
    </li>
  )
}

/** Every version of a frame, in the Design panel of the frame. */
export function VersionsSection({ frame }: { frame: FrameMeta }) {
  const manifest = useStore((s) => s.manifest)
  const of = frame.origin?.kind === "version" ? frame.origin.of : frame.id
  const list = useMemo(() => versionsByFrame(manifest?.frames ?? []).get(of) ?? [], [manifest, of])
  const current = manifest?.frames.find((f) => f.id === of)
  const [confirm, setConfirm] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  if (!list.length || !current) return null
  return (
    <Section title="Earlier versions" count={list.length}>
      <div className="-mx-2 flex flex-col">
        {list.map((v) => (
          <div key={v.id} className="group flex h-7 items-center gap-1 rounded-md pl-2 pr-1 text-2xs hover:bg-hover">
            <History size={12} className="shrink-0 text-fg-3" />
            <button type="button" className="min-w-0 flex-1 truncate text-left text-fg" onClick={() => comparePair(of, { from: v.id, to: of }, { go: true })} title="Show it beside the current one">
              {dayTime(v.capturedAt)}
            </button>
            {confirm === v.id ? (
              <>
                <Button className="h-5" tone="danger" onClick={() => void deleteVersion(v).catch((err) => setError(err instanceof Error ? err.message : String(err)))}>
                  Delete
                </Button>
                <Button className="h-5" onClick={() => setConfirm(null)}>
                  Keep
                </Button>
              </>
            ) : (
              <IconBtn label="Delete this version" tone="danger" onClick={() => setConfirm(v.id)}>
                <Trash2 size={12} />
              </IconBtn>
            )}
          </div>
        ))}
      </div>
      {error ? <Hint className="text-danger">{error}</Hint> : <Hint className="mt-1">Click a day to see it beside the picture of now.</Hint>}
    </Section>
  )
}
