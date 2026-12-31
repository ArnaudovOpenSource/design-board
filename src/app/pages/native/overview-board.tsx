/** The Overview page cover: what was captured, the numbers, how to read the board, the page list. */
import { BoardMark } from "../../shell/ui"
import { capturedCount } from "../../designs/manifest"
import { memo, useMemo } from "react"
import type { Manifest, PageKind } from "../../../shared/types"
import type { NativeNodeData } from "../../store/contract"
import { useStore } from "../../store"
import { useChromeTheme } from "./common"
import { fmtDateTime, fmtInt, plural } from "./format"

export const COVER_W = 2400
const CP = 96
const HEAD_H = 300
const STATS_H = 200
const LOWER_LABEL = 64
const HOW_CARD_H = 320
const PAGE_ROW_H = 84
const SHORTCUTS_H = 64

export function measureCover(manifest: Manifest | null): { w: number; h: number } {
  const pages = manifest?.pages.length ?? 0
  const lower = Math.max(LOWER_LABEL + HOW_CARD_H * 2 + 24, LOWER_LABEL + pages * PAGE_ROW_H)
  return { w: COVER_W, h: CP + HEAD_H + 72 + STATS_H + 96 + lower + 72 + SHORTCUTS_H + CP }
}

const KIND_LABEL: Record<PageKind, string> = {
  overview: "Cover",
  foundations: "Tokens",
  components: "Components",
  screens: "Screens",
  audit: "Audit",
  references: "References",
  proposals: "Proposals",
  live: "Live components",
  changes: "Changes",
  picks: "Choose",
  drawn: "Drawn",
  beside: "Beside",
  work: "Work",
}

function Schematic({ kind }: { kind: string }) {
  switch (kind) {
    case "screens":
      return (
        <div className="nb-sch nb-sch-screens">
          {[0, 1, 2].map((r) => (
            <div key={r} className="nb-sch-row">
              <span className="nb-sch-rowlabel" />
              <span className="nb-sch-frame is-wide" />
              <span className="nb-sch-frame is-wide is-dark" />
              <span className="nb-sch-frame is-narrow" />
              <span className="nb-sch-frame is-narrow is-dark" />
            </div>
          ))}
        </div>
      )
    case "zoom":
      return (
        <div className="nb-sch nb-sch-zoom">
          <span className="nb-sch-z z1">
            <i />
          </span>
          <span className="nb-sch-z z2">
            <i />
            <i />
          </span>
          <span className="nb-sch-z z3">
            <i />
            <i />
            <i />
            <b>LIVE</b>
          </span>
        </div>
      )
    case "inspect":
      return (
        <div className="nb-sch nb-sch-inspect">
          <span className="nb-sch-page">
            <i />
            <i className="sel" />
            <i />
          </span>
          <span className="nb-sch-panel">
            <i />
            <i />
            <i />
            <i />
          </span>
        </div>
      )
    case "tokens":
      return (
        <div className="nb-sch nb-sch-tokens">
          <span className="nb-sch-dot" style={{ background: "#4f46e5" }} />
          <span className="nb-sch-dot" style={{ background: "#e2e8f0" }} />
          <span className="nb-sch-arrow">→</span>
          <span className="nb-sch-dot" style={{ background: "#2f6f4f" }} />
          <span className="nb-sch-dot" style={{ background: "#e7e1d6" }} />
        </div>
      )
    case "proposals":
      return (
        <div className="nb-sch nb-sch-proposals">
          <span className="nb-sch-page">
            <i />
            <i />
          </span>
          <span className="nb-sch-arrow">→</span>
          <span className="nb-sch-page is-edit">
            <i />
            <i className="sel" />
          </span>
        </div>
      )
    default:
      return (
        <div className="nb-sch nb-sch-comments">
          <span className="nb-sch-pin">A</span>
          <span className="nb-sch-sticky">Fix the dark sidebar</span>
        </div>
      )
  }
}

const HOW: { key: string; title: string; text: string }[] = [
  { key: "screens", title: "Screens", text: "Each screens page is split into sections (areas of the app). One row per state of a route; columns are viewport × theme for the locale picked in the toolbar." },
  { key: "zoom", title: "Zoom levels", text: "Far out you see light previews, closer sharp thumbnails (2× for phones). As soon as a picture would be magnified on your screen, the frame becomes the live, frozen DOM — real text, real CSS." },
  { key: "inspect", title: "Inspect", text: "Double-click a frame to enter it, then hover and click elements: the Design panel shows component, classes, tokens, type, box model and contrast. Esc leaves." },
  { key: "tokens", title: "Token sets", text: "Create a set in the Tokens panel and change values — every live frame updates instantly and thumbnails re-render. Switch sets from the toolbar." },
  { key: "proposals", title: "Proposals", text: "Fork any frame into an editable copy on the Proposals page: edit text, classes and styles with undo/redo. Proposals are saved next to the board." },
  { key: "comments", title: "Comments & notes", text: "C pins a comment to the canvas, a frame or an element; N drops a sticky note. The Comments panel lists threads and exports them as Markdown." },
]

const SHORTCUTS: [string, string][] = [
  ["V", "Move"],
  ["H", "Hand"],
  ["C", "Comment"],
  ["N", "Note"],
  ["⇧1", "Fit all"],
  ["⇧2", "Fit selection"],
  ["⇧0", "100%"],
  ["Double-click", "Enter frame"],
  ["Esc", "Leave"],
  ["⌘\\", "Panels"],
]

export const CoverBoard = memo(function CoverBoard({ node }: { node: NativeNodeData }) {
  const theme = useChromeTheme()
  const manifest = useStore((s) => s.manifest)
  const components = useStore((s) => s.components)
  const tokens = useStore((s) => s.tokens)
  const audit = useStore((s) => s.audit)
  const project = useStore((s) => s.project)
  const current = useStore((s) => s.page)

  const stats = useMemo(() => {
    const m = manifest
    const states = (m?.targets ?? []).reduce((a, t) => a + t.states.length, 0)
    const s = audit?.summary
    return [
      { label: "Frames", value: capturedCount(m), hint: m ? `${m.stats.failed ? `${m.stats.failed} failed · ` : ""}${plural(Object.keys(m.viewports).length, "viewport")} × ${plural(Object.keys(m.themes).length, "theme")} × ${plural(Object.keys(m.locales).length, "locale")}` : "" },
      { label: "Targets", value: m?.targets.length ?? 0, hint: "routes captured" },
      { label: "States", value: states, hint: "situations per route" },
      { label: "Components", value: components?.components.length ?? 0, hint: `${fmtInt((components?.components ?? []).reduce((a, c) => a + c.instanceCount, 0))} instances` },
      { label: "Tokens", value: tokens?.tokens.length ?? 0, hint: `${(tokens?.tokens ?? []).filter((t) => t.category === "color").length} colors` },
      { label: "Colors in use", value: s?.distinctColors ?? 0, hint: `${s?.offTokenColors ?? 0} off-token`, tone: s && s.offTokenColors ? "warn" : undefined },
      { label: "Contrast failures", value: s?.contrastFailures ?? 0, hint: "below WCAG AA", tone: s && s.contrastFailures ? "bad" : "good" },
      { label: "Source findings", value: s?.sourceFindings ?? 0, hint: "hard-coded values", tone: s && s.sourceFindings ? "warn" : "good" },
    ] as { label: string; value: number; hint: string; tone?: "bad" | "warn" | "good" }[]
  }, [manifest, components, tokens, audit])

  const frameCount = (pageId: string) => {
    const targets = new Set((manifest?.targets ?? []).filter((t) => t.page === pageId).map((t) => t.id))
    return (manifest?.frames ?? []).filter((f) => targets.has(f.target)).length
  }

  const name = manifest?.project ?? project?.name ?? "Untitled project"
  const lowerTop = CP + HEAD_H + 72 + STATS_H + 96
  const pages = manifest?.pages ?? []
  return (
    <div className="nb nb-cover" data-nb-theme={theme} style={{ width: node.w, height: node.h }}>
      <div className="nb-cover-head" style={{ left: CP, top: CP, right: CP, height: HEAD_H }}>
        <div className="nb-cover-eyebrow">
          <span className="nb-cover-logo"><BoardMark size={40} /></span>
          Design Board
        </div>
        <div className="nb-cover-title">{name}</div>
        <div className="nb-cover-meta">
          {manifest ? (
            <>
              Captured {fmtDateTime(manifest.capturedAt)} from <span className="nb-mono">{manifest.baseURL}</span>
              {audit ? <> · audited {fmtDateTime(audit.generatedAt)}</> : null}
            </>
          ) : (
            "No capture yet — run design-board capture"
          )}
        </div>
      </div>

      <div className="nb-cover-stats" style={{ left: CP, top: CP + HEAD_H + 72, right: CP, height: STATS_H }}>
        {stats.map((s) => (
          <div key={s.label} className={`nb-cover-stat${s.tone ? ` is-${s.tone}` : ""}`}>
            <div className="nb-cover-stat-value">{fmtInt(s.value)}</div>
            <div className="nb-cover-stat-label">{s.label}</div>
            <div className="nb-cover-stat-hint">{s.hint}</div>
          </div>
        ))}
      </div>

      <div className="nb-cover-how" style={{ left: CP, top: lowerTop, width: 1424 }}>
        <div className="nb-cover-label" style={{ height: LOWER_LABEL }}>
          How to read this board
        </div>
        <div className="nb-cover-how-grid">
          {HOW.map((h) => (
            <div key={h.key} className="nb-how" style={{ height: HOW_CARD_H }}>
              <Schematic kind={h.key} />
              <div className="nb-how-title">{h.title}</div>
              <div className="nb-how-text">{h.text}</div>
            </div>
          ))}
        </div>
      </div>

      <div className="nb-cover-pages" style={{ left: CP + 1424 + 96, top: lowerTop, right: CP }}>
        <div className="nb-cover-label" style={{ height: LOWER_LABEL }}>
          Pages
        </div>
        {pages.map((p, i) => {
          const n = p.kind === "screens" ? frameCount(p.id) : 0
          return (
            <button
              key={p.id}
              type="button"
              className={`nb-cover-page nodrag${p.id === current ? " is-current" : ""}`}
              style={{ height: PAGE_ROW_H }}
              onClick={(e) => {
                e.stopPropagation()
                useStore.getState().setPage(p.id)
              }}
            >
              <span className="nb-cover-page-num">{String(i + 1).padStart(2, "0")}</span>
              <span className="nb-cover-page-main">
                <span className="nb-cover-page-title">
                  {p.title}
                  <span className="nb-cover-page-kind">{KIND_LABEL[p.kind] ?? p.kind}</span>
                  {n ? <span className="nb-cover-page-count">{plural(n, "frame")}</span> : null}
                </span>
                <span className="nb-cover-page-desc">{p.description ?? ""}</span>
              </span>
              <span className="nb-cover-page-go">→</span>
            </button>
          )
        })}
      </div>

      <div className="nb-cover-keys" style={{ left: CP, right: CP, bottom: CP, height: SHORTCUTS_H }}>
        {SHORTCUTS.map(([k, label]) => (
          <span key={k} className="nb-key">
            <kbd>{k}</kbd>
            {label}
          </span>
        ))}
      </div>
    </div>
  )
})
