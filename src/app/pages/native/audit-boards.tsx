/**
 * Audit page boards. The page is a 3-column grid (768 px columns, 48 px gutters, 2400 px wide):
 * headline · color census · near-duplicate clusters · type census + font sizes ·
 * radius / shadow / spacing censuses · contrast failures (backdrop + clip nodes) · source audit.
 * Every sample is clickable → the frame on its screens page, entered, element flashed.
 */
import { memo, useEffect, useMemo } from "react"
import { nodeId } from "../../../shared/ids"
import type { AuditReport, ColorUsage, Manifest, SourceRule, TypeUsage, ValueUsage } from "../../../shared/types"
import { luminance, normalizeColor, readableOn } from "../../../shared/color"
import type { NativeNodeData } from "../../store/contract"
import { useStore } from "../../store"
import { Board, PAD, Pill, SampleDots, Swatch, TOP, inner } from "./common"
import { bare, cssFamily, fmtInt, fmtNum, hueFamily, plural, prettyFamily, px, weightName } from "./format"
import { censusRow, goToNode, goToOccurrence, loadCensus, useCapturedFonts, useCensusVersion } from "./frame-data"
import { RULE_INFO, RULE_ORDER, colorByValue, colorFamilies, contrastGroups, isOffToken, levelLabel, type ContrastGroup } from "./audit-data"
import { SpacingHistogram, spacingBase, spacingSlots } from "./foundations-boards"

// ── grid ────────────────────────────────────────────────────────────────────
export const AUDIT_W = 2400
export const AUDIT_GUTTER = 48
export const AUDIT_COL = (AUDIT_W - AUDIT_GUTTER * 2) / 3
export const spanW = (cols: number) => AUDIT_COL * cols + AUDIT_GUTTER * (cols - 1)

export type AuditBoardKey = "headline" | "colors" | "clusters" | "type" | "font-sizes" | "radius" | "shadow" | "spacing" | "contrast" | "source"

export const auditNodeId = (page: string, key: AuditBoardKey) => nodeId.native(page, key)

// ── headline ────────────────────────────────────────────────────────────────
const TILE_H = 212
const TILE_GAP = 24
const TILE_COLS = 5

export function measureHeadline(): { w: number; h: number } {
  return { w: AUDIT_W, h: TOP + TILE_H * 2 + TILE_GAP + PAD }
}

interface Tile {
  key: string
  value: number
  label: string
  hint: string
  tone: "neutral" | "bad" | "warn" | "good"
  board: AuditBoardKey
}

export function headlineTiles(audit: AuditReport | null): Tile[] {
  const s = audit?.summary
  if (!s) return []
  const bad = (n: number) => (n > 0 ? "bad" : "good") as Tile["tone"]
  const warn = (n: number) => (n > 0 ? "warn" : "good") as Tile["tone"]
  return [
    { key: "colors", value: s.distinctColors, label: "Distinct colors", hint: "computed text, background, border, fill and stroke values", tone: "neutral", board: "colors" },
    { key: "off", value: s.offTokenColors, label: "Off-token colors", hint: "colors that no token resolves to in that theme", tone: bad(s.offTokenColors), board: "colors" },
    { key: "clusters", value: s.nearDuplicateClusters, label: "Near-duplicate clusters", hint: "groups of perceptually identical colors", tone: warn(s.nearDuplicateClusters), board: "clusters" },
    { key: "contrast", value: s.contrastFailures, label: "Contrast failures", hint: "text below WCAG AA against its background", tone: bad(s.contrastFailures), board: "contrast" },
    { key: "source", value: s.sourceFindings, label: "Source findings", hint: "hard-coded colors, arbitrary values, inline styles", tone: warn(s.sourceFindings), board: "source" },
    { key: "sizes", value: s.fontSizes, label: "Font sizes", hint: "distinct font sizes rendered", tone: s.fontSizes > 12 ? "warn" : "neutral", board: "font-sizes" },
    { key: "type", value: s.typeStyles, label: "Type styles", hint: "family · size · weight · line-height combinations", tone: s.typeStyles > 24 ? "warn" : "neutral", board: "type" },
    { key: "radii", value: s.radii, label: "Corner radii", hint: "distinct border-radius values", tone: s.radii > 6 ? "warn" : "neutral", board: "radius" },
    { key: "shadows", value: s.shadows, label: "Shadows", hint: "distinct box-shadow values", tone: s.shadows > 5 ? "warn" : "neutral", board: "shadow" },
    { key: "spacing", value: s.spacingOffScale, label: "Spacing off scale", hint: "padding / gap values not on the spacing scale", tone: warn(s.spacingOffScale), board: "spacing" },
  ]
}

export const AuditHeadline = memo(function AuditHeadline({ node, page }: { node: NativeNodeData; page?: string }) {
  const audit = useStore((s) => s.audit)
  const setName = useStore((s) => (s.activeSet ? s.board.tokenSets.find((t) => t.id === s.activeSet)?.name : undefined))
  const tiles = useMemo(() => headlineTiles(audit), [audit])
  const s = audit?.summary
  const tileW = (inner(AUDIT_W) - TILE_GAP * (TILE_COLS - 1)) / TILE_COLS
  return (
    <Board
      node={node}
      eyebrow={s ? `Audit · ${plural(s.frames, "frame")} · ${fmtInt(s.elements)} elements · captured tokens` : "Audit"}
      title="Where the design language drifts"
      description={
        setName
          ? `Measured on the captured tokens — not on “${setName}”, which is active on the board. The Audit tab can re-check contrast with it.`
          : "Every number links to its board below. Fix the red ones first: they are visible to every user."
      }
    >
      <div className="nb-grid" style={{ gridTemplateColumns: `repeat(${TILE_COLS}, ${tileW}px)`, gap: TILE_GAP }}>
        {tiles.map((t) => (
          <button
            key={t.key}
            type="button"
            className={`nb-tile nb-tile--${t.tone} nodrag`}
            style={{ height: TILE_H }}
            onClick={(e) => {
              e.stopPropagation()
              if (page) goToNode(auditNodeId(page, t.board))
            }}
          >
            <span className="nb-tile-value">{fmtInt(t.value)}</span>
            <span className="nb-tile-label">{t.label}</span>
            <span className="nb-tile-hint">{t.hint}</span>
            <span className="nb-tile-go">View board →</span>
          </button>
        ))}
      </div>
    </Board>
  )
})

// ── color census ────────────────────────────────────────────────────────────
// Hue families are blocks (label on top, swatch grid below) flowing left→right, wrapping.
const CC_CELL_W = 124
const CC_CELL_H = 212
const CC_ROW_GAP = 20
const CC_BLOCK_HEAD = 84
const CC_BLOCK_GAP_X = 72
const CC_BLOCK_GAP_Y = 64
const CC_AREA_W = inner(AUDIT_W)
const CC_MAX_COLS = Math.floor(CC_AREA_W / CC_CELL_W)
const CC_SWATCH_MAX = 104

export function swatchSize(count: number): number {
  return Math.round(Math.max(40, Math.min(CC_SWATCH_MAX, 40 + 21 * Math.log10(Math.max(1, count)))))
}

export interface CensusBlock {
  fam: ReturnType<typeof colorFamilies>[number]
  x: number
  y: number
  cols: number
  w: number
  h: number
}

export function colorCensusLayout(audit: AuditReport | null): { blocks: CensusBlock[]; h: number } {
  const blocks: CensusBlock[] = []
  let x = 0
  let y = 0
  let rowH = 0
  for (const fam of colorFamilies(audit)) {
    const cols = Math.min(fam.colors.length, CC_MAX_COLS)
    const rows = Math.ceil(fam.colors.length / cols)
    const w = Math.max(cols * CC_CELL_W, 280)
    const h = CC_BLOCK_HEAD + rows * CC_CELL_H + (rows - 1) * CC_ROW_GAP
    if (x > 0 && x + w > CC_AREA_W) {
      x = 0
      y += rowH + CC_BLOCK_GAP_Y
      rowH = 0
    }
    blocks.push({ fam, x, y, cols, w, h })
    x += w + CC_BLOCK_GAP_X
    rowH = Math.max(rowH, h)
  }
  return { blocks, h: blocks.length ? y + rowH : 0 }
}

export function measureColorCensus(audit: AuditReport | null): { w: number; h: number } {
  return { w: AUDIT_W, h: TOP + Math.max(colorCensusLayout(audit).h, 120) + PAD }
}

function CensusSwatch({ c }: { c: ColorUsage }) {
  const size = swatchSize(c.count)
  const off = isOffToken(c)
  return (
    <div className={`nb-cc-cell${off ? " is-off" : ""}`} style={{ width: CC_CELL_W, height: CC_CELL_H }}>
      <div className="nb-cc-stage" style={{ height: CC_SWATCH_MAX }}>
        <button
          type="button"
          className="nb-cc-swatch nodrag nb-checker"
          style={{ width: size, height: size }}
          title={`${c.value} · ${fmtInt(c.count)} uses in ${plural(c.frames, "frame")}${off ? " · off-token" : ""} — click to see one`}
          onClick={(e) => {
            e.stopPropagation()
            if (c.samples[0]) goToOccurrence(c.samples[0])
          }}
        >
          <span style={{ background: c.value }} />
        </button>
      </div>
      <div className="nb-cc-hex">{c.value}</div>
      <div className="nb-cc-count">
        {fmtInt(c.count)} · {Object.entries(c.props)
          .sort((a, b) => (b[1] ?? 0) - (a[1] ?? 0))
          .slice(0, 2)
          .map(([k]) => k)
          .join(", ")}
      </div>
      <div className="nb-cc-tokens" title={c.tokens.join(", ")}>
        {off ? <span className="nb-off">off-token</span> : c.tokens.slice(0, 2).map((t) => <div key={t}>{bare(t)}</div>)}
      </div>
      <SampleDots samples={c.samples} max={6} label={false} />
    </div>
  )
}

export const ColorCensusBoard = memo(function ColorCensusBoard({ node }: { node: NativeNodeData }) {
  const audit = useStore((s) => s.audit)
  const layout = useMemo(() => colorCensusLayout(audit), [audit])
  const off = (audit?.colors ?? []).filter(isOffToken).length
  return (
    <Board
      node={node}
      eyebrow={`Color census · ${plural(audit?.colors.length ?? 0, "color")}`}
      title="Every color in use"
      description="Grouped by hue family, light to dark. Swatch size ∝ log(uses). Token names underneath; dashed red = no token matches."
      aside={
        <div className="nb-aside-pills">
          <Pill tone={off ? "bad" : "good"}>{`${off} off-token`}</Pill>
          <Pill>{`${(audit?.colors.length ?? 0) - off} on-token`}</Pill>
        </div>
      }
    >
      {layout.blocks.map((b) => {
        const offN = b.fam.colors.filter(isOffToken).length
        return (
          <div key={b.fam.family.key} className="nb-cc-block" style={{ left: b.x, top: b.y, width: b.w, height: b.h }}>
            <div className="nb-cc-block-head" style={{ height: CC_BLOCK_HEAD }}>
              <div className="nb-cc-label-title">{b.fam.family.label}</div>
              <div className="nb-cc-label-sub">
                {plural(b.fam.colors.length, "color")}
                {offN ? <span className="nb-off"> · {offN} off-token</span> : null}
              </div>
            </div>
            <div className="nb-grid" style={{ gridTemplateColumns: `repeat(${b.cols}, ${CC_CELL_W}px)`, rowGap: CC_ROW_GAP }}>
              {b.fam.colors.map((c) => (
                <CensusSwatch key={c.value} c={c} />
              ))}
            </div>
          </div>
        )
      })}
    </Board>
  )
})

// ── near-duplicate clusters ─────────────────────────────────────────────────
const CL_COLS = 3
const CL_GAP = 28
const CL_MAX = 24
const CL_W = (inner(AUDIT_W) - CL_GAP * (CL_COLS - 1)) / CL_COLS
const CL_H = 268

/** Biggest clusters first (most uses to fix), capped. */
export function topClusters(audit: AuditReport | null) {
  return [...(audit?.colorClusters ?? [])].sort((a, b) => b.count - a.count).slice(0, CL_MAX)
}

export function measureClusters(audit: AuditReport | null): { w: number; h: number } {
  const n = topClusters(audit).length
  const rows = Math.ceil(n / CL_COLS)
  const more = (audit?.colorClusters.length ?? 0) > n ? 56 : 0
  return { w: AUDIT_W, h: TOP + (rows ? rows * CL_H + (rows - 1) * CL_GAP : 120) + more + PAD }
}

export const ClustersBoard = memo(function ClustersBoard({ node }: { node: NativeNodeData }) {
  const audit = useStore((s) => s.audit)
  const byValue = useMemo(() => colorByValue(audit), [audit])
  const all = audit?.colorClusters ?? []
  const clusters = useMemo(() => topClusters(audit), [audit])
  return (
    <Board
      node={node}
      eyebrow={`Near-duplicates · ${plural(all.length, "cluster")}${all.length > clusters.length ? ` · top ${clusters.length} by uses` : ""}`}
      title="Colors that should be one token"
      description="Perceptually indistinguishable values (ΔE OK below the audit threshold). Collapse each strip into its token."
    >
      {clusters.length ? (
        <div className="nb-grid" style={{ gridTemplateColumns: `repeat(${CL_COLS}, ${CL_W}px)`, gap: CL_GAP }}>
          {clusters.map((cl, i) => {
            const usages = cl.values.map((v) => byValue.get(v))
            const fam = usages[0] ? hueFamily(usages[0].oklch).noun : "colors"
            return (
              <div key={i} className="nb-cl" style={{ height: CL_H }}>
                <div className="nb-cl-head">
                  <div className="nb-cl-title">
                    These {cl.values.length} {fam} should be one token
                  </div>
                  <div className="nb-cl-meta">
                    ΔE {fmtNum(cl.maxDelta, 4)} · {fmtInt(cl.count)} uses{cl.tokens.length ? ` · tokens ${cl.tokens.map(bare).join(", ")}` : " · no token"}
                  </div>
                </div>
                <div className="nb-cl-strip">
                  {cl.values.slice(0, 3).map((v, k) => {
                    const u = usages[k]
                    return (
                      <button
                        key={v}
                        type="button"
                        className="nb-cl-chip nodrag"
                        title={u?.samples[0] ? "Show an occurrence" : v}
                        onClick={(e) => {
                          e.stopPropagation()
                          if (u?.samples[0]) goToOccurrence(u.samples[0])
                        }}
                      >
                        <Swatch color={v} size={[176, 92]} radius={12} />
                        <span className="nb-cl-hex">{v}</span>
                        <span className="nb-cl-count">
                          {fmtInt(u?.count ?? 0)} uses · {u && !isOffToken(u) ? <span className="nb-on">{bare(u.tokens[0])}</span> : <span className="nb-off">off-token</span>}
                        </span>
                      </button>
                    )
                  })}
                  {cl.values.length > 3 ? <span className="nb-cl-more">+{cl.values.length - 3}</span> : null}
                </div>
              </div>
            )
          })}
        </div>
      ) : (
        <div className="nb-empty">No near-duplicate colors.</div>
      )}
      {all.length > clusters.length ? <div className="nb-table-more">+{all.length - clusters.length} smaller clusters (fewer uses) — the Audit panel lists them per frame.</div> : null}
    </Board>
  )
})

// ── type census (table) ─────────────────────────────────────────────────────
const TT_HEAD_H = 44
const TT_MAX_ROWS = 60
const TT_COLS = [
  { key: "spec", label: "Specimen", w: 600 },
  { key: "size", label: "Size / line", w: 140 },
  { key: "family", label: "Family", w: 250 },
  { key: "weight", label: "Weight", w: 150 },
  { key: "track", label: "Tracking", w: 100 },
  { key: "uses", label: "Uses", w: 108 },
  { key: "frames", label: "Frames", w: 108 },
] as const

export function typeTableRows(audit: AuditReport | null): TypeUsage[] {
  return [...(audit?.type ?? [])].sort((a, b) => b.count - a.count).slice(0, TT_MAX_ROWS)
}
const ttRowH = (t: TypeUsage) => Math.max(52, Math.min(104, Math.ceil(t.lineHeight ?? t.size * 1.25) + 22))

export function measureTypeCensus(audit: AuditReport | null): { w: number; h: number } {
  const rows = typeTableRows(audit)
  const more = (audit?.type.length ?? 0) > rows.length ? 48 : 0
  return { w: spanW(2), h: TOP + TT_HEAD_H + rows.reduce((s, t) => s + ttRowH(t), 0) + more + PAD }
}

function SpecimenCell({ t }: { t: TypeUsage }) {
  useCensusVersion()
  let text = ""
  for (const o of t.samples) {
    const tx = censusRow(o.frame, o.el)?.tx?.trim()
    if (tx && tx.length >= 3) {
      text = tx
      break
    }
  }
  return (
    <div className="nb-tt-spec" style={{ fontFamily: cssFamily(t.family), fontSize: Math.min(t.size, 64), fontWeight: t.weight, letterSpacing: t.letterSpacing ? `${t.letterSpacing}px` : undefined }}>
      {text || "Aa Bb Cc 0123"}
    </div>
  )
}

export const TypeCensusBoard = memo(function TypeCensusBoard({ node }: { node: NativeNodeData }) {
  const audit = useStore((s) => s.audit)
  const rows = useMemo(() => typeTableRows(audit), [audit])
  useCapturedFonts()
  useEffect(() => {
    const frames = new Set(rows.map((t) => t.samples[0]?.frame).filter(Boolean) as string[])
    for (const f of frames) void loadCensus(f)
  }, [rows])
  const total = audit?.type.length ?? 0
  return (
    <Board
      node={node}
      eyebrow={`Type census · ${plural(total, "style")}`}
      title="Type styles"
      description={`Each distinct family · size · weight · line-height · tracking, most used first${total > rows.length ? ` (top ${rows.length})` : ""}. Click a row to see it in place.`}
    >
      <div className="nb-table">
        <div className="nb-table-head" style={{ height: TT_HEAD_H }}>
          {TT_COLS.map((c) => (
            <div key={c.key} style={{ width: c.w }} className={c.key === "uses" || c.key === "frames" ? "is-num" : undefined}>
              {c.label}
            </div>
          ))}
        </div>
        {rows.map((t, i) => (
          <div key={i} className="nb-table-row nb-click" style={{ height: ttRowH(t) }} onClick={() => t.samples[0] && goToOccurrence(t.samples[0])}>
            <div style={{ width: TT_COLS[0].w }}>
              <SpecimenCell t={t} />
            </div>
            <div style={{ width: TT_COLS[1].w }} className="nb-mono">
              {fmtNum(t.size)}/{t.lineHeight == null ? "normal" : fmtNum(t.lineHeight)}
            </div>
            <div style={{ width: TT_COLS[2].w }} className="nb-ellipsis" title={t.family}>
              {prettyFamily(t.family)}
            </div>
            <div style={{ width: TT_COLS[3].w }}>
              {weightName(t.weight)} <span className="nb-muted">{t.weight}</span>
            </div>
            <div style={{ width: TT_COLS[4].w }} className="nb-mono nb-muted">
              {t.letterSpacing ? fmtNum(t.letterSpacing) : "0"}
            </div>
            <div style={{ width: TT_COLS[5].w }} className="is-num nb-mono">
              {fmtInt(t.count)}
            </div>
            <div style={{ width: TT_COLS[6].w }} className="is-num nb-mono nb-muted">
              {fmtInt(t.frames)}
            </div>
          </div>
        ))}
        {total > rows.length ? <div className="nb-table-more">+{total - rows.length} less used styles</div> : null}
      </div>
    </Board>
  )
})

// ── font sizes (horizontal bars) ────────────────────────────────────────────
const FS_ROW_H = 40

export function measureFontSizes(audit: AuditReport | null): { w: number; h: number } {
  const n = audit?.fontSizes.length ?? 0
  return { w: AUDIT_COL, h: TOP + Math.max(n * FS_ROW_H, 120) + 56 + PAD }
}

export const FontSizesBoard = memo(function FontSizesBoard({ node }: { node: NativeNodeData }) {
  const audit = useStore((s) => s.audit)
  const sizes = useMemo(() => [...(audit?.fontSizes ?? [])].sort((a, b) => a.px - b.px), [audit])
  const max = Math.max(1, ...sizes.map((s) => s.count))
  const half = sizes.filter((s) => !Number.isInteger(s.px))
  const rare = sizes.filter((s) => s.frames <= 4)
  const barMax = inner(AUDIT_COL) - 96 - 96
  return (
    <Board node={node} eyebrow={`Font sizes · ${sizes.length}`} title="Size scale" description="Every rendered font size, smallest first.">
      <div className="nb-fs">
        {sizes.map((s) => (
          <div key={s.px} className={`nb-fs-row${Number.isInteger(s.px) ? "" : " is-half"}${s.frames <= 4 ? " is-rare" : ""}`} style={{ height: FS_ROW_H }}>
            <span className="nb-fs-px">{fmtNum(s.px)}</span>
            <span className="nb-fs-bar" style={{ width: Math.max(3, (s.count / max) * barMax) }} />
            <span className="nb-fs-count">{fmtInt(s.count)}</span>
          </div>
        ))}
      </div>
      <div className="nb-legend nb-fs-legend">
        <span>
          <i className="is-on" /> Whole px
        </span>
        <span>
          <i className="is-off" /> Fractional ({half.length})
        </span>
        <span className="nb-muted">Faded: ≤ 4 frames ({rare.length})</span>
      </div>
    </Board>
  )
})

// ── radius / shadow / spacing censuses ──────────────────────────────────────
const RC_ROW_H = 76
const SH_ROW_H = 112
const SP_ROW_H = 52

export function measureRadiusCensus(audit: AuditReport | null) {
  return { w: AUDIT_COL, h: TOP + Math.max((audit?.radii.length ?? 0) * RC_ROW_H, 120) + PAD }
}
export function measureShadowCensus(audit: AuditReport | null) {
  return { w: AUDIT_COL, h: TOP + Math.max((audit?.shadows.length ?? 0) * SH_ROW_H, 120) + PAD }
}
export function measureSpacingCensus(audit: AuditReport | null) {
  return { w: AUDIT_COL, h: TOP + 300 + 40 + Math.max((audit?.spacing.length ?? 0) * SP_ROW_H, 0) + PAD }
}

function OnBadge({ v, off = "off-token", on = "token" }: { v: ValueUsage; off?: string; on?: string }) {
  return v.onScale ? <span className="nb-badge nb-badge--on">{v.tokens?.[0] ?? on}</span> : <span className="nb-badge nb-badge--off">{off}</span>
}

export const RadiusCensusBoard = memo(function RadiusCensusBoard({ node }: { node: NativeNodeData }) {
  const audit = useStore((s) => s.audit)
  const list = audit?.radii ?? []
  const off = list.filter((r) => !r.onScale).length
  return (
    <Board node={node} eyebrow={`Radius census · ${list.length}`} title="Corner radii" description={`${off} of ${list.length} values match no radius token.`}>
      {list.map((r) => (
        <div key={r.value} className="nb-vrow" style={{ height: RC_ROW_H }}>
          <span className="nb-vrow-prev">
            <span className="nb-rad-demo" style={{ borderRadius: r.value.split(/\s+/).map((p) => (Number.isNaN(px(p)) ? p : `${Math.min(px(p), 999)}px`)).join(" ") }} />
          </span>
          <span className="nb-vrow-val nb-mono">{r.value}</span>
          <span className="nb-vrow-count">
            {fmtInt(r.count)} <span className="nb-muted">· {plural(r.frames, "frame")}</span>
          </span>
          <OnBadge v={r} />
          <SampleDots samples={r.samples} max={4} label={false} />
        </div>
      ))}
    </Board>
  )
})

export const ShadowCensusBoard = memo(function ShadowCensusBoard({ node }: { node: NativeNodeData }) {
  const audit = useStore((s) => s.audit)
  const list = audit?.shadows ?? []
  const off = list.filter((r) => !r.onScale).length
  return (
    <Board node={node} eyebrow={`Shadow census · ${list.length}`} title="Shadows" description={`${off} of ${list.length} shadows match no shadow token.`}>
      {list.map((s) => {
        const m = /#[0-9a-f]{3,8}\b|rgba?\([^)]*\)/i.exec(s.value)
        const c = m ? normalizeColor(m[0]) : null
        const dark = !!c && luminance(c) > 0.5
        return (
          <div key={s.value} className="nb-vrow nb-vrow--tall" style={{ height: SH_ROW_H }}>
            <span className={`nb-sh-stage ${dark ? "is-dark" : "is-light"}`}>
              <span className="nb-sh-demo" style={{ boxShadow: s.value }} />
            </span>
            <span className="nb-sh-text">
              <span className="nb-sh-val nb-mono" title={s.value}>
                {s.value}
              </span>
              <span className="nb-sh-meta">
                {fmtInt(s.count)} <span className="nb-muted">· {plural(s.frames, "frame")}</span> <OnBadge v={s} />
              </span>
            </span>
            <SampleDots samples={s.samples} max={4} label={false} />
          </div>
        )
      })}
    </Board>
  )
})

export const SpacingCensusBoard = memo(function SpacingCensusBoard({ node }: { node: NativeNodeData }) {
  const audit = useStore((s) => s.audit)
  const list = useMemo(() => [...(audit?.spacing ?? [])].sort((a, b) => px(a.value) - px(b.value)), [audit])
  const slots = useMemo(() => spacingSlots(audit), [audit])
  const base = spacingBase(audit)
  const max = Math.max(1, ...list.map((s) => s.count))
  const off = list.filter((s) => !s.onScale).length
  return (
    <Board node={node} eyebrow={`Spacing census · ${base} px scale`} title="Padding & gaps" description={`${off} of ${list.length} values are off the ${base} px scale.`}>
      <SpacingHistogram slots={slots} width={inner(AUDIT_COL)} height={236} base={base} />
      <div style={{ height: 40 }} />
      {list.map((s) => (
        <div key={s.value} className="nb-vrow" style={{ height: SP_ROW_H }}>
          <span className="nb-vrow-val nb-mono" style={{ width: 72 }}>
            {s.value}
          </span>
          <span className="nb-sp-bar-wrap">
            <span className={`nb-sp-bar${s.onScale ? "" : " is-off"}`} style={{ width: `${Math.max(2, (s.count / max) * 100)}%` }} />
          </span>
          <span className="nb-vrow-count" style={{ width: 64 }}>
            {fmtInt(s.count)}
          </span>
          <OnBadge v={s} off="off scale" on="on scale" />
          <SampleDots samples={s.samples} max={3} label={false} />
        </div>
      ))}
    </Board>
  )
})

// ── contrast failures (backdrop; clips are separate canvas nodes) ──────────
export const CT_COLS = 2
export const CT_GAP = 32
export const CT_CARD_W = (inner(AUDIT_W) - CT_GAP * (CT_COLS - 1)) / CT_COLS
export const CT_CARD_H = 320
export const CT_CLIP_X = 24
export const CT_CLIP_Y = 24
export const CT_CLIP_W = 600
export const CT_CLIP_H = CT_CARD_H - 48
export const CT_MAX = 40

export function measureContrast(audit: AuditReport | null, manifest: Manifest | null): { w: number; h: number; groups: number } {
  const n = Math.min(CT_MAX, contrastGroups(audit, manifest).length)
  const rows = Math.ceil(n / CT_COLS)
  const more = contrastGroups(audit, manifest).length > n ? 64 : 0
  return { w: AUDIT_W, h: TOP + (rows ? rows * CT_CARD_H + (rows - 1) * CT_GAP : 120) + more + PAD, groups: n }
}

/** Card origin (board-local px) of contrast group i. */
export function contrastCardPos(i: number): { x: number; y: number } {
  const col = i % CT_COLS
  const row = Math.floor(i / CT_COLS)
  return { x: PAD + col * (CT_CARD_W + CT_GAP), y: TOP + row * (CT_CARD_H + CT_GAP) }
}

function ContrastCard({ g, hasClip }: { g: ContrastGroup; hasClip: boolean }) {
  const fg = g.fg
  const bg = g.bg
  return (
    <div className="nb-ct" style={{ width: CT_CARD_W, height: CT_CARD_H }}>
      <div className="nb-ct-well nb-checker" style={{ left: CT_CLIP_X, top: CT_CLIP_Y, width: CT_CLIP_W, height: CT_CLIP_H }}>
        {!hasClip ? (
          <div className="nb-ct-noclip" style={{ background: bg, color: fg, fontSize: Math.max(13, Math.min(g.size, 40)), fontWeight: g.weight }}>
            {g.texts[0] || "Sample text"}
          </div>
        ) : null}
      </div>
      <div className="nb-ct-info" style={{ left: CT_CLIP_X + CT_CLIP_W + 32 }}>
        <div className="nb-ct-ratio">
          {fmtNum(g.ratio, 2)}
          <span>:1</span>
        </div>
        <div className="nb-ct-need">
          needs {g.required}:1 · {levelLabel(g.required)}
        </div>
        <div className="nb-ct-pair">
          <span className="nb-ct-preview" style={{ background: bg, color: fg, fontWeight: g.weight }}>
            Aa
          </span>
          <span className="nb-ct-swatches">
            <span>
              <Swatch color={fg} size={22} radius={6} /> <span className="nb-mono">{fg}</span> <span className="nb-muted">text</span>
            </span>
            <span>
              <Swatch color={bg} size={22} radius={6} /> <span className="nb-mono">{bg}</span> <span className="nb-muted">background</span>
            </span>
          </span>
        </div>
        <div className="nb-ct-text" title={g.texts.join(" · ")}>
          {g.texts.length ? g.texts.map((t) => `“${t}”`).join("  ") : "—"}
        </div>
        <div className="nb-ct-meta">
          {fmtNum(g.size)} px · {weightName(g.weight)} · {plural(g.count, "occurrence")} in {plural(g.frames, "frame")}
        </div>
        <SampleDots samples={g.issues.map((i) => ({ frame: i.frame, el: i.el }))} max={8} />
      </div>
    </div>
  )
}

export const ContrastBoard = memo(function ContrastBoard({ node, clips }: { node: NativeNodeData; clips?: string[] }) {
  const audit = useStore((s) => s.audit)
  const manifest = useStore((s) => s.manifest)
  const groups = useMemo(() => contrastGroups(audit, manifest), [audit, manifest])
  const shown = groups.slice(0, CT_MAX)
  const withClip = new Set(clips ?? [])
  const total = audit?.contrast.length ?? 0
  return (
    <Board
      node={node}
      eyebrow={`Contrast · ${plural(total, "failure")} · ${plural(groups.length, "color pair")}`}
      title="Text that fails WCAG AA"
      description="One card per text/background pair, worst ratio first. The crop shows the first occurrence; numbered dots open the others."
      aside={<Pill tone={total ? "bad" : "good"}>{total ? `${fmtInt(total)} failures` : "All text passes"}</Pill>}
    >
      {shown.map((g, i) => {
        const p = contrastCardPos(i)
        return (
          <div key={g.key} style={{ position: "absolute", left: p.x - PAD, top: p.y - TOP }}>
            <ContrastCard g={g} hasClip={withClip.has(g.key)} />
          </div>
        )
      })}
      {groups.length > shown.length ? (
        <div className="nb-table-more" style={{ position: "absolute", left: 0, bottom: 0 }}>
          +{groups.length - shown.length} more pairs — see the Audit panel for a selected frame.
        </div>
      ) : null}
      {!groups.length ? <div className="nb-empty">No contrast failures.</div> : null}
    </Board>
  )
})

// ── source audit ────────────────────────────────────────────────────────────
const SRC_RULES_W = 680
const SRC_ROW_H = 46
const SRC_FILE_ROWS = 15
const SRC_FIND_ROWS = 12
const SRC_FIND_H = 44

export function measureSource(audit: AuditReport | null): { w: number; h: number } {
  const rules = RULE_ORDER.filter((r) => audit?.source.byRule[r]).length
  const files = Math.min(SRC_FILE_ROWS, audit?.source.topFiles.length ?? 0)
  const finds = Math.min(SRC_FIND_ROWS, audit?.source.findings.length ?? 0)
  const top = Math.max(44 + rules * SRC_ROW_H, 44 + files * 52)
  return { w: AUDIT_W, h: TOP + top + (finds ? 64 + 44 + finds * SRC_FIND_H : 0) + PAD }
}

export const SourceBoard = memo(function SourceBoard({ node }: { node: NativeNodeData }) {
  const audit = useStore((s) => s.audit)
  const src = audit?.source
  const rules = RULE_ORDER.filter((r) => src?.byRule[r]).sort((a, b) => (src?.byRule[b] ?? 0) - (src?.byRule[a] ?? 0))
  const maxRule = Math.max(1, ...rules.map((r) => src?.byRule[r] ?? 0))
  const files = (src?.topFiles ?? []).slice(0, SRC_FILE_ROWS)
  const maxFile = Math.max(1, ...files.map((f) => f.count))
  const finds = (src?.findings ?? []).slice(0, SRC_FIND_ROWS)
  const total = src ? Object.values(src.byRule).reduce((a, b) => a + (b ?? 0), 0) : 0
  const filesW = inner(AUDIT_W) - SRC_RULES_W - 64
  return (
    <Board
      node={node}
      eyebrow={`Source · ${plural(src?.files ?? 0, "file")} scanned`}
      title="Hard-coded values in source"
      description="Static scan of the project's components: literals and arbitrary values that bypass the tokens."
      aside={<Pill tone={total ? "warn" : "good"}>{plural(total, "finding")}</Pill>}
    >
      <div className="nb-src">
        <div className="nb-src-rules" style={{ width: SRC_RULES_W }}>
          <div className="nb-sub" style={{ height: 44 }}>
            By rule
          </div>
          {rules.map((r) => (
            <div key={r} className="nb-src-rule" style={{ height: SRC_ROW_H }}>
              <span className="nb-src-rule-name">
                <i style={{ background: RULE_INFO[r].hue }} />
                {RULE_INFO[r].label}
              </span>
              <span className="nb-src-rule-bar">
                <span style={{ width: `${((src?.byRule[r] ?? 0) / maxRule) * 100}%`, background: RULE_INFO[r].hue }} />
              </span>
              <span className="nb-src-rule-count">{fmtInt(src?.byRule[r] ?? 0)}</span>
            </div>
          ))}
        </div>
        <div className="nb-src-files" style={{ width: filesW }}>
          <div className="nb-sub" style={{ height: 44 }}>
            Top files
          </div>
          {files.map((f) => (
            <div key={f.file} className="nb-src-file" style={{ height: 52 }}>
              <span className="nb-src-path nb-mono" title={f.file}>
                {f.file}
              </span>
              <span className="nb-src-stack" style={{ width: `${(f.count / maxFile) * 46}%` }}>
                {RULE_ORDER.filter((r) => f.byRule[r]).map((r) => (
                  <span key={r} title={`${RULE_INFO[r].label}: ${f.byRule[r]}`} style={{ flexGrow: f.byRule[r], background: RULE_INFO[r].hue }} />
                ))}
              </span>
              <span className="nb-src-file-count">{fmtInt(f.count)}</span>
            </div>
          ))}
        </div>
      </div>
      {finds.length ? (
        <div className="nb-src-finds" style={{ marginTop: 64 }}>
          <div className="nb-sub" style={{ height: 44 }}>
            Examples
          </div>
          {finds.map((f, i) => (
            <div key={i} className="nb-src-find" style={{ height: SRC_FIND_H }}>
              <span className="nb-src-find-rule" style={{ color: RULE_INFO[f.rule as SourceRule]?.hue }}>
                {RULE_INFO[f.rule as SourceRule]?.label ?? f.rule}
              </span>
              <span className="nb-src-find-loc nb-mono">
                {f.file}:{f.line}
              </span>
              <span className="nb-src-find-code nb-mono" title={f.text}>
                {f.text.trim()}
              </span>
            </div>
          ))}
        </div>
      ) : null}
    </Board>
  )
})

/** text color for a swatch label — used by the Audit panel too */
export const labelOn = (c: string) => readableOn(c)

/** Outline drawn over a contrast crop around the failing element (render key "audit.mark"). */
export const ContrastMark = memo(function ContrastMark({ node }: { node: NativeNodeData }) {
  return <div className="nb nb-mark" style={{ width: node.w, height: node.h }} />
})
