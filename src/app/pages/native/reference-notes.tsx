/**
 * A reference group's notes as text: lines with DO in green, DON'T in red, "[review]" muted.
 * Understands both short notes ("DO: one accent color") and screen-by-screen review notes
 * ("01  IMG_6207  DON'T   Clashing chips  [review]" followed by indented detail lines).
 */
import { memo } from "react"
import type { NativeNodeData } from "../../store/contract"
import { useChromeTheme } from "./common"

export const NOTES_PAD = 32

export type NoteKind = "heading" | "section" | "do" | "dont" | "detail" | "text" | "gap"

export interface NoteLine {
  kind: NoteKind
  text: string
  /** "01 IMG_6207" prefix of a screen verdict line */
  lead?: string
  review?: boolean
  /** estimated row height (wrap-aware) — the layout and the renderer share it */
  h: number
}

const LH: Record<NoteKind, number> = { heading: 40, section: 30, do: 30, dont: 30, detail: 26, text: 28, gap: 12 }
const CHAR_W: Record<NoteKind, number> = { heading: 14.5, section: 10, do: 9.2, dont: 9.2, detail: 8.6, text: 9.2, gap: 1 }
const TAG_W = 108

const DONT_RE = /(^|[\s:·-])(DON['’]?T|DO NOT)(?=$|[\s:·,-])/
const DO_RE = /(^|[\s:·-])DO(?=$|[\s:·,-])/
const REVIEW_RE = /\s*\[review\]\s*/gi

function wrapLines(text: string, width: number, kind: NoteKind): number {
  const per = Math.max(16, Math.floor(width / CHAR_W[kind]))
  return Math.max(1, Math.ceil(text.length / per))
}

/** Parse notes text into typed lines with heights for a block of `width` px. */
export function parseNotes(notes: string | undefined, width = 1080): NoteLine[] {
  const raw = (notes ?? "").replace(/\t/g, "    ").split(/\r?\n/)
  const out: NoteLine[] = []
  const textW = width - NOTES_PAD * 2
  let lastVerdict = false
  raw.forEach((line, i) => {
    const trimmed = line.trim()
    if (!trimmed) {
      if (out.length && out[out.length - 1].kind !== "gap") out.push({ kind: "gap", text: "", h: LH.gap })
      lastVerdict = false
      return
    }
    const indent = line.length - line.trimStart().length
    const review = /\[review\]/i.test(trimmed)
    let text = trimmed.replace(REVIEW_RE, " ").replace(/^[-*•]\s+/, "").trim()
    let kind: NoteKind
    let lead: string | undefined
    const dont = DONT_RE.exec(text)
    const doo = dont ? null : DO_RE.exec(text)
    const m = dont ?? doo
    if (m) {
      kind = dont ? "dont" : "do"
      const before = text.slice(0, m.index + m[1].length).replace(/[\s:·-]+$/, "").trim()
      const after = text.slice(m.index + m[0].length).replace(/^[\s:·,–—-]+/, "").trim()
      lead = before || undefined
      text = after || before
      if (!after) lead = undefined
      lastVerdict = true
    } else if (indent >= 6 && lastVerdict) {
      kind = "detail"
    } else if (out.filter((l) => l.kind !== "gap").length === 0 && raw.filter((l) => l.trim()).length > 1) {
      kind = "heading"
      text = text.replace(/^#+\s*/, "")
      lastVerdict = false
    } else if (/^[A-Z0-9 &/·'’-]{4,40}$/.test(text) && /[A-Z]{3}/.test(text)) {
      kind = "section"
      lastVerdict = false
    } else {
      kind = "text"
      text = text.replace(/^#+\s*/, "")
      lastVerdict = false
    }
    const avail = kind === "do" || kind === "dont" || kind === "detail" ? textW - TAG_W : textW
    const full = lead ? `${lead}  ${text}` : text
    const h = LH[kind] + (wrapLines(full, avail, kind) - 1) * (LH[kind] - 4) + (kind === "section" && i > 0 ? 10 : 0)
    out.push({ kind, text, lead, review, h })
  })
  while (out.length && out[out.length - 1].kind === "gap") out.pop()
  return out
}

export function measureNotes(notes: string | undefined, width: number): { w: number; h: number } {
  const lines = parseNotes(notes, width)
  if (!lines.length) return { w: width, h: 0 }
  return { w: width, h: Math.ceil(lines.reduce((s, l) => s + l.h, 0) + NOTES_PAD * 2) }
}

export interface ScreenVerdict {
  /** 1-based ordinal ("01") */
  n?: number
  /** "IMG_6207" */
  name?: string
  verdict: "DO" | "DON'T"
  review: boolean
}

/** Verdicts per screen from review notes ("01  IMG_6207  DO  …"), for image captions. */
export function screenVerdicts(notes: string | undefined): ScreenVerdict[] {
  const out: ScreenVerdict[] = []
  for (const line of (notes ?? "").split(/\r?\n/)) {
    const m = /^\s*(\d{1,3})\s+(\S+)\s+(DON['’]?T|DO)\b/.exec(line)
    if (!m) continue
    out.push({ n: parseInt(m[1], 10), name: m[2], verdict: m[3].startsWith("DON") ? "DON'T" : "DO", review: /\[review\]/i.test(line) })
  }
  return out
}

export const ReferenceNotes = memo(function ReferenceNotes({ node, notes }: { node: NativeNodeData; notes?: string }) {
  const theme = useChromeTheme()
  const lines = parseNotes(notes, node.w)
  return (
    <div className="nb nb-refnotes" data-nb-theme={theme} style={{ width: node.w, height: node.h, padding: NOTES_PAD }}>
      {lines.map((l, i) =>
        l.kind === "gap" ? (
          <div key={i} style={{ height: l.h }} />
        ) : (
          <div key={i} className={`nb-refnote nb-refnote--${l.kind}${l.review ? " is-review" : ""}`} style={{ minHeight: l.h }}>
            {l.kind === "do" ? <span className="nb-refnote-tag">DO</span> : null}
            {l.kind === "dont" ? <span className="nb-refnote-tag">DON’T</span> : null}
            {l.kind === "detail" ? <span className="nb-refnote-indent" /> : null}
            <span className="nb-refnote-text">
              {l.lead ? <span className="nb-refnote-lead">{l.lead}</span> : null}
              {l.text}
              {l.review ? <span className="nb-refnote-review">review</span> : null}
            </span>
          </div>
        ),
      )}
    </div>
  )
})
