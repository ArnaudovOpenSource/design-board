/**
 * Foundations page boards: one board per color token group, type styles in use, radius, shadow and
 * spacing. Each board exports a `measure…` used by pages/foundations.ts so node sizes and the
 * rendered content agree without DOM measuring.
 */
import { memo, useEffect, useMemo } from "react"
import type { AuditReport, TokenEntry, TokensFile, TypeUsage, ValueUsage } from "../../../shared/types"
import { luminance, normalizeColor, readableOn } from "../../../shared/color"
import type { NativeNodeData } from "../../store/contract"
import { useStore } from "../../store"
import { Board, Pill, TOP, PAD, inner } from "./common"
import { bare, cssFamily, fmtInt, fmtNum, gcd, groupTitle, plural, prettyFamily, px, weightName } from "./format"
import { censusRow, goToOccurrence, loadCensus, useCapturedFonts, useCensusVersion } from "./frame-data"
import { MORE_GROUP, addedTokens, aliasOf, colorBoards, colorDisplay, fmtOklch, overrideOf, themeOrder } from "./token-data"
import type { TokenSet } from "../../../shared/types"

// ── shared ──────────────────────────────────────────────────────────────────

function useTokenContext() {
  const tokens = useStore((s) => s.tokens)
  const activeId = useStore((s) => s.activeSet)
  const sets = useStore((s) => s.board.tokenSets)
  const manifestThemes = useStore((s) => s.manifest?.themes)
  const set = useMemo(() => (activeId ? (sets.find((x) => x.id === activeId) ?? null) : null), [activeId, sets])
  const themes = useMemo(() => themeOrder(tokens, Object.keys(manifestThemes ?? {})), [tokens, manifestThemes])
  const themeLabel = (t: string) => manifestThemes?.[t]?.label ?? groupTitle(t)
  return { tokens, set, themes, themeLabel }
}

// ── color groups ────────────────────────────────────────────────────────────

export const COLOR_BOARD_W = 1600
const COLOR_COLS = 5
const COLOR_GAP = 24
const COLOR_CARD_H = 300
const COLOR_CARD_W = (inner(COLOR_BOARD_W) - COLOR_GAP * (COLOR_COLS - 1)) / COLOR_COLS

export function measureColorGroup(count: number): { w: number; h: number } {
  const rows = Math.max(1, Math.ceil(count / COLOR_COLS))
  return { w: COLOR_BOARD_W, h: TOP + rows * COLOR_CARD_H + (rows - 1) * COLOR_GAP + PAD }
}

/** Short label for a scoped selector: ":where([data-sonner-toaster])" → "[data-sonner-toaster]" */
function selectorLabel(sel: string): string {
  const s = sel.replace(/:where\(([^()]*)\)/g, "$1").replace(/\\/g, "").trim()
  return s.length > 28 ? s.slice(0, 27) + "…" : s
}

function ColorCard({ token, themes, themeLabel, set, showGroup }: { token: TokenEntry; themes: string[]; themeLabel: (t: string) => string; set: TokenSet | null; showGroup?: boolean }) {
  const cols = themes.filter((t) => token.values[t] || overrideOf(set, t, token.name))
  let per = cols.map((t) => {
    const captured = token.values[t]?.resolved
    const override = overrideOf(set, t, token.name)
    const shown = colorDisplay(override ?? captured)
    const before = override !== undefined && captured !== undefined ? colorDisplay(captured) : null
    return { theme: t, label: themeLabel(t), shown, before, overridden: override !== undefined, declared: token.values[t]?.declared }
  })
  // declared only inside component scopes (e.g. a toaster's own palette): show those values
  const scopedOnly = !per.length && !!token.scoped?.length
  if (scopedOnly) {
    per = (token.scoped ?? []).slice(0, 2).map((sc, i) => ({ theme: `scoped-${i}`, label: selectorLabel(sc.selector), shown: colorDisplay(sc.declared), before: null, overridden: false, declared: sc.declared }))
  }
  const allSame = !scopedOnly && per.length > 1 && per.every((p) => p.shown.hex === per[0].shown.hex && !p.overridden && p.before === null)
  const shownCols = allSame ? [per[0]] : per
  // unused = nothing on the captured screens paints from it (older captures: no value match either)
  const unused = token.refElements !== undefined ? token.refElements === 0 : (token.refs ?? 0) === 0 && (token.usage ?? 0) === 0
  const anyOverride = per.some((p) => p.overridden)
  const open = () => {
    const st = useStore.getState()
    st.setRightTab("tokens")
    if (st.rightCollapsed) st.toggleRight()
    st.setEditingToken(token.name)
  }
  const note = scopedOnly
    ? `Scoped only · ${(token.scoped ?? []).map((x) => selectorLabel(x.selector)).join(", ")}`
    : token.scoped?.length
      ? `${plural(token.scoped.length, "scoped override")} · ${token.scoped.map((x) => selectorLabel(x.selector)).join(", ")}`
      : "\u00a0"
  return (
    <div
      className={`nb-ccard nb-click${unused ? " nb-ccard--unused" : ""}${anyOverride ? " nb-ccard--override" : ""}`}
      style={{ width: COLOR_CARD_W, height: COLOR_CARD_H }}
      onClick={open}
      title={`Edit ${token.name} in the Tokens panel (usages there)`}
    >
      <div className="nb-ccard-swatch nb-checker">
        {shownCols.map((p) => (
          <div key={p.theme} className="nb-ccard-stripe" style={{ background: p.shown.hex ? p.shown.css : "transparent", color: p.shown.hex ? readableOn(p.shown.hex) : undefined }}>
            <span className="nb-ccard-stripe-label">{allSame ? "All themes" : p.label}</span>
          </div>
        ))}
        {anyOverride ? <span className="nb-ccard-setbadge">{set?.name ?? "Token set"}</span> : null}
        {showGroup ? <span className="nb-ccard-group">{token.group}</span> : null}
      </div>
      <div className="nb-ccard-info">
        <div className="nb-ccard-name" title={token.name}>
          {token.name}
        </div>
        <div className="nb-ccard-alias" title={note}>
          {note}
        </div>
        <div className="nb-ccard-values">
          {shownCols.map((p) => {
            const alias = p.overridden ? null : aliasOf(p.declared)
            return (
              <div key={p.theme} className="nb-ccard-val">
                <div className={`nb-ccard-hex${p.overridden ? " is-new" : ""}`} title={p.shown.css}>
                  {p.shown.hex ?? (p.shown.css || "—")}
                </div>
                {p.before ? (
                  <div className="nb-ccard-was">{p.before.hex ?? p.before.css}</div>
                ) : (
                  <div className={`nb-ccard-ref${alias ? "" : " is-literal"}`}>{alias ? `→ ${bare(alias)}` : p.shown.hex ? "literal value" : "not a color"}</div>
                )}
                <div className="nb-ccard-oklch">{fmtOklch(p.shown.oklch)}</div>
              </div>
            )
          })}
        </div>
        <div className="nb-ccard-foot">
          {unused ? (
            <span className="nb-ccard-unused">Unused</span>
          ) : token.refElements !== undefined ? (
            <span title="Elements that paint from this token (directly or through other tokens)">{plural(token.refElements, "element")}</span>
          ) : (
            <span title="Elements whose color equals this value">{plural(token.usage ?? 0, "use")}</span>
          )}
          <span>{plural(token.refs ?? 0, "ref")}</span>
        </div>
      </div>
    </div>
  )
}

export const ColorGroupBoard = memo(function ColorGroupBoard({ node, group }: { node: NativeNodeData; group?: string }) {
  const { tokens, set, themes, themeLabel } = useTokenContext()
  const board = useMemo(() => colorBoards(tokens).find((b) => b.key === group), [tokens, group])
  const list = board?.tokens ?? []
  const merged = !!board?.merged
  const overridden = list.filter((t) => themes.some((th) => overrideOf(set, th, t.name) !== undefined)).length
  const unused = list.filter((t) => (t.refElements !== undefined ? !t.refElements : !t.refs && !t.usage)).length
  const groupCount = merged ? new Set(list.map((t) => t.group)).size : 1
  const scopedOnly = list.length > 0 && list.every((t) => !Object.keys(t.values).length && t.scoped?.length)
  const scopes = scopedOnly ? [...new Set(list.flatMap((t) => (t.scoped ?? []).map((x) => selectorLabel(x.selector))))].slice(0, 3).join(", ") : ""
  return (
    <Board
      node={node}
      eyebrow={merged ? `Color · ${plural(list.length, "token")} in ${plural(groupCount, "small group")}` : `Color · ${plural(list.length, "token")}`}
      title={merged ? "More color tokens" : groupTitle(group ?? "")}
      description={
        merged
          ? "Groups with fewer than four tokens, together. The chip on each swatch names its group."
          : scopedOnly
            ? `Declared only inside ${scopes} — a component's private palette, not in the theme.`
            : `${themes.map(themeLabel).join(" and ")} values side by side, with their OKLCh, census uses and var() references.`
      }
      aside={
        <div className="nb-aside-pills">
          {overridden ? <Pill tone="accent">{`${overridden} changed by “${set?.name}”`}</Pill> : null}
          {unused ? <Pill tone="warn">{`${unused} unused`}</Pill> : null}
        </div>
      }
    >
      <div className="nb-grid" style={{ gridTemplateColumns: `repeat(${COLOR_COLS}, ${COLOR_CARD_W}px)`, gap: COLOR_GAP }}>
        {list.map((t) => (
          <ColorCard key={t.name} token={t} themes={themes} themeLabel={themeLabel} set={set} showGroup={merged} />
        ))}
      </div>
    </Board>
  )
})

export const AddedTokensBoard = memo(function AddedTokensBoard({ node }: { node: NativeNodeData }) {
  const { set, themes, themeLabel } = useTokenContext()
  const list = useMemo(() => addedTokens(set, themes), [set, themes])
  return (
    <Board node={node} eyebrow={`Token set · ${plural(list.length, "new token")}`} title={`Added by “${set?.name ?? ""}”`} description="Tokens the active token set introduces — they do not exist in the captured CSS yet.">
      <div className="nb-grid" style={{ gridTemplateColumns: `repeat(${COLOR_COLS}, ${COLOR_CARD_W}px)`, gap: COLOR_GAP }}>
        {list.map((t) => (
          <ColorCard key={t.name} token={t} themes={themes} themeLabel={themeLabel} set={null} />
        ))}
      </div>
    </Board>
  )
})

export { MORE_GROUP }

// ── type styles ─────────────────────────────────────────────────────────────

export const TYPE_BOARD_W = 1600
const TYPE_META_W = 400
const PANGRAM = "The quick brown fox jumps over the lazy dog"

export function topTypeStyles(audit: AuditReport | null, max = 24): TypeUsage[] {
  return [...(audit?.type ?? [])].sort((a, b) => b.count - a.count).slice(0, max)
}

export function typeRowH(t: TypeUsage): number {
  const lh = t.lineHeight ?? t.size * 1.25
  return Math.max(76, Math.ceil(Math.min(Math.max(lh, t.size * 1.1), 132)) + 36)
}

export function measureType(audit: AuditReport | null): { w: number; h: number } {
  const rows = topTypeStyles(audit)
  const body = rows.reduce((s, t) => s + typeRowH(t), 0)
  return { w: TYPE_BOARD_W, h: TOP + Math.max(body, 120) + PAD }
}

/** Real UI text of the first loaded sample (≥ 4 chars), else a pangram. */
function useSpecimenText(t: TypeUsage): string {
  useCensusVersion()
  for (const o of t.samples) {
    const tx = censusRow(o.frame, o.el)?.tx?.trim()
    if (tx && tx.length >= 4) return tx
  }
  return PANGRAM
}

function TypeRow({ t }: { t: TypeUsage }) {
  const text = useSpecimenText(t)
  const h = typeRowH(t)
  const lh = t.lineHeight ?? t.size * 1.25
  return (
    <div className="nb-trow nb-click" style={{ height: h }} onClick={() => t.samples[0] && goToOccurrence(t.samples[0])} title="Show an occurrence">
      <div className="nb-trow-meta" style={{ width: TYPE_META_W }}>
        <div className="nb-trow-size">
          {fmtNum(t.size)}
          <span>/{t.lineHeight == null ? "normal" : fmtNum(t.lineHeight)}</span>
        </div>
        <div className="nb-trow-fam">
          {prettyFamily(t.family)} · {weightName(t.weight)} {t.weight}
          {t.letterSpacing ? ` · ${fmtNum(t.letterSpacing)} px tracking` : ""}
        </div>
        <div className="nb-trow-uses">
          {plural(t.count, "use")} · {plural(t.frames, "frame")}
        </div>
      </div>
      <div className="nb-trow-spec" style={{ fontFamily: cssFamily(t.family), fontSize: t.size, fontWeight: t.weight, lineHeight: `${lh}px`, letterSpacing: t.letterSpacing ? `${t.letterSpacing}px` : undefined }}>
        {text}
      </div>
    </div>
  )
}

export const TypeBoard = memo(function TypeBoard({ node }: { node: NativeNodeData }) {
  const audit = useStore((s) => s.audit)
  const rows = useMemo(() => topTypeStyles(audit), [audit])
  useCapturedFonts()
  useEffect(() => {
    const frames = new Set<string>()
    for (const t of rows) if (t.samples[0]) frames.add(t.samples[0].frame)
    for (const f of frames) void loadCensus(f)
  }, [rows])
  const families = new Set((audit?.type ?? []).map((t) => prettyFamily(t.family)))
  return (
    <Board
      node={node}
      eyebrow={`Typography · top ${rows.length} of ${audit?.type.length ?? 0} styles`}
      title="Type styles in use"
      description="Live specimens in the captured fonts, most used first. Click a row to jump to an occurrence."
      aside={
        <div className="nb-aside-pills">
          <Pill>{plural(families.size, "family", "families")}</Pill>
          <Pill tone={(audit?.summary.fontSizes ?? 0) > 12 ? "warn" : "neutral"}>{plural(audit?.summary.fontSizes ?? 0, "font size")}</Pill>
        </div>
      }
    >
      <div className="nb-trows">
        {rows.map((t, i) => (
          <TypeRow key={i} t={t} />
        ))}
        {!rows.length ? <div className="nb-empty">No text styles in the audit.</div> : null}
      </div>
    </Board>
  )
})

// ── radius ──────────────────────────────────────────────────────────────────

export const RADIUS_BOARD_W = 1600
const RT_W = 208
const RT_H = 236
const RC_W = 148
const RC_H = 184
const SUB_H = 44
const SECTION_GAP = 56

const radiusTokensOf = (tokens: TokensFile | null) =>
  (tokens?.tokens ?? []).filter((t) => t.category === "radius").sort((a, b) => radiusPx(a) - radiusPx(b))
function radiusPx(t: TokenEntry): number {
  const v = Object.values(t.values)[0]?.resolved ?? ""
  const n = px(v)
  return Number.isNaN(n) ? 9999 : n
}
const radiiInUse = (audit: AuditReport | null) =>
  [...(audit?.radii ?? [])].sort((a, b) => (px(a.value.split(" ")[0]) || 0) - (px(b.value.split(" ")[0]) || 0) || a.value.localeCompare(b.value))

const colsFor = (cardW: number, gap: number, w = inner(RADIUS_BOARD_W)) => Math.max(1, Math.floor((w + gap) / (cardW + gap)))
const rowsH = (n: number, cols: number, cardH: number, gap: number) => {
  const rows = Math.ceil(n / cols)
  return rows ? rows * cardH + (rows - 1) * gap : 0
}

export function measureRadius(tokens: TokensFile | null, audit: AuditReport | null): { w: number; h: number } {
  const t = radiusTokensOf(tokens).length
  const u = radiiInUse(audit).length
  let body = 0
  if (t) body += SUB_H + rowsH(t, colsFor(RT_W, 24), RT_H, 24)
  if (u) body += (body ? SECTION_GAP : 0) + SUB_H + rowsH(u, colsFor(RC_W, 16), RC_H, 16)
  return { w: RADIUS_BOARD_W, h: TOP + Math.max(body, 120) + PAD }
}

/** CSS radius value for a census radius ("999 999 999 999" or "999px") — capped so pills read as pills. */
function radiusCss(v: string): string {
  return v
    .split(/\s+/)
    .map((p) => (Number.isNaN(px(p)) ? p : `${Math.min(px(p), 999)}px`))
    .join(" ")
}

export const RadiusBoard = memo(function RadiusBoard({ node }: { node: NativeNodeData }) {
  const { tokens, set, themes } = useTokenContext()
  const audit = useStore((s) => s.audit)
  const toks = useMemo(() => radiusTokensOf(tokens), [tokens])
  const used = useMemo(() => radiiInUse(audit), [audit])
  const off = used.filter((r) => !r.onScale)
  const offUses = off.reduce((s, r) => s + r.count, 0)
  const allUses = used.reduce((s, r) => s + r.count, 0)
  return (
    <Board
      node={node}
      eyebrow={`Shape · ${plural(toks.length, "token")} · ${plural(used.length, "value")} in use`}
      title="Corner radius"
      description={off.length ? `${off.length} of ${used.length} radii in use match no token — ${fmtInt(offUses)} of ${fmtInt(allUses)} elements.` : "Every radius in use matches a token."}
    >
      {toks.length ? (
        <>
          <div className="nb-sub" style={{ height: SUB_H }}>
            Tokens
          </div>
          <div className="nb-grid" style={{ gridTemplateColumns: `repeat(${colsFor(RT_W, 24)}, ${RT_W}px)`, gap: 24 }}>
            {toks.map((t) => {
              const th = themes[0]
              const captured = t.values[th]?.resolved ?? Object.values(t.values)[0]?.resolved ?? ""
              const override = overrideOf(set, th, t.name)
              const shown = override ?? captured
              const declared = t.values[th]?.declared
              return (
                <div key={t.name} className="nb-rcard" style={{ width: RT_W, height: RT_H }}>
                  <div className="nb-rcard-stage">
                    <div className="nb-rcard-demo" style={{ borderRadius: shown }} />
                  </div>
                  <div className="nb-rcard-name">{t.name}</div>
                  <div className="nb-rcard-val">
                    {override !== undefined ? (
                      <>
                        <span className="is-new">{shown}</span> <s>{captured}</s>
                      </>
                    ) : (
                      <>
                        {captured}
                        {declared && declared !== captured ? <span className="nb-muted"> = {declared}</span> : null}
                      </>
                    )}
                  </div>
                  <div className="nb-rcard-uses">
                    {plural(t.usage ?? 0, "use")} · {plural(t.refs ?? 0, "ref")}
                  </div>
                </div>
              )
            })}
          </div>
        </>
      ) : null}
      {used.length ? (
        <>
          <div className="nb-sub" style={{ height: SUB_H, marginTop: toks.length ? SECTION_GAP : 0 }}>
            In use <span className="nb-sub-note">— click a value to see where</span>
          </div>
          <div className="nb-grid" style={{ gridTemplateColumns: `repeat(${colsFor(RC_W, 16)}, ${RC_W}px)`, gap: 16 }}>
            {used.map((r) => (
              <RadiusChip key={r.value} r={r} />
            ))}
          </div>
        </>
      ) : null}
    </Board>
  )
})

function RadiusChip({ r }: { r: ValueUsage }) {
  return (
    <div className={`nb-rchip nb-click${r.onScale ? "" : " is-off"}`} style={{ width: RC_W, height: RC_H }} onClick={() => r.samples[0] && goToOccurrence(r.samples[0])} title="Show an occurrence">
      <div className="nb-rchip-demo" style={{ borderRadius: radiusCss(r.value) }} />
      <div className="nb-rchip-val">{r.value.replace(/(\d)px/g, "$1")}</div>
      <div className="nb-rchip-count">{plural(r.count, "use")}</div>
      <div className={`nb-rchip-tag${r.onScale ? "" : " is-off"}`}>{r.onScale ? (r.tokens?.[0] ?? "token") : "off-token"}</div>
    </div>
  )
}

// ── shadow ──────────────────────────────────────────────────────────────────

export const SHADOW_BOARD_W = 1600
const ST_COLS = 3
const ST_W = (inner(SHADOW_BOARD_W) - 24 * (ST_COLS - 1)) / ST_COLS
const ST_H = 330
const SC_COLS = 4
const SC_W = (inner(SHADOW_BOARD_W) - 24 * (SC_COLS - 1)) / SC_COLS
const SC_H = 236

const shadowTokensOf = (tokens: TokensFile | null) => (tokens?.tokens ?? []).filter((t) => t.category === "shadow")
const offShadows = (audit: AuditReport | null) => (audit?.shadows ?? []).filter((s) => !s.onScale)

export function measureShadow(tokens: TokensFile | null, audit: AuditReport | null): { w: number; h: number } {
  const t = shadowTokensOf(tokens).length
  const o = offShadows(audit).length
  let body = 0
  if (t) body += SUB_H + rowsH(t, ST_COLS, ST_H, 24)
  if (o) body += (body ? SECTION_GAP : 0) + SUB_H + rowsH(o, SC_COLS, SC_H, 24)
  return { w: SHADOW_BOARD_W, h: TOP + Math.max(body, 120) + PAD }
}

/** Light or dark stage for a shadow, by the luminance of its first color. */
function stageFor(shadow: string): "light" | "dark" {
  const m = /#[0-9a-f]{3,8}\b|rgba?\([^)]*\)|hsla?\([^)]*\)|oklch\([^)]*\)/i.exec(shadow)
  const c = m ? normalizeColor(m[0]) : null
  return c && luminance(c) > 0.5 ? "dark" : "light"
}

export const ShadowBoard = memo(function ShadowBoard({ node }: { node: NativeNodeData }) {
  const { tokens, set, themes, themeLabel } = useTokenContext()
  const audit = useStore((s) => s.audit)
  const toks = useMemo(() => shadowTokensOf(tokens), [tokens])
  const off = useMemo(() => offShadows(audit), [audit])
  const manifestThemes = useStore((s) => s.manifest?.themes)
  return (
    <Board
      node={node}
      eyebrow={`Elevation · ${plural(toks.length, "token")} · ${plural(audit?.shadows.length ?? 0, "shadow")} in use`}
      title="Shadows"
      description={off.length ? `${plural(off.length, "shadow")} in use that no token defines.` : "Every shadow in use comes from a token."}
    >
      {toks.length ? (
        <>
          <div className="nb-sub" style={{ height: SUB_H }}>
            Tokens
          </div>
          <div className="nb-grid" style={{ gridTemplateColumns: `repeat(${ST_COLS}, ${ST_W}px)`, gap: 24 }}>
            {toks.map((t) => (
              <div key={t.name} className="nb-scard" style={{ width: ST_W, height: ST_H }}>
                <div className="nb-scard-stages">
                  {themes.map((th) => {
                    const captured = t.values[th]?.resolved
                    const override = overrideOf(set, th, t.name)
                    const value = override ?? captured
                    if (!value) return null
                    const dark = manifestThemes?.[th]?.colorScheme === "dark" || th === "dark"
                    return (
                      <div key={th} className={`nb-scard-stage ${dark ? "is-dark" : "is-light"}`}>
                        <div className="nb-scard-demo" style={{ boxShadow: value }} />
                        <span className="nb-scard-stage-label">{themeLabel(th)}</span>
                      </div>
                    )
                  })}
                </div>
                <div className="nb-scard-name">{t.name}</div>
                {themes.map((th) => {
                  const captured = t.values[th]?.resolved
                  const override = overrideOf(set, th, t.name)
                  if (!captured && !override) return null
                  return (
                    <div key={th} className="nb-scard-val" title={override ?? captured}>
                      <span className="nb-scard-th">{themeLabel(th)}</span>
                      {override !== undefined ? <span className="is-new">{override}</span> : captured}
                    </div>
                  )
                })}
                <div className="nb-scard-uses">
                  {plural(t.usage ?? 0, "use")} · {plural(t.refs ?? 0, "ref")}
                </div>
              </div>
            ))}
          </div>
        </>
      ) : null}
      {off.length ? (
        <>
          <div className="nb-sub" style={{ height: SUB_H, marginTop: toks.length ? SECTION_GAP : 0 }}>
            In use, not a token
          </div>
          <div className="nb-grid" style={{ gridTemplateColumns: `repeat(${SC_COLS}, ${SC_W}px)`, gap: 24 }}>
            {off.map((s) => (
              <div key={s.value} className="nb-schip nb-click" style={{ width: SC_W, height: SC_H }} onClick={() => s.samples[0] && goToOccurrence(s.samples[0])} title="Show an occurrence">
                <div className={`nb-scard-stage is-${stageFor(s.value) === "dark" ? "dark" : "light"}`}>
                  <div className="nb-scard-demo" style={{ boxShadow: s.value }} />
                </div>
                <div className="nb-schip-val" title={s.value}>
                  {s.value}
                </div>
                <div className="nb-schip-count">
                  {plural(s.count, "use")} · {plural(s.frames, "frame")}
                </div>
              </div>
            ))}
          </div>
        </>
      ) : null}
    </Board>
  )
})

// ── spacing ─────────────────────────────────────────────────────────────────

export const SPACING_BOARD_W = 1600
const PLOT_H = 380
const AXIS_H = 44

export interface SpacingSlot {
  px: number
  label: string
  count: number
  onScale: boolean
  used: boolean
  usage?: ValueUsage
}

export function spacingBase(audit: AuditReport | null): number {
  let g = 0
  for (const s of audit?.spacing ?? []) {
    const v = px(s.value)
    if (s.onScale && v > 0 && Number.isInteger(v)) g = g ? gcd(g, v) : v
  }
  return g >= 2 ? g : 4
}

export function spacingSlots(audit: AuditReport | null): SpacingSlot[] {
  const base = spacingBase(audit)
  const used = new Map<number, ValueUsage>()
  for (const s of audit?.spacing ?? []) {
    const v = px(s.value)
    if (!Number.isNaN(v)) used.set(v, s)
  }
  const max = Math.max(0, ...used.keys())
  const steps = new Set<number>()
  for (let k = 1; base * k <= Math.min(max, base * 16); k++) steps.add(base * k)
  for (const k of [20, 24, 28, 32, 40, 48, 56, 64, 80, 96]) if (base * k <= max) steps.add(base * k)
  const all = new Set<number>([...used.keys(), ...steps])
  return [...all]
    .sort((a, b) => a - b)
    .map((v) => {
      const u = used.get(v)
      return { px: v, label: fmtNum(v), count: u?.count ?? 0, onScale: u ? !!u.onScale : true, used: !!u, usage: u }
    })
}

export function measureSpacing(): { w: number; h: number } {
  return { w: SPACING_BOARD_W, h: TOP + PLOT_H + AXIS_H + PAD }
}

export function SpacingHistogram({ slots, width, height, base }: { slots: SpacingSlot[]; width: number; height: number; base: number }) {
  const max = Math.max(1, ...slots.map((s) => s.count))
  const plotW = width - 56
  const slotW = slots.length ? plotW / slots.length : plotW
  const barW = Math.max(6, Math.min(44, slotW * 0.62))
  const ticks = [0.25, 0.5, 0.75, 1].map((f) => Math.round(max * f * f))
  return (
    <div className="nb-hist" style={{ width, height: height + AXIS_H }}>
      <div className="nb-hist-plot" style={{ height }}>
        {ticks.map((t) => (
          <div key={t} className="nb-hist-grid" style={{ bottom: (Math.sqrt(t / max) * (height - 28)) | 0 }}>
            <span>{fmtInt(t)}</span>
          </div>
        ))}
        {slots.map((s, i) => {
          const h = s.count ? Math.max(4, Math.sqrt(s.count / max) * (height - 28)) : 6
          return (
            <div
              key={s.px}
              className={`nb-hist-bar${s.used ? (s.onScale ? " is-on" : " is-off") : " is-empty"}${s.usage ? " nb-click" : ""}`}
              style={{ left: i * slotW + (slotW - barW) / 2, width: barW, height: h }}
              title={s.used ? `${s.label}px · ${fmtInt(s.count)} uses${s.onScale ? "" : " · off scale"}` : `${s.label}px · scale step, unused`}
              onClick={() => s.usage?.samples[0] && goToOccurrence(s.usage.samples[0])}
            >
              {s.used ? <span className="nb-hist-count">{s.count >= 1000 ? `${fmtNum(s.count / 1000, 1)}k` : s.count}</span> : null}
            </div>
          )
        })}
      </div>
      <div className="nb-hist-axis" style={{ height: AXIS_H }}>
        {slots.map((s, i) => (
          <div key={s.px} className={`nb-hist-tick${s.used && !s.onScale ? " is-off" : ""}${s.px % (base * 4) === 0 ? " is-major" : ""}`} style={{ left: i * slotW, width: slotW }}>
            {s.label}
          </div>
        ))}
      </div>
    </div>
  )
}

export const SpacingBoard = memo(function SpacingBoard({ node }: { node: NativeNodeData }) {
  const audit = useStore((s) => s.audit)
  const slots = useMemo(() => spacingSlots(audit), [audit])
  const base = spacingBase(audit)
  const used = slots.filter((s) => s.used)
  const off = used.filter((s) => !s.onScale)
  const offUses = off.reduce((a, s) => a + s.count, 0)
  const allUses = used.reduce((a, s) => a + s.count, 0)
  return (
    <Board
      node={node}
      eyebrow={`Spacing · ${base} px scale`}
      title="Spacing in use vs the scale"
      description={`${off.length} of ${used.length} padding/gap values are off the ${base} px scale — ${fmtInt(offUses)} of ${fmtInt(allUses)} uses. Bar height ∝ √uses.`}
      aside={
        <div className="nb-legend">
          <span>
            <i className="is-on" /> On scale
          </span>
          <span>
            <i className="is-off" /> Off scale
          </span>
          <span>
            <i className="is-empty" /> Unused step
          </span>
        </div>
      }
    >
      <SpacingHistogram slots={slots} width={inner(SPACING_BOARD_W)} height={PLOT_H} base={base} />
    </Board>
  )
})

