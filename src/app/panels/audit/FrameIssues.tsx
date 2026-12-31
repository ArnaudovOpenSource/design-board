/** Audit panel section for one frame: its contrast failures and off-token colors (click → flash). */
import { useEffect, useMemo } from "react"
import type { AuditReport, CensusRow, TokensFile } from "../../../shared/types"
import { useStore } from "../../store"
import { censusRows, loadCensus, useCensusVersion } from "../../pages/native/frame-data"
import { fmtNum, plural } from "../../pages/native/format"
import { nearestColorToken } from "../../pages/native/token-data"
import { isOffToken } from "../../pages/native/audit-data"

type Prop = "color" | "bg" | "border" | "fill" | "stroke"
const PROP_KEYS: [keyof CensusRow, Prop][] = [
  ["c", "color"],
  ["bg", "bg"],
  ["bc", "border"],
  ["fill", "fill"],
  ["stroke", "stroke"],
]

interface OffColor {
  value: string
  els: string[]
  props: Set<Prop>
}

function offTokenInFrame(frame: string, audit: AuditReport): OffColor[] {
  const rows = censusRows(frame)
  if (!rows) return []
  const off = new Set(audit.colors.filter(isOffToken).map((c) => c.value))
  const by = new Map<string, OffColor>()
  for (const r of rows.values()) {
    for (const [key, prop] of PROP_KEYS) {
      const v = r[key]
      if (typeof v !== "string" || !off.has(v)) continue
      const e = by.get(v) ?? { value: v, els: [], props: new Set<Prop>() }
      if (!e.els.includes(r.id)) e.els.push(r.id)
      e.props.add(prop)
      by.set(v, e)
    }
  }
  return [...by.values()].sort((a, b) => b.els.length - a.els.length)
}

function flash(node: string, els: string[]) {
  const s = useStore.getState()
  if (s.nodes.some((n) => n.id === node)) s.flashEls(node, els.slice(0, 80))
}

export function FrameIssues({ node, frame, audit, tokens }: { node: string; frame: string; audit: AuditReport; tokens: TokensFile | null }) {
  const manifest = useStore((s) => s.manifest)
  const meta = manifest?.frames.find((f) => f.id === frame)
  useCensusVersion()
  useEffect(() => {
    void loadCensus(frame)
  }, [frame])
  const contrast = useMemo(() => audit.contrast.filter((c) => c.frame === frame).sort((a, b) => a.ratio - b.ratio), [audit, frame])
  const off = offTokenInFrame(frame, audit)
  const counts = audit.perFrame[frame]
  const loaded = !!censusRows(frame)
  const theme = meta?.theme ?? ""
  return (
    <>
      <div className="lp-panel-sec">
        <div className="lp-panel-title">
          Contrast <span className="lp-panel-count">{contrast.length}</span>
          {counts ? <span className={`lp-tag ${contrast.length ? "is-bad" : "is-ok"} lp-panel-act`}>{contrast.length ? "fails AA" : "passes"}</span> : null}
        </div>
        {contrast.map((c, i) => (
          <button key={`${c.el}-${i}`} type="button" className="lp-issue" onClick={() => flash(node, [c.el])} title="Flash the element">
            <span className="lp-aa" style={{ background: c.bg, color: c.fg, fontWeight: c.weight }}>
              Aa
            </span>
            <span className="lp-issue-main">
              <span className="lp-issue-title">“{c.text || "…"}”</span>
              <span className="lp-issue-sub lp-mono">
                {c.fg} on {c.bg} · {fmtNum(c.size)}px {c.weight}
              </span>
            </span>
            <span className="lp-issue-num is-bad" title={`needs ${c.required}:1`}>
              {fmtNum(c.ratio, 2)}
            </span>
          </button>
        ))}
        {!contrast.length ? <div className="lp-panel-sub">Every text element in this frame passes WCAG AA.</div> : null}
      </div>
      <div className="lp-panel-sec">
        <div className="lp-panel-title">
          Off-token colors <span className="lp-panel-count">{loaded ? off.length : counts?.offToken ?? "…"}</span>
        </div>
        {!loaded ? <div className="lp-panel-sub">Loading the frame census…</div> : null}
        {off.map((o) => {
          const near = nearestColorToken(tokens, theme, o.value)
          return (
            <button key={o.value} type="button" className="lp-issue" onClick={() => flash(node, o.els)} title={`Flash ${plural(o.els.length, "element")}`}>
              <span className="lp-chip" style={{ background: o.value }} />
              <span className="lp-issue-main">
                <span className="lp-issue-title lp-mono" style={{ fontSize: 11 }}>
                  {o.value} <span style={{ color: "var(--ui-fg-3)" }}>· {[...o.props].join(", ")}</span>
                </span>
                <span className="lp-issue-sub">{near ? (near.delta < 0.02 ? `≈ ${near.name} (ΔE ${fmtNum(near.delta, 3)})` : `nearest ${near.name} · ΔE ${fmtNum(near.delta, 2)}`) : "no close token"}</span>
              </span>
              <span className="lp-issue-num">{o.els.length}</span>
            </button>
          )
        })}
        {loaded && !off.length ? <div className="lp-panel-sub">All colors in this frame come from tokens.</div> : null}
      </div>
    </>
  )
}
