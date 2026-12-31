/**
 * Building blocks shared by every generated board: the board shell (header + body at fixed metrics,
 * so layout functions can size nodes without measuring), page/group headers, swatches and
 * clickable occurrence dots. All boards style themselves with the `--nb-*` variables in boards.css,
 * which follow the board chrome theme (dark / light).
 */
import type { CSSProperties, ReactNode } from "react"
import type { Occurrence } from "../../../shared/types"
import type { NativeNodeData } from "../../store/contract"
import { useStore } from "../../store"
import { frameShort, goToOccurrence } from "./frame-data"
import { isTranslucentHex } from "./format"
import "./boards.css"

// ── metrics (keep in sync with boards.css) ──────────────────────────────────
export const PAD = 64
export const HEAD_H = 132
export const HEAD_GAP = 48
/** y of a board's body (content area) */
export const TOP = PAD + HEAD_H + HEAD_GAP
/** inner width of a board of width w */
export const inner = (w: number) => w - PAD * 2

export function useChromeTheme(): "dark" | "light" {
  return useStore((s) => s.uiTheme)
}

export function Board(props: {
  node: NativeNodeData
  eyebrow?: ReactNode
  title: ReactNode
  description?: ReactNode
  aside?: ReactNode
  className?: string
  children?: ReactNode
  style?: CSSProperties
  /** transparent background (content drawn straight on the canvas) */
  bare?: boolean
}) {
  const theme = useChromeTheme()
  const { node } = props
  return (
    <div
      className={`nb nb-board${props.bare ? " nb-board--bare" : ""}${props.className ? " " + props.className : ""}`}
      data-nb-theme={theme}
      style={{ width: node.w, height: node.h, ...props.style }}
    >
      <header className="nb-head">
        <div className="nb-head-main">
          {props.eyebrow ? <div className="nb-eyebrow">{props.eyebrow}</div> : <div className="nb-eyebrow">&nbsp;</div>}
          <h2 className="nb-title">{props.title}</h2>
          {props.description ? <p className="nb-desc">{props.description}</p> : null}
        </div>
        {props.aside ? <div className="nb-head-aside">{props.aside}</div> : null}
      </header>
      <div className="nb-body" style={{ top: TOP, height: node.h - TOP - PAD }}>
        {props.children}
      </div>
    </div>
  )
}

/** Small colored count pill used in board headers. */
export function Pill({ children, tone = "neutral", title }: { children: ReactNode; tone?: "neutral" | "good" | "bad" | "warn" | "accent"; title?: string }) {
  return (
    <span className={`nb-pill nb-pill--${tone}`} title={title}>
      {children}
    </span>
  )
}

/** A color chip; translucent colors sit on a checkerboard. */
export function Swatch({ color, size, radius = 10, className, style, title }: { color: string; size?: number | [number, number]; radius?: number; className?: string; style?: CSSProperties; title?: string }) {
  const [w, h] = Array.isArray(size) ? size : [size ?? 32, size ?? 32]
  const translucent = isTranslucentHex(color) || /\/\s*0?\.\d+\s*\)|rgba\(|hsla\(/.test(color)
  return (
    <span className={`nb-swatch${translucent ? " nb-checker" : ""}${className ? " " + className : ""}`} style={{ width: w, height: h, borderRadius: radius, ...style }} title={title}>
      <span style={{ background: color, borderRadius: radius }} />
    </span>
  )
}

/** Up to `max` clickable dots, one per occurrence (jump to the frame, enter, flash the element). */
export function SampleDots({ samples, max = 6, label = true }: { samples: Occurrence[]; max?: number; label?: boolean }) {
  if (!samples.length) return null
  return (
    <span className="nb-samples">
      {label ? <span className="nb-samples-label">Samples</span> : null}
      {samples.slice(0, max).map((o, i) => (
        <button
          key={`${o.frame}:${o.el}:${i}`}
          type="button"
          className="nb-sample nodrag"
          title={`Show in ${frameShort(o.frame)}`}
          onClick={(e) => {
            e.stopPropagation()
            goToOccurrence(o)
          }}
        >
          {i + 1}
        </button>
      ))}
    </span>
  )
}

/** Big transparent page heading drawn straight on the canvas (render key "page.header"). */
export function PageHeader({ node, eyebrow, title, description, stats }: { node: NativeNodeData; eyebrow?: string; title?: string; description?: string; stats?: { label: string; value: string; tone?: "good" | "bad" | "warn" | "neutral" }[] }) {
  const theme = useChromeTheme()
  return (
    <div className="nb nb-page-header" data-nb-theme={theme} style={{ width: node.w, height: node.h }}>
      {eyebrow ? <div className="nb-ph-eyebrow">{eyebrow}</div> : null}
      <div className="nb-ph-title">{title}</div>
      {description ? <div className="nb-ph-desc">{description}</div> : null}
      {stats?.length ? (
        <div className="nb-ph-stats">
          {stats.map((s) => (
            <span key={s.label} className={`nb-ph-stat nb-ph-stat--${s.tone ?? "neutral"}`}>
              <b>{s.value}</b> {s.label}
            </span>
          ))}
        </div>
      ) : null}
    </div>
  )
}
export const PAGE_HEADER_H = 340

/** A group heading between sections (render key "group.header"). */
export function GroupHeader({ node, title, description }: { node: NativeNodeData; title?: string; description?: string }) {
  const theme = useChromeTheme()
  return (
    <div className="nb nb-group-header" data-nb-theme={theme} style={{ width: node.w, height: node.h }}>
      <div className="nb-gh-title">{title}</div>
      {description ? <div className="nb-gh-desc">{description}</div> : null}
    </div>
  )
}
export const GROUP_HEADER_H = 150
