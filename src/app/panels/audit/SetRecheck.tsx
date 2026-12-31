/**
 * The audit is measured on the captured tokens. With a token set active the board repaints, so the
 * Audit tab says so, and offers an estimate: each recorded contrast failure is mapped to the tokens its
 * text and background paint from (census token references, through aliases) and recomputed with the
 * set's values. Failures the set would CREATE elsewhere are not visible this way — a re-capture is the
 * real check, and the panel says that too.
 */
import { useState } from "react"
import { parseFrameId } from "../../../shared/ids"
import { contrastRatio, normalizeColor } from "../../../shared/color"
import type { AuditReport, CensusRow, ContrastIssue, TokensFile, TokenSet } from "../../../shared/types"
import { useStore } from "../../store"
import { fetchCensus, cachedCensusRows } from "../../lib/api"
import { resolveToken, tokenMap } from "../../lib/overrides"
import { goToOccurrence } from "../../pages/native/frame-data"
import { fmtInt } from "../../pages/native/format"

interface Recheck {
  total: number
  fixed: number
  better: number
  worse: number
  unchanged: number
  unmapped: number
  rows: { issue: ContrastIssue; fg: string; bg: string; ratio: number }[]
}

function closure(direct: string[], theme: string, tokens: TokensFile): Set<string> {
  const map = tokenMap(tokens)
  const out = new Set<string>()
  const stack = [...direct]
  while (stack.length && out.size < 64) {
    const n = stack.pop()!
    if (out.has(n)) continue
    out.add(n)
    const v = map.get(n)?.values[theme]?.declared ?? ""
    const re = /var\(\s*(--[\w-]+)/g
    let m: RegExpExecArray | null
    while ((m = re.exec(v))) stack.push(m[1])
  }
  return out
}

/** The token among `names` whose captured value is `hex` in this theme (the one that paints it). */
function tokenFor(hex: string, names: Iterable<string>, theme: string, tokens: TokensFile): string | null {
  const map = tokenMap(tokens)
  for (const n of names) {
    const v = map.get(n)?.values[theme]?.resolved
    if (v && normalizeColor(v) === hex) return n
  }
  return null
}

function refsOf(row: CensusRow | undefined): string[] {
  return row ? [...(row.tv ?? []), ...(row.iv ?? [])] : []
}

async function recheck(audit: AuditReport, tokens: TokensFile, set: TokenSet): Promise<Recheck> {
  const issues = audit.contrast
  const frames = [...new Set(issues.map((i) => i.frame))]
  await Promise.all(frames.map((f) => fetchCensus(f)))
  const out: Recheck = { total: issues.length, fixed: 0, better: 0, worse: 0, unchanged: 0, unmapped: 0, rows: [] }
  for (const issue of issues) {
    const theme = parseFrameId(issue.frame)?.theme ?? tokens.themes[0]
    const rows = cachedCensusRows(issue.frame)
    const row = rows?.get(issue.el)
    let fgTok: string | null = null
    let bgTok: string | null = null
    if (row && rows) {
      fgTok = tokenFor(issue.fg, closure(refsOf(row), theme, tokens), theme, tokens)
      // the background is painted by the element or the nearest ancestor with a background
      for (let r: CensusRow | undefined = row; r && !bgTok; r = r.p ? rows.get(r.p) : undefined) {
        if (r.bg) bgTok = tokenFor(issue.bg, closure(refsOf(r), theme, tokens), theme, tokens)
      }
    }
    if (!fgTok && !bgTok) {
      out.unmapped++
      continue
    }
    const fg = fgTok ? (normalizeColor(resolveToken(fgTok, theme, tokens, set).value) ?? issue.fg) : issue.fg
    const bg = bgTok ? (normalizeColor(resolveToken(bgTok, theme, tokens, set).value) ?? issue.bg) : issue.bg
    const ratio = Math.round(contrastRatio(fg, bg) * 100) / 100
    if (fg === issue.fg && bg === issue.bg) out.unchanged++
    else if (ratio >= issue.required) out.fixed++
    else if (ratio > issue.ratio) out.better++
    else if (ratio < issue.ratio) out.worse++
    else out.unchanged++
    if (fg !== issue.fg || bg !== issue.bg) out.rows.push({ issue, fg, bg, ratio })
  }
  out.rows.sort((a, b) => b.ratio / b.issue.required - a.ratio / a.issue.required)
  return out
}

export function SetRecheck({ audit, tokens }: { audit: AuditReport; tokens: TokensFile | null }) {
  const set = useStore((s) => (s.activeSet ? (s.board.tokenSets.find((t) => t.id === s.activeSet) ?? null) : null))
  const [result, setResult] = useState<{ setId: string; at: string; r: Recheck } | null>(null)
  const [busy, setBusy] = useState(false)
  if (!set || !tokens) return null
  const current = result && result.setId === set.id && result.at === set.updatedAt ? result.r : null
  const run = async () => {
    setBusy(true)
    try {
      setResult({ setId: set.id, at: set.updatedAt, r: await recheck(audit, tokens, set) })
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="lp-panel-sec lp-setcheck">
      <div className="lp-panel-sub" style={{ color: "var(--ui-fg-2)" }}>
        These numbers are for the <b>captured tokens</b>. “{set.name}” is active on the board.
      </div>
      {current ? (
        <div className="lp-setcheck-result">
          <div>
            Of {fmtInt(current.total)} recorded failures, with “{set.name}”: <b className="is-ok">{fmtInt(current.fixed)} pass</b>
            {current.better ? <> · {fmtInt(current.better)} improve</> : null}
            {current.worse ? (
              <>
                {" "}
                · <b className="is-bad">{fmtInt(current.worse)} get worse</b>
              </>
            ) : null}{" "}
            · {fmtInt(current.unchanged + current.unmapped)} unchanged
          </div>
          {current.rows.slice(0, 8).map((x) => (
            <button key={`${x.issue.frame}:${x.issue.el}`} type="button" className="lp-setcheck-row" onClick={() => goToOccurrence({ frame: x.issue.frame, el: x.issue.el })} title={`${x.issue.text || x.issue.el}: ${x.issue.fg} on ${x.issue.bg} → ${x.fg} on ${x.bg}`}>
              <span className="lp-setcheck-sw" style={{ background: x.bg, color: x.fg }}>
                Aa
              </span>
              <span className="lp-setcheck-txt">{x.issue.text || x.issue.el}</span>
              <span className="lp-setcheck-num">
                {x.issue.ratio.toFixed(2)} → <b className={x.ratio >= x.issue.required ? "is-ok" : "is-bad"}>{x.ratio.toFixed(2)}</b>
              </span>
            </button>
          ))}
          <div className="lp-panel-sub">Estimate from the tokens each text paints from. Failures the set would create elsewhere are not detected — re-capture to confirm.</div>
        </div>
      ) : (
        <button type="button" className="lp-link" disabled={busy} onClick={() => void run()}>
          {busy ? "Re-checking…" : "Re-check contrast with this set"}
        </button>
      )}
    </div>
  )
}
