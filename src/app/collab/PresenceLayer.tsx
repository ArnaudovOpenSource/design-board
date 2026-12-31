/**
 * Canvas layer in WORLD coordinates (mounted inside React Flow's <ViewportPortal> by Canvas.tsx, and
 * once per pane by the Compare view), docs/COLLAB.md §4:
 *  - live cursors of the people on this page: arrow + name tag in their colour, constant screen size
 *    (1 / var(--z)), moved with a 90 ms linear transition (20 Hz in, smooth out); hidden after 10 s
 *    without a move, when they leave the canvas or go idle. Positions come from the cursor store
 *    (collab/cursors.ts) — each cursor subscribes to one person, nothing else re-renders;
 *  - other people's selections on this page outlined in their colour with a name tag, their entered
 *    frame thicker ("Mira is inspecting"), at most 50 per person, nodes hidden by my filters skipped;
 *  - a note someone types in: outlined, "Mira is editing" on it;
 *  - and it SENDS this tab's cursor: pointer moves over its own React Flow pane (and over an entered
 *    live frame) in world px of my layout, re-sent when the camera moves under a still pointer.
 * Everyone converts world px with their own camera, so cursors line up at any zoom or pan.
 */
import { memo, useEffect, useMemo, useState, type CSSProperties } from "react"
import { useStoreApi } from "@xyflow/react"
import { nodeId } from "../../shared/ids"
import { useStore } from "../store"
import type { CanvasNode, Store } from "../store/contract"
import { useCursors } from "./cursors"
import { mapperFor } from "./mapping"
import { boardPeers, inkOn } from "./peers"
import { sendCursor } from "./session"
import "./collab.css"

const CURSOR_STALE_MS = 10_000
const MAX_OUTLINES = 50

// ── sending my cursor ──────────────────────────────────────────────────────────

function usePointerSender(): void {
  const rf = useStoreApi()
  useEffect(() => {
    let el: HTMLDivElement | null = null
    let last: { x: number; y: number } | null = null
    const page = () => useStore.getState().page || null
    const send = () => {
      if (!el || !last) return
      const [tx, ty, z] = rf.getState().transform
      if (!z) return
      const r = el.getBoundingClientRect()
      sendCursor(page(), (last.x - r.left - tx) / z, (last.y - r.top - ty) / z)
    }
    const onMove = (e: PointerEvent) => {
      last = { x: e.clientX, y: e.clientY }
      send()
    }
    const onLeave = () => {
      if (!last) return
      last = null
      sendCursor(page(), null, null)
    }
    const attach = (node: HTMLDivElement | null) => {
      if (node === el) return
      el?.removeEventListener("pointermove", onMove)
      el?.removeEventListener("pointerleave", onLeave)
      el = node
      el?.addEventListener("pointermove", onMove, { passive: true })
      el?.addEventListener("pointerleave", onLeave)
    }
    attach(rf.getState().domNode)
    // the camera moves under a still pointer (trackpad pan, a follow glide): the world point changes
    const unsubRf = rf.subscribe((s, p) => {
      if (s.domNode !== p.domNode) attach(s.domNode)
      else if (s.transform !== p.transform && last) send()
    })
    const unsubPage = useStore.subscribe((s, p) => {
      if (s.page !== p.page && last) send()
    })
    return () => {
      unsubRf()
      unsubPage()
      if (last) sendCursor(page(), null, null)
      attach(null)
    }
  }, [rf])
}

/** Inside an entered live frame the board gets no pointer events: listen in the frame document. */
function useFramePointer(): void {
  const rf = useStoreApi()
  const iframe = useStore((s) => (s.entered ? s.liveFrames[s.entered] : undefined))
  useEffect(() => {
    if (!iframe) return
    let win: Window | null = null
    const onMove = (e: PointerEvent) => {
      const el = rf.getState().domNode
      if (!el) return
      const r = iframe.getBoundingClientRect()
      const sx = iframe.offsetWidth ? r.width / iframe.offsetWidth : 1
      const sy = iframe.offsetHeight ? r.height / iframe.offsetHeight : 1
      const b = el.getBoundingClientRect()
      const [tx, ty, z] = rf.getState().transform
      if (!z) return
      sendCursor(useStore.getState().page || null, (r.left + e.clientX * sx - b.left - tx) / z, (r.top + e.clientY * sy - b.top - ty) / z)
    }
    const attach = () => {
      win?.removeEventListener("pointermove", onMove)
      win = iframe.contentWindow
      win?.addEventListener("pointermove", onMove, { passive: true })
    }
    attach()
    // a proposal saved elsewhere reloads the frame document: listen in the new one
    iframe.addEventListener("load", attach)
    return () => {
      iframe.removeEventListener("load", attach)
      win?.removeEventListener("pointermove", onMove)
    }
  }, [iframe, rf])
}

// ── cursors ────────────────────────────────────────────────────────────────────

/** ids of the people whose cursor may show here: other people's board tabs on my page, awake */
function cursorIds(s: Store): string {
  const ids: string[] = []
  for (const p of boardPeers(s)) if (p.state.page === s.page && !p.state.idle) ids.push(p.id)
  return ids.join(",")
}

const ARROW = "M1.2 1.2 L1.2 15.6 L5.1 11.9 L7.7 17.9 L10.4 16.7 L7.8 10.9 L13.2 10.9 Z"

const PeerCursor = memo(function PeerCursor({ id, byId }: { id: string; byId: Map<string, CanvasNode> }) {
  const name = useStore((s) => s.peers[id]?.name ?? "")
  const color = useStore((s) => s.peers[id]?.color ?? "#0d99ff")
  const theirFilters = useStore((s) => {
    const f = s.peers[id]?.state.filters
    return f ? `${f.themes.join(",")}|${f.viewports.join(",")}|${f.locale}|${s.peers[id]?.state.activeSet ?? ""}` : ""
  })
  const page = useStore((s) => s.page)
  const myFilters = useStore((s) => s.filters)
  const cur = useCursors((s) => s.byPeer[id])
  const [stale, setStale] = useState(false)

  const map = useMemo(() => {
    const s = useStore.getState()
    const p = s.peers[id]
    return mapperFor(s, byId, { filters: p?.state.filters ?? null, activeSet: p?.state.activeSet ?? null })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, byId, theirFilters, myFilters, page])

  const at = cur?.at
  useEffect(() => {
    if (at === undefined) return
    setStale(false)
    const t = setTimeout(() => setStale(true), CURSOR_STALE_MS)
    return () => clearTimeout(t)
  }, [at])

  if (!cur || cur.page !== page) return null
  const pt = map(cur.x, cur.y)
  if (!pt) return null
  const style = { transform: `translate(${pt.x}px, ${pt.y}px)`, "--c": color, "--ink": inkOn(color) } as CSSProperties
  return (
    <div className="lp-cursor" style={style} data-hidden={stale ? "" : undefined} aria-hidden>
      <div className="lp-cursor-scale">
        <svg className="lp-cursor-arrow" width="16" height="20" viewBox="0 0 16 20">
          <path d={ARROW} fill={color} stroke="#fff" strokeWidth="1.3" strokeLinejoin="round" />
        </svg>
        <span className="lp-cursor-name">{name}</span>
      </div>
    </div>
  )
})

function Cursors({ byId }: { byId: Map<string, CanvasNode> }) {
  const key = useStore(cursorIds)
  const ids = useMemo(() => (key ? key.split(",") : []), [key])
  return (
    <>
      {ids.map((id) => (
        <PeerCursor key={id} id={id} byId={byId} />
      ))}
    </>
  )
}

// ── selections, entered frames, notes being edited ─────────────────────────────

interface Marker {
  name: string
  color: string
  selection: string[]
  entered: string | null
  note: string | null
}

function markersKey(s: Store): string {
  const out: Marker[] = []
  const seen = new Set<string>()
  for (const p of boardPeers(s)) {
    if (p.state.page !== s.page || seen.has(p.personId)) continue
    const sel = (p.state.selection ?? []).slice(0, MAX_OUTLINES)
    const note = p.state.editing?.kind === "note" ? p.state.editing.id : null
    if (!sel.length && !p.state.entered && !note) continue
    seen.add(p.personId)
    out.push({ name: p.name, color: p.color, selection: sel, entered: p.state.entered, note })
  }
  return out.length ? JSON.stringify(out) : ""
}

function Markers({ byId }: { byId: Map<string, CanvasNode> }) {
  const key = useStore(markersKey)
  const markers = useMemo(() => (key ? (JSON.parse(key) as Marker[]) : []), [key])
  const byNode = useMemo(() => {
    const m = new Map<string, { name: string; color: string; entered: boolean; editing: boolean }[]>()
    for (const mk of markers) {
      const noteNode = mk.note ? nodeId.note(mk.note) : null
      const ids = new Set(mk.selection)
      if (mk.entered) ids.add(mk.entered)
      if (noteNode) ids.add(noteNode)
      for (const id of ids) {
        if (!byId.has(id)) continue // not on my layout (another filter) or gone
        const list = m.get(id) ?? []
        list.push({ name: mk.name, color: mk.color, entered: mk.entered === id, editing: noteNode === id })
        m.set(id, list)
      }
    }
    return m
  }, [markers, byId])

  if (!byNode.size) return null
  return (
    <>
      {[...byNode].map(([id, who]) => {
        const n = byId.get(id)!
        return (
          <div key={id}>
            {who.map((w, k) => (
              <div
                key={w.name + w.color}
                className="lp-peer-sel"
                data-entered={w.entered || w.editing ? "" : undefined}
                style={
                  {
                    left: n.x,
                    top: n.y,
                    width: n.w,
                    height: n.h,
                    // several people on one node: rings side by side outwards
                    margin: k ? `calc(${-3 * k}px / var(--z, 1))` : undefined,
                    padding: k ? `calc(${3 * k}px / var(--z, 1))` : undefined,
                    boxSizing: "content-box",
                    "--c": w.color,
                  } as CSSProperties
                }
              />
            ))}
            <div className="lp-peer-tag" style={{ left: n.x, top: n.y }}>
              {who.map((w) => (
                <span key={w.name + w.color} style={{ "--c": w.color, "--ink": inkOn(w.color) } as CSSProperties}>
                  {w.editing ? `${w.name} is editing` : w.entered ? `${w.name} is inspecting` : w.name}
                </span>
              ))}
            </div>
          </div>
        )
      })}
    </>
  )
}

export function PresenceLayer() {
  usePointerSender()
  useFramePointer()
  const nodes = useStore((s) => s.nodes)
  const anyone = useStore((s) => boardPeers(s).some((p) => p.state.page === s.page))
  const byId = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes])
  if (!anyone) return null
  return (
    <>
      <div className="lp-presence lp-presence--below">
        <Markers byId={byId} />
      </div>
      <div className="lp-presence lp-presence--above">
        <Cursors byId={byId} />
      </div>
    </>
  )
}
