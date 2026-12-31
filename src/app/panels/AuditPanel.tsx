/**
 * Audit tab: headline numbers (each opens its board on the Audit page); with a frame selected, that
 * frame's contrast failures and off-token colors (click → flash the element); otherwise the top
 * issues across the app.
 */
import { nodeId } from "../../shared/ids"
import { useStore } from "../store"
import { FrameIssues } from "./audit/FrameIssues"
import { TopIssues } from "./audit/TopIssues"
import { SetRecheck } from "./audit/SetRecheck"
import { fmtDateTime, fmtInt } from "../pages/native/format"
import { frameTitle } from "./comments/thread-utils"
import "./comments/annotate.css"

const BOARDS: [string, string][] = [
  ["headline", "Headline"],
  ["contrast", "Contrast"],
  ["colors", "Color census"],
  ["clusters", "Near-duplicates"],
  ["type", "Type"],
  ["font-sizes", "Font sizes"],
  ["radius", "Radius"],
  ["shadow", "Shadow"],
  ["spacing", "Spacing"],
  ["source", "Source"],
]

export function AuditPanel() {
  const audit = useStore((s) => s.audit)
  const manifest = useStore((s) => s.manifest)
  const tokens = useStore((s) => s.tokens)
  const selection = useStore((s) => s.selection)
  const entered = useStore((s) => s.entered)
  const nodes = useStore((s) => s.nodes)

  const auditPage = manifest?.pages.find((p) => p.kind === "audit")?.id
  const openBoard = (key: string) => {
    if (auditPage) useStore.getState().focusNode(nodeId.native(auditPage, key))
  }

  if (!audit) {
    return (
      <div className="lp-panel">
        <div className="lp-empty">
          <b>No audit yet</b>
          Run <code className="lp-mono">design-board audit</code> (or a capture) to measure colors, type, spacing and contrast.
        </div>
      </div>
    )
  }

  const focusId = entered ?? selection.find((id) => nodes.some((n) => n.id === id && (n.kind === "frame" || n.kind === "clip"))) ?? null
  const focus = focusId ? nodes.find((n) => n.id === focusId) : undefined
  const frame = focus && (focus.kind === "frame" || focus.kind === "clip") ? focus.frame : null

  const s = audit.summary
  const stats: { key: string; value: number; label: string; tone?: "bad" | "warn" | "ok" }[] = [
    { key: "contrast", value: s.contrastFailures, label: "contrast failures", tone: s.contrastFailures ? "bad" : "ok" },
    { key: "colors", value: s.offTokenColors, label: `off-token of ${s.distinctColors} colors`, tone: s.offTokenColors ? "bad" : "ok" },
    { key: "clusters", value: s.nearDuplicateClusters, label: "near-duplicate clusters", tone: s.nearDuplicateClusters ? "warn" : "ok" },
    { key: "source", value: s.sourceFindings, label: "source findings", tone: s.sourceFindings ? "warn" : "ok" },
    { key: "font-sizes", value: s.fontSizes, label: "font sizes" },
    { key: "type", value: s.typeStyles, label: "type styles" },
    { key: "radius", value: s.radii, label: "corner radii" },
    { key: "spacing", value: s.spacingOffScale, label: "spacing off scale", tone: s.spacingOffScale ? "warn" : "ok" },
  ]

  return (
    <div className="lp-panel">
      <div className="lp-panel-scroll lp-scroll">
        <div className="lp-panel-sec">
          <div className="lp-panel-title">
            Audit <span className="lp-panel-count">{fmtInt(s.frames)} frames · {fmtInt(s.elements)} elements</span>
          </div>
          <div className="lp-panel-sub">Generated {fmtDateTime(audit.generatedAt)} · captured tokens</div>
          <div className="lp-stats">
            {stats.map((x) => (
              <button key={x.key} type="button" className={`lp-stat${x.tone ? ` is-${x.tone}` : ""}`} onClick={() => openBoard(x.key)} title="Open the board on the Audit page">
                <b>{fmtInt(x.value)}</b>
                <span>{x.label}</span>
              </button>
            ))}
          </div>
        </div>

        <SetRecheck audit={audit} tokens={tokens} />

        {frame && focusId ? (
          <>
            <div className="lp-panel-sec">
              <div className="lp-panel-title">Selected frame</div>
              <div className="lp-panel-sub" style={{ color: "var(--ui-fg-2)" }}>
                {frameTitle(manifest, frame)}
              </div>
              <div className="lp-panel-sub lp-mono" style={{ marginTop: 2 }}>
                {frame}
              </div>
            </div>
            <FrameIssues node={focusId} frame={frame} audit={audit} tokens={tokens} />
          </>
        ) : (
          <>
            <div className="lp-panel-sec" style={{ paddingBottom: 8 }}>
              <div className="lp-panel-sub">Select a frame to see its own issues. Across the app:</div>
            </div>
            <TopIssues audit={audit} manifest={manifest} tokens={tokens} openBoard={openBoard} />
          </>
        )}

        {auditPage ? (
          <div className="lp-panel-sec">
            <div className="lp-panel-title">Audit page boards</div>
            <div className="lp-boardlinks">
              {BOARDS.map(([key, label]) => (
                <button key={key} type="button" className="lp-link" onClick={() => openBoard(key)}>
                  {label}
                </button>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  )
}
