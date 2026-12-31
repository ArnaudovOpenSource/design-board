/** Audit panel when no frame is selected: the most important issues across the whole app. */
import { useMemo } from "react"
import type { AuditReport, Manifest, TokensFile } from "../../../shared/types"
import { goToOccurrence } from "../../pages/native/frame-data"
import { bare, fmtInt, fmtNum } from "../../pages/native/format"
import { colorByValue, contrastGroups, isOffToken } from "../../pages/native/audit-data"
import { nearestColorToken, themeOrder } from "../../pages/native/token-data"

export function TopIssues({ audit, manifest, tokens, openBoard }: { audit: AuditReport; manifest: Manifest | null; tokens: TokensFile | null; openBoard: (key: string) => void }) {
  const groups = useMemo(() => contrastGroups(audit, manifest).slice(0, 5), [audit, manifest])
  const off = useMemo(() => audit.colors.filter(isOffToken).sort((a, b) => b.count - a.count).slice(0, 6), [audit])
  const byValue = useMemo(() => colorByValue(audit), [audit])
  const theme = themeOrder(tokens, Object.keys(manifest?.themes ?? {}))[0]
  return (
    <>
      <div className="lp-panel-sec">
        <div className="lp-panel-title">
          Worst contrast <span className="lp-panel-count">{audit.contrast.length}</span>
          <button type="button" className="lp-link lp-panel-act" onClick={() => openBoard("contrast")}>
            Board →
          </button>
        </div>
        {groups.map((g) => (
          <button key={g.key} type="button" className="lp-issue" onClick={() => goToOccurrence(g.exemplar)} title="Show the first occurrence">
            <span className="lp-aa" style={{ background: g.bg, color: g.fg, fontWeight: g.weight }}>
              Aa
            </span>
            <span className="lp-issue-main">
              <span className="lp-issue-title">{g.texts.length ? g.texts.map((t) => `“${t}”`).join(" ") : "—"}</span>
              <span className="lp-issue-sub">
                {fmtInt(g.count)}× in {g.frames} frames · needs {g.required}:1
              </span>
            </span>
            <span className="lp-issue-num is-bad">{fmtNum(g.ratio, 2)}</span>
          </button>
        ))}
        {!groups.length ? <div className="lp-panel-sub">No contrast failures.</div> : null}
      </div>

      <div className="lp-panel-sec">
        <div className="lp-panel-title">
          Off-token colors <span className="lp-panel-count">{audit.summary.offTokenColors}</span>
          <button type="button" className="lp-link lp-panel-act" onClick={() => openBoard("colors")}>
            Board →
          </button>
        </div>
        {off.map((c) => {
          const near = nearestColorToken(tokens, theme, c.value)
          return (
            <button key={c.value} type="button" className="lp-issue" onClick={() => c.samples[0] && goToOccurrence(c.samples[0])} title="Show an occurrence">
              <span className="lp-chip" style={{ background: c.value }} />
              <span className="lp-issue-main">
                <span className="lp-issue-title lp-mono" style={{ fontSize: 11 }}>
                  {c.value}
                </span>
                <span className="lp-issue-sub">{near ? (near.delta < 0.02 ? `≈ ${near.name} (ΔE ${fmtNum(near.delta, 3)})` : `nearest ${near.name} · ΔE ${fmtNum(near.delta, 2)}`) : `${c.frames} frames`}</span>
              </span>
              <span className="lp-issue-num">{fmtInt(c.count)}</span>
            </button>
          )
        })}
      </div>

      {audit.colorClusters.length ? (
        <div className="lp-panel-sec">
          <div className="lp-panel-title">
            Near-duplicates <span className="lp-panel-count">{audit.colorClusters.length}</span>
            <button type="button" className="lp-link lp-panel-act" onClick={() => openBoard("clusters")}>
              Board →
            </button>
          </div>
          {audit.colorClusters.slice(0, 5).map((cl, i) => {
            const first = byValue.get(cl.values[0])
            return (
              <button key={i} type="button" className="lp-issue" onClick={() => first?.samples[0] && goToOccurrence(first.samples[0])} title="Show an occurrence">
                <span style={{ display: "flex", gap: 2 }}>
                  {cl.values.slice(0, 4).map((v) => (
                    <span key={v} className="lp-chip" style={{ background: v, width: 14 }} />
                  ))}
                </span>
                <span className="lp-issue-main">
                  <span className="lp-issue-title lp-mono" style={{ fontSize: 11 }}>
                    {cl.values.join(" ≈ ")}
                  </span>
                  <span className="lp-issue-sub">
                    ΔE {fmtNum(cl.maxDelta, 4)}
                    {cl.tokens.length ? ` · ${cl.tokens.map(bare).join(", ")}` : ""}
                  </span>
                </span>
                <span className="lp-issue-num">{fmtInt(cl.count)}</span>
              </button>
            )
          })}
        </div>
      ) : null}

      {audit.source.topFiles.length ? (
        <div className="lp-panel-sec">
          <div className="lp-panel-title">
            Hotspot files <span className="lp-panel-count">{audit.source.files}</span>
            <button type="button" className="lp-link lp-panel-act" onClick={() => openBoard("source")}>
              Board →
            </button>
          </div>
          {audit.source.topFiles.slice(0, 6).map((f) => (
            <div key={f.file} className="lp-row" title={f.file} style={{ minHeight: 24 }}>
              <span className="lp-issue-title lp-mono" style={{ flex: 1, minWidth: 0, fontSize: 10.5 }}>
                {f.file}
              </span>
              <span className="lp-issue-num">{f.count}</span>
            </div>
          ))}
        </div>
      ) : null}
    </>
  )
}
