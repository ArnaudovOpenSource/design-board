/** Beside page: freeze a page by its address, and one table of what is measured on yours and on theirs. */
import { useEffect, useMemo, useState } from "react"
import { ArrowLeft, ArrowUpRight, Trash2 } from "lucide-react"
import { DATA_URL, type Census, type FrameMeta } from "../../shared/types"
import { nodeId } from "../../shared/ids"
import { compareMeasures, measureFrame, type Measure } from "../../shared/measure"
import { BESIDE_PAGE } from "../../shared/board-pages"
import { apiSend } from "../lib/api"
import { Button, Hint, IconBtn, PanelScroll, Row, Section, cx } from "../panels/design/ui"
import { referenceGroups, type ReferenceGroup } from "../pages/beside"
import { useStore } from "../store"
import { Picker } from "./ChangesPanel"

const cache = new Map<string, Promise<Measure[]>>()
function measures(f: FrameMeta): Promise<Measure[]> {
  const key = `${f.id}|${f.capturedAt}`
  let p = cache.get(key)
  if (!p) {
    p = fetch(`${DATA_URL}${f.census}?v=${encodeURIComponent(f.capturedAt)}`)
      .then((r) => (r.ok ? (r.json() as Promise<Census>) : Promise.reject(new Error("The measurements of this frame are missing"))))
      .then((c) => measureFrame(c.rows, f.width))
    p.catch(() => cache.delete(key))
    cache.set(key, p)
  }
  return p
}

function useMeasures(f: FrameMeta | undefined): Measure[] | string | null {
  const [m, setM] = useState<Measure[] | string | null>(null)
  useEffect(() => {
    let on = true
    setM(null)
    if (f) measures(f).then((x) => on && setM(x), (e) => on && setM(e instanceof Error ? e.message : String(e)))
    return () => void (on = false)
  }, [f?.id, f?.capturedAt])
  return f ? m : []
}

export function BesidePanel() {
  const manifest = useStore((s) => s.manifest)
  const selected = useStore((s) => (s.selection.length === 1 ? s.selection[0] : ""))
  const groups = useMemo(() => referenceGroups(manifest), [manifest])
  const prefix = nodeId.section(BESIDE_PAGE, "")
  const id = selected.startsWith("beside:") ? selected.split(":")[1] : selected.startsWith(prefix) ? selected.slice(prefix.length) : undefined
  const one = groups.find((g) => g.id === id) ?? (groups.length === 1 ? groups[0] : undefined)
  const width = selected.startsWith("beside:") ? Number(selected.split(":")[3]) : undefined
  return (
    <PanelScroll>
      {one ? <OneReference key={one.id} g={one} width={width} back={groups.length > 1} /> : null}
      {!one && groups.length ? (
        <Section title="Pages of other sites" count={groups.length}>
          <div className="-mx-2 flex flex-col">
            {groups.map((g) => (
              <button key={g.id} type="button" onClick={() => useStore.getState().focusNode(nodeId.section(BESIDE_PAGE, g.id))} className="flex flex-col gap-0.5 rounded-md px-2 py-1.5 text-left hover:bg-hover">
                <span className="truncate text-2xs font-medium text-fg">{g.title}</span>
                <span className="truncate text-2xs text-fg-2">{g.url.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "")}</span>
              </button>
            ))}
          </div>
        </Section>
      ) : null}
      <AddReference />
    </PanelScroll>
  )
}

function AddReference() {
  const manifest = useStore((s) => s.manifest)
  const [url, setUrl] = useState("")
  const [beside, setBeside] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const targets = manifest?.targets ?? []
  const add = async () => {
    if (!url.trim() || busy) return
    setBusy(true)
    setError(null)
    try {
      const { group } = await apiSend<{ group: string }>("POST", "references", { url: url.trim(), ...(beside ? { beside } : {}) })
      setUrl("")
      await useStore.getState().reloadData(["extras"])
      useStore.getState().focusNode(nodeId.section(BESIDE_PAGE, group))
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }
  const at = targets.find((t) => t.id === beside)
  return (
    <Section title="Put a page beside yours">
      <input value={url} disabled={busy} onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void add()} placeholder="Address, for example stripe.com" aria-label="Address" spellCheck={false} className="h-7 w-full rounded-[5px] bg-panel-2 px-2 text-2xs text-fg outline-none placeholder:text-fg-3 focus:ring-1 focus:ring-accent" />
      <div className="mt-1.5 flex">
        <Picker label="Your screen" value={at ? `Beside ${at.section}, ${at.title}` : "Beside which of your screens?"} items={[{ id: "", label: "None yet", on: !beside, pick: () => setBeside("") }, ...targets.map((t) => ({ id: t.id, label: `${t.section}, ${t.title}`, on: t.id === beside, pick: () => setBeside(t.id) }))]} />
      </div>
      <Button primary className="mt-1.5 w-full" disabled={busy || !url.trim()} onClick={() => void add()}>
        {busy ? "Freezing the page, up to a minute…" : "Freeze it"}
      </Button>
      {error ? <Hint className="mt-1.5 text-danger">{error}</Hint> : null}
    </Section>
  )
}

function OneReference({ g, width, back }: { g: ReferenceGroup; width?: number; back: boolean }) {
  const manifest = useStore((s) => s.manifest)
  const [at, setAt] = useState(width ?? g.pairs[0].theirs.width)
  const [confirm, setConfirm] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => void (width && setAt(width)), [width])
  const pair = g.pairs.find((p) => p.theirs.width === at) ?? g.pairs[0]
  const yours = useMeasures(pair.yours)
  const theirs = useMeasures(pair.theirs)
  const target = manifest?.targets.find((t) => t.id === g.beside)
  const send = (method: "PATCH" | "DELETE", body?: unknown) =>
    apiSend(method, `references/${encodeURIComponent(g.id)}`, body)
      .then(() => useStore.getState().reloadData(["extras"]))
      .catch((e) => setError(e instanceof Error ? e.message : String(e)))
  const bad = typeof yours === "string" ? yours : typeof theirs === "string" ? theirs : null
  const rows = Array.isArray(yours) && Array.isArray(theirs) ? compareMeasures(yours, theirs) : null
  return (
    <>
      <Section
        title={g.title}
        right={
          back ? (
            <IconBtn label="All pages" onClick={() => useStore.getState().select([])}>
              <ArrowLeft size={13} />
            </IconBtn>
          ) : null
        }
      >
        <Row label="Address">
          <a href={g.url} target="_blank" rel="noreferrer" className="flex min-w-0 items-center gap-1 text-accent-fg hover:underline">
            <span className="truncate">{g.url.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "")}</span>
            <ArrowUpRight size={12} className="shrink-0" />
          </a>
        </Row>
        <Row label="Beside">
          <Picker label="Your screen" value={target ? `${target.section}, ${target.title}` : "Choose your screen"} items={(manifest?.targets ?? []).map((t) => ({ id: t.id, label: `${t.section}, ${t.title}`, on: t.id === g.beside, pick: () => void send("PATCH", { beside: t.id }) }))} />
        </Row>
      </Section>
      <Section
        title="Measured"
        right={
          g.pairs.length > 1 ? (
            <div className="flex gap-0.5">
              {g.pairs.map((p) => (
                <button key={p.theirs.id} type="button" aria-pressed={p === pair} onClick={() => setAt(p.theirs.width)} className={cx("h-6 rounded-[5px] px-1.5 text-2xs", p === pair ? "bg-active text-fg" : "text-fg-3 hover:text-fg")}>
                  {p.theirs.width}
                </button>
              ))}
            </div>
          ) : null
        }
      >
        {bad ? <Hint className="text-danger">{bad}</Hint> : !rows ? <Hint>Measuring…</Hint> : null}
        {rows ? (
          <table className="w-full table-fixed text-left text-2xs">
            <thead>
              <tr className="text-fg-3">
                <th className="w-[34%] pb-1 font-normal" aria-label="What" />
                <th className="w-[33%] pb-1 pr-2 font-normal">{pair.yours ? "Yours" : ""}</th>
                <th className="w-[33%] pb-1 font-normal">Theirs</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.key} className="border-t border-line-soft align-top">
                  <th scope="row" className="py-1.5 pr-2 font-normal leading-4 text-fg-2">
                    {r.label}
                  </th>
                  <td className="break-words py-1.5 pr-2 leading-4 text-fg">{r.yours ?? ""}</td>
                  <td className={cx("break-words py-1.5 leading-4", r.same ? "text-fg-3" : "text-fg")}>{r.same ? "the same" : (r.theirs ?? "none")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
        {rows && target && !pair.yours ? <Hint className="mt-2">Your screen has no picture near this width, so only theirs is measured.</Hint> : null}
        {rows ? <Hint className="mt-2">In pixels. Type is size / line height, weight. Double-click either frame to measure one element.</Hint> : null}
      </Section>
      <div className="px-4 py-3">
        {error ? <Hint className="mb-1.5 text-danger">{error}</Hint> : null}
        {confirm ? (
          <div className="flex gap-1.5">
            <Button tone="danger" className="flex-1" onClick={() => void send("DELETE")}>
              Take it off
            </Button>
            <Button className="flex-1" onClick={() => setConfirm(false)}>
              Keep
            </Button>
          </div>
        ) : (
          <Button className="w-full" onClick={() => setConfirm(true)}>
            <Trash2 size={12} /> Take this page off the board
          </Button>
        )}
      </div>
    </>
  )
}
