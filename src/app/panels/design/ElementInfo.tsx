/** Design panel state (c): an element of an entered frame is selected. */
import { useEffect, useMemo, useState, type ReactNode } from "react"
import { ArrowUp, ChevronRight, Component, SunMoon, X } from "lucide-react"
import type { ElementRef } from "../../store/contract"
import type { CensusRow, TokensFile, TokenSet } from "../../../shared/types"
import { useStore } from "../../store"
import { elementRect, fetchCensus } from "../../lib/api"
import { cssIndexFor, type CssIndex, type MatchedRule } from "../../lib/css-index"
import { liveElement, useInspectTick } from "../../lib/inspect"
import { selectElement, useEditStore } from "../../lib/dom-edit"
import { displayValue, tokensMatching, useActiveSet } from "../tokens/resolve"
import { componentChain, parseShadow, readCensus, readLive, wcag, type BoxSides, type ElementStyle } from "./styles"
import { Badge, Field, Hint, HoverCard, IconBtn, PanelScroll, Row, Section, Swatch, cx, num, px } from "./ui"
import { EditSection, ForkToEdit } from "./EditSection"
import { LiveElementVariants, OpenLiveVersion } from "../../live/VariantsPanel"

export function ElementInfo({ sel }: { sel: ElementRef }) {
  const tick = useInspectTick((s) => s.tick)
  const editVersion = useEditStore((s) => s.version)
  const overrideCss = useStore((s) => s.overrideCss)
  const liveIframe = useStore((s) => s.liveFrames[sel.node])
  const node = useStore((s) => s.nodes.find((n) => n.id === sel.node))
  const frame = useStore((s) => s.manifest?.frames.find((f) => f.id === sel.frame))
  const components = useStore((s) => s.components)
  const tokens = useStore((s) => s.tokens)
  const set = useActiveSet()
  const theme = frame?.theme ?? tokens?.themes[0] ?? ""
  const proposalId = node?.kind === "frame" ? node.proposal : undefined
  const drawn = useStore((s) => !!s.board.proposals.find((p) => p.id === proposalId)?.sizes)

  const el = useMemo(() => liveElement(sel), [sel, liveIframe, tick, editVersion])
  const live = useMemo(() => (el ? readLive(el) : null), [el, tick, editVersion, overrideCss, sel.rect])
  const index = useMemo(() => (el ? cssIndexFor(el.ownerDocument) : null), [el])
  const matched = useMemo(() => (el && index ? index.matchedRules(el) : []), [el, index, tick, editVersion])
  const refs = useMemo(() => (el && index ? index.tokenRefs(el) : []), [el, index, tick, editVersion])
  const chain = useMemo(() => (el ? componentChain(el, components) : []), [el, components, editVersion])

  // census fallback when the frame is not live
  const [census, setCensus] = useState<ElementStyle | null>(null)
  useEffect(() => {
    setCensus(null)
    if (el) return
    let alive = true
    void fetchCensus(sel.frame).then((c) => {
      if (!alive || !c) return
      const rows = new Map<string, CensusRow>(c.rows.map((r) => [r.id, r]))
      const row = rows.get(sel.el)
      if (row) setCensus(readCensus(row, rows))
    })
    return () => {
      alive = false
    }
  }, [el, sel.frame, sel.el])

  const st = live ?? census
  const s = useStore.getState
  const selectEl = (target: Element | null) => {
    if (!target || !el) return
    selectElement(sel.node, el.ownerDocument, target)
  }

  // the same element in the other theme (same target, state, viewport, locale): light/dark side by side
  const twin = useStore((x) =>
    frame && !proposalId ? x.manifest?.frames.find((f) => f.target === frame.target && f.state === frame.state && f.viewport === frame.viewport && f.locale === frame.locale && f.theme !== frame.theme) : undefined,
  )
  const twinLabel = useStore((x) => (twin ? (x.manifest?.themes[twin.theme]?.label ?? twin.theme) : ""))
  const [twinStyle, setTwinStyle] = useState<ElementStyle | null>(null)
  useEffect(() => {
    setTwinStyle(null)
    if (!twin) return
    let alive = true
    void fetchCensus(twin.id).then((c) => {
      if (!alive || !c) return
      const rows = new Map<string, CensusRow>(c.rows.map((r) => [r.id, r]))
      const row = rows.get(sel.el)
      // ids follow document order: the twin element is the one with the same id and tag
      if (row && (!st || row.tag === st.tag)) setTwinStyle(readCensus(row, rows))
    })
    return () => {
      alive = false
    }
  }, [twin, sel.el, st?.tag])
  const goTwin = () => {
    if (!twin) return
    const loc = s().locateFrame(twin.id)
    if (!loc) return
    s().focusNode(loc.node, { el: sel.el, enter: true })
    void elementRect(twin.id, sel.el).then((r) => {
      if (r) useStore.getState().setSelectedEl({ node: loc.node, frame: twin.id, el: sel.el, rect: r })
    })
  }

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <header data-lp="element-header" data-el={st?.id} className="flex h-10 shrink-0 items-center gap-1 border-b border-line-soft pl-4 pr-2">
        <span className="font-mono text-[11px] text-accent-fg">&lt;{st?.tag ?? "…"}&gt;</span>
        <span className="min-w-0 flex-1 truncate text-2xs text-fg-3" title={st?.ownText}>
          {st?.ownText ? `“${st.ownText.slice(0, 60)}”` : ""}
        </span>
        {twin ? (
          <button
            type="button"
            onClick={goTwin}
            title={`Select the same element in the ${twinLabel} frame (${twin.id})`}
            className="inline-flex h-6 shrink-0 items-center gap-1 rounded-[5px] px-1.5 text-2xs font-medium text-fg-2 hover:bg-hover hover:text-fg"
          >
            <SunMoon size={12} />
            {twinLabel}
          </button>
        ) : null}
        <IconBtn label="Select parent (⇧↵)" disabled={!el?.parentElement?.hasAttribute("data-loupe-id")} onClick={() => selectEl(el?.parentElement ?? null)}>
          <ArrowUp size={13} />
        </IconBtn>
        <IconBtn label="Deselect" onClick={() => s().setSelectedEl(null)}>
          <X size={13} />
        </IconBtn>
      </header>
      <PanelScroll>
        {!st ? (
          <Section title="Element">
            <Hint>Loading…</Hint>
          </Section>
        ) : (
          <>
            {st.source === "census" ? (
              <div className="border-b border-line-soft px-4 py-2">
                <Hint>The frame is not live right now — values come from the capture census. Double-click the frame to inspect it live.</Hint>
              </div>
            ) : null}
            {node?.kind === "frame" && node.live ? <LiveElementVariants node={node} el={el} /> : null}
            {/* a drawing is there to be changed: its fields come before what is measured */}
            {el && proposalId && drawn ? <EditSection sel={sel} el={el} proposalId={proposalId} index={index} tokens={tokens} set={set} theme={theme} /> : null}
            {chain.length ? <ChainSection chain={chain} onSelect={selectEl} /> : null}
            {chain.length && !(node?.kind === "frame" && node.live) ? <OpenLiveVersion names={chain.map((c) => c.name)} theme={frame?.theme} /> : null}
            <ClassesSection st={st} index={index} el={el} matched={matched} />
            <TypographySection st={st} tokens={tokens} set={set} theme={theme} />
            <FillSection st={st} tokens={tokens} set={set} theme={theme} />
            <StrokeSection st={st} tokens={tokens} set={set} theme={theme} />
            <LayoutSection st={st} />
            {refs.length ? <TokensSection refs={refs} el={el} tokens={tokens} set={set} theme={theme} /> : null}
            {st.contrast ? <ContrastSection st={st} twin={twinStyle?.contrast ? { label: twinLabel, style: twinStyle, go: goTwin } : null} themeLabel={frame ? (useStore.getState().manifest?.themes[frame.theme]?.label ?? frame.theme) : ""} /> : null}
            {matched.length ? <RulesSection matched={matched} /> : null}
            {el && proposalId && !drawn ? <EditSection sel={sel} el={el} proposalId={proposalId} index={index} tokens={tokens} set={set} theme={theme} /> : null}
            {el && !proposalId && node?.kind === "frame" && !node.live ? <ForkToEdit frameId={sel.frame} /> : null}
          </>
        )}
      </PanelScroll>
    </div>
  )
}

// ── component chain ──────────────────────────────────────────────────────────────────────────────

function ChainSection({ chain: raw, onSelect }: { chain: ReturnType<typeof componentChain>; onSelect: (el: Element | null) => void }) {
  // the same component twice in a row (a wrapper that renders itself, owner + tree views) is one level
  const chain = raw.filter((c, i) => {
    const next = raw[i + 1]
    return !(next && next.name === c.name && (!c.root || c.root === next.root))
  })
  return (
    <Section title="Component" right={<span className="pr-1 text-2xs text-fg-3">{chain.length > 1 ? `${chain.length} levels` : null}</span>}>
      <div className="space-y-px">
        {chain.map((c, i) => {
          const inner = i === chain.length - 1
          return (
            <button
              key={`${c.name}-${i}`}
              type="button"
              disabled={!c.root}
              onClick={() => onSelect(c.root)}
              title={
                c.root
                  ? `Select the ${c.name} root${c.files.length ? `\n${c.files.join("\n")}` : ""}`
                  : `${c.name} has no element of its own around this one: it renders only its children (a provider or a fragment), or this element sits in a portal away from its DOM`
              }
              className={cx("group flex w-full items-start gap-1.5 rounded-[5px] px-1.5 py-1 text-left hover:bg-hover disabled:hover:bg-transparent", inner && "bg-accent-soft hover:bg-accent-soft")}
              style={{ paddingLeft: 6 + Math.min(i, 5) * 8 }}
            >
              <Component size={12} className={cx("mt-0.5 shrink-0", inner ? "text-accent-fg" : c.kind === "primitive" ? "text-proposal" : "text-fg-3")} />
              <span className="min-w-0 flex-1">
                <span className={cx("block truncate text-2xs font-medium", c.root ? "text-fg" : "text-fg-3")}>
                  {c.name}
                  {!c.root ? <span className="ml-1 font-normal text-fg-3">· no own DOM here</span> : null}
                </span>
                {c.files.length ? (
                  <span className="block truncate font-mono text-[10px] text-fg-3" title={c.files.join("\n")}>
                    {c.files[0]}
                    {c.files.length > 1 ? ` +${c.files.length - 1}` : ""}
                  </span>
                ) : null}
              </span>
              {c.kind ? <span className="mt-0.5 shrink-0 text-[10px] text-fg-3">{c.kind}</span> : null}
            </button>
          )
        })}
      </div>
    </Section>
  )
}

// ── tag + classes ────────────────────────────────────────────────────────────────────────────────

function ruleDecls(r: MatchedRule["rule"], max = 12) {
  return (
    <div className="mt-0.5 space-y-px font-mono text-[10.5px] leading-[15px]">
      {r.decls.slice(0, max).map((d, i) => (
        <div key={i} className="truncate pl-2" title={`${d.prop}: ${d.value}${d.important ? " !important" : ""}`}>
          <span className="text-accent-fg">{d.prop}</span>
          <span className="text-fg-3">: </span>
          <span className="text-fg">{d.value}</span>
          {d.important ? <span className="text-warn"> !important</span> : null}
        </div>
      ))}
      {r.decls.length > max ? <div className="pl-2 text-fg-3">… {r.decls.length - max} more</div> : null}
    </div>
  )
}

function ClassRules({ cls, index, matchedSet }: { cls: string; index: CssIndex | null; matchedSet: Set<unknown> }) {
  const rules = index ? index.classRules(cls) : []
  if (!index) return <div className="p-2.5 text-fg-3">The frame is not live: rules are unavailable.</div>
  if (!rules.length)
    return (
      <div className="p-2.5">
        <div className="font-mono text-[11px] text-fg">.{cls}</div>
        <div className="mt-1 text-warn">No rule for this class in the captured CSS.</div>
      </div>
    )
  return (
    <div className="max-h-[360px] overflow-y-auto p-2.5 lp-scroll">
      {rules.slice(0, 8).map((r) => (
        <div key={r.idx} className="mb-2 last:mb-0">
          <div className="flex items-start gap-1.5">
            <span className={cx("mt-1 h-1.5 w-1.5 shrink-0 rounded-full", matchedSet.has(r) ? "bg-ok" : "bg-line-strong")} title={matchedSet.has(r) ? "Applies to this element" : "Does not apply here"} />
            <span className="min-w-0 break-all font-mono text-[10.5px] leading-[15px] text-fg-2">{r.selector.length > 160 ? r.selector.slice(0, 160) + "…" : r.selector}</span>
          </div>
          {r.conditions.length || r.layer ? (
            <div className="pl-3 text-[10px] text-fg-3">{[r.layer ? `@layer ${r.layer}` : "", ...r.conditions].filter(Boolean).join(" · ")}</div>
          ) : null}
          {ruleDecls(r)}
        </div>
      ))}
      {rules.length > 8 ? <div className="text-fg-3">… {rules.length - 8} more rules</div> : null}
    </div>
  )
}

function ClassesSection({ st, index, el, matched }: { st: ElementStyle; index: CssIndex | null; el: Element | null; matched: MatchedRule[] }) {
  const matchedSet = useMemo(() => new Set<unknown>(matched.map((m) => m.rule)), [matched])
  const [all, setAll] = useState(false)
  const MAX = 28
  const list = all ? st.classes : st.classes.slice(0, MAX)
  const attrs = el ? Array.from(el.attributes).filter((a) => !a.name.startsWith("data-loupe") && a.name !== "class" && a.name !== "style" && a.name !== "contenteditable" && a.name !== "spellcheck") : []
  return (
    <Section title="Element" right={<span className="pr-1 text-2xs text-fg-3">#{st.id}</span>}>
      <div className="flex flex-wrap gap-1">
        <span className="inline-flex h-5 items-center rounded bg-accent-soft px-1.5 font-mono text-[10.5px] text-accent-fg">{st.tag}</span>
        {list.map((c) => {
          const known = !index || index.hasClass(c)
          return (
            <HoverCard key={c} width={320} className="inline-block min-w-0 max-w-full" content={() => <ClassRules cls={c} index={index} matchedSet={matchedSet} />}>
              <span
                title={`.${c}`}
                className={cx(
                  "block h-5 max-w-full cursor-default truncate rounded bg-panel-2 px-1.5 font-mono text-[10.5px] leading-5 text-fg-2 hover:bg-active hover:text-fg",
                  !known && "text-warn",
                )}
              >
                .{c}
              </span>
            </HoverCard>
          )
        })}
        {!all && st.classes.length > MAX ? (
          <button type="button" className="h-5 rounded px-1.5 text-2xs text-accent-fg hover:bg-hover" onClick={() => setAll(true)}>
            +{st.classes.length - MAX} more
          </button>
        ) : null}
      </div>
      {attrs.length ? (
        <div className="mt-1.5 space-y-px">
          {attrs.slice(0, 8).map((a) => (
            <div key={a.name} className="truncate font-mono text-[10.5px] leading-4" title={`${a.name}="${a.value}"`}>
              <span className="text-fg-3">{a.name}</span>
              <span className="text-fg-3">=</span>
              <span className="text-fg-2">"{a.value}"</span>
            </div>
          ))}
        </div>
      ) : null}
    </Section>
  )
}

// ── colors with token names ──────────────────────────────────────────────────────────────────────

export function TokenChip({ name, theme }: { name: string; theme?: string }) {
  return (
    <button
      type="button"
      onClick={() => {
        const s = useStore.getState()
        s.setRightTab("tokens")
        s.setEditingToken(name)
      }}
      title={`Show ${name} in the Tokens tab${theme ? ` (${theme})` : ""}`}
      className="inline-flex h-5 min-w-0 max-w-full items-center truncate rounded bg-accent-soft px-1.5 font-mono text-[10.5px] text-accent-fg hover:brightness-125"
    >
      {name}
    </button>
  )
}

function ColorRow({ label, hex, tokens, set, theme }: { label: string; hex: string | null; tokens: TokensFile | null; set: TokenSet | null; theme: string }) {
  if (!hex) {
    return (
      <Row label={label}>
        <Swatch color={null} />
        <span className="text-fg-3">transparent</span>
      </Row>
    )
  }
  const names = tokensMatching(hex, tokens, set, theme)
  return (
    <div className="py-0.5">
      <Row label={label}>
        <Field icon={<Swatch color={hex} size={12} />} mono>
          {hex}
        </Field>
        {names.length ? null : (
          <Badge tone="warn" title="No token resolves to this color in this theme">
            off-token
          </Badge>
        )}
      </Row>
      {names.length ? (
        <div className="flex flex-wrap gap-1 pb-1 pl-[80px]">
          {names.slice(0, 3).map((n) => (
            <TokenChip key={n} name={n} theme={theme} />
          ))}
          {names.length > 3 ? <span className="text-2xs text-fg-3">+{names.length - 3}</span> : null}
        </div>
      ) : null}
    </div>
  )
}

interface Ctx {
  st: ElementStyle
  tokens: TokensFile | null
  set: TokenSet | null
  theme: string
}

function TypographySection({ st, tokens, set, theme }: Ctx) {
  const t = st.typography
  const ls = t.letterSpacing === "normal" ? "0" : px(t.letterSpacing)
  const lh = t.lineHeight === "normal" ? "normal" : px(t.lineHeight)
  const extras = [t.style, t.transform, t.decoration, t.align ? `align ${t.align}` : ""].filter(Boolean)
  return (
    <Section title="Typography">
      <Row label="Font">
        <Field title={t.familyFull}>{t.family || "–"}</Field>
      </Row>
      <Row label="Size">
        <Field icon="Aa" title="font-size (px)">
          {num(t.size)}
        </Field>
        <Field icon="W" title="font-weight">
          {t.weight}
        </Field>
      </Row>
      <Row label="Line">
        <Field icon="↕" title="line-height (px)">
          {lh}
        </Field>
        <Field icon="|A|" title="letter-spacing (px)">
          {ls}
        </Field>
      </Row>
      <ColorRow label="Color" hex={t.color} tokens={tokens} set={set} theme={theme} />
      {extras.length ? <Hint className="pl-[80px]">{extras.join(" · ")}</Hint> : null}
    </Section>
  )
}

function FillSection({ st, tokens, set, theme }: Ctx) {
  const f = st.fill
  return (
    <Section title="Fill">
      <ColorRow label="Background" hex={f.color} tokens={tokens} set={set} theme={theme} />
      {f.image ? (
        <Row label="Image">
          <Field mono title={f.image}>
            {f.image}
          </Field>
        </Row>
      ) : null}
      {f.opacity < 1 ? (
        <Row label="Opacity">
          <Field>{Math.round(f.opacity * 100)}%</Field>
        </Row>
      ) : null}
    </Section>
  )
}

const sidesText = (s: BoxSides) => (s.t === s.r && s.r === s.b && s.b === s.l ? num(s.t) : `${num(s.t)} ${num(s.r)} ${num(s.b)} ${num(s.l)}`)

function StrokeSection({ st, tokens, set, theme }: Ctx) {
  const b = st.border
  const r = st.radius
  return (
    <Section title="Stroke · radius · effects">
      {b ? (
        <>
          <Row label="Stroke">
            <Field icon="▭">{sidesText(b.width)}</Field>
            <Field>{b.style}</Field>
          </Row>
          {b.color ? <ColorRow label="Stroke color" hex={b.color.startsWith("#") ? b.color : null} tokens={tokens} set={set} theme={theme} /> : null}
          {!b.uniform && new Set(b.colors).size > 1 ? <Hint className="pl-[80px]">sides: {b.colors.join(" · ")}</Hint> : null}
        </>
      ) : (
        <Row label="Stroke">
          <span className="text-fg-3">none</span>
        </Row>
      )}
      <Row label="Radius">
        {r ? (
          r.uniform ? (
            <Field icon="◜">{num(r.tl)}</Field>
          ) : (
            <Field icon="◜" title="top-left top-right bottom-right bottom-left">
              {num(r.tl)} {num(r.tr)} {num(r.br)} {num(r.bl)}
            </Field>
          )
        ) : (
          <span className="text-fg-3">0</span>
        )}
      </Row>
      {st.shadows.length ? (
        st.shadows.map((sh, i) => {
          const p = parseShadow(sh)
          const names = tokensMatching(p.color, tokens, set, theme)
          return (
            <Row key={i} label={i === 0 ? "Shadow" : ""} title={sh}>
              <Field icon={<Swatch color={p.color} size={12} />} title={`${sh}${names.length ? `\ncolor = ${names.join(", ")}` : ""}`}>
                {p.inset ? "inset " : ""}
                {num(p.x)} {num(p.y)} · blur {num(p.blur)}
                {p.spread ? ` · spread ${num(p.spread)}` : ""}
              </Field>
            </Row>
          )
        })
      ) : (
        <Row label="Shadow">
          <span className="text-fg-3">none</span>
        </Row>
      )}
    </Section>
  )
}

// ── layout / box model ───────────────────────────────────────────────────────────────────────────

function Layer({ label, s, tone, children }: { label: string; s: BoxSides; tone: string; children: ReactNode }) {
  const v = (n: number) => <span className={cx("tabular-nums", n ? "text-fg" : "text-fg-3")}>{n ? num(n) : "–"}</span>
  return (
    <div className="relative rounded-[4px] px-7 py-[18px]" style={{ background: tone, boxShadow: "inset 0 0 0 1px rgb(127 127 127 / 0.28)" }}>
      <span className="absolute left-1.5 top-0.5 text-[9px] uppercase tracking-[0.06em] text-fg-3">{label}</span>
      <span className="absolute left-1/2 top-0.5 -translate-x-1/2 text-[10px]">{v(s.t)}</span>
      <span className="absolute bottom-0.5 left-1/2 -translate-x-1/2 text-[10px]">{v(s.b)}</span>
      <span className="absolute left-1.5 top-1/2 -translate-y-1/2 text-[10px]">{v(s.l)}</span>
      <span className="absolute right-1.5 top-1/2 -translate-y-1/2 text-[10px]">{v(s.r)}</span>
      {children}
    </div>
  )
}

function LayoutSection({ st }: { st: ElementStyle }) {
  const L = st.layout
  const cw = Math.max(0, st.rect.w - L.padding.l - L.padding.r - L.borderW.l - L.borderW.r)
  const ch = Math.max(0, st.rect.h - L.padding.t - L.padding.b - L.borderW.t - L.borderW.b)
  const flow = [L.display, L.flexDirection, L.flexWrap].filter(Boolean).join(" · ")
  return (
    <Section title="Layout">
      <Row label="Size">
        <Field icon="W">{num(st.rect.w)}</Field>
        <Field icon="H">{num(st.rect.h)}</Field>
      </Row>
      <Row label="Position">
        <Field icon="X">{num(st.rect.x)}</Field>
        <Field icon="Y">{num(st.rect.y)}</Field>
      </Row>
      {flow ? (
        <Row label="Display">
          <Field>{flow}</Field>
        </Row>
      ) : null}
      {L.gap ? (
        <Row label="Gap">
          <Field icon="↕">{num(L.gap.row)}</Field>
          <Field icon="↔">{num(L.gap.col)}</Field>
        </Row>
      ) : null}
      {L.alignItems || L.justifyContent ? (
        <Row label="Align">
          <Field title="align-items">{L.alignItems ?? "–"}</Field>
          <Field title="justify-content">{L.justifyContent ?? "–"}</Field>
        </Row>
      ) : null}
      {L.gridTemplate ? (
        <Row label="Columns">
          <Field mono title={L.gridTemplate}>
            {L.gridTemplate}
          </Field>
        </Row>
      ) : null}
      {L.position && L.position !== "static" ? (
        <Row label="Positioning">
          <Field>{L.position}</Field>
        </Row>
      ) : null}
      {L.overflow ? (
        <Row label="Overflow">
          <Field>{L.overflow}</Field>
        </Row>
      ) : null}
      <div className="mt-2 select-none text-center">
        <Layer label="margin" s={L.margin} tone="rgb(246 178 107 / 0.13)">
          <Layer label="border" s={L.borderW} tone="rgb(253 221 155 / 0.14)">
            <Layer label="padding" s={L.padding} tone="rgb(147 196 125 / 0.16)">
              <div className="rounded-[3px] px-2 py-1.5 text-[10px] tabular-nums text-fg" style={{ background: "rgb(111 168 220 / 0.22)", boxShadow: "inset 0 0 0 1px rgb(127 127 127 / 0.28)" }}>
                {num(cw)} × {num(ch)}
              </div>
            </Layer>
          </Layer>
        </Layer>
      </div>
    </Section>
  )
}

// ── tokens referenced ────────────────────────────────────────────────────────────────────────────

const PROP_WEIGHT: [RegExp, number][] = [
  [/^color$|^-webkit-text-fill-color$/, 0],
  [/^background(-color)?$/, 1],
  [/^border.*color$|^outline-color$/, 2],
  [/^fill$|^stroke$/, 3],
  [/^box-shadow$|^--/, 4],
  [/^font|^line-height|^letter-spacing/, 5],
  [/radius/, 6],
]
const weightOf = (prop: string) => PROP_WEIGHT.find(([re]) => re.test(prop))?.[1] ?? 9

/**
 * Keep the references that matter to how the element looks: no Tailwind/Loupe internals, and no
 * border/outline/scrollbar colors the element does not actually show (universal base rules reference
 * them on every element).
 */
function relevantRefs(refs: ReturnType<CssIndex["tokenRefs"]>, el: Element | null, known: Set<string>) {
  const cs = el ? el.ownerDocument.defaultView?.getComputedStyle(el) : null
  const borderShown = !!cs && ["Top", "Right", "Bottom", "Left"].some((s) => parseFloat(cs.getPropertyValue(`border-${s.toLowerCase()}-width`)) > 0 && cs.getPropertyValue(`border-${s.toLowerCase()}-style`) !== "none")
  const outlineShown = !!cs && cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) > 0
  const scrolls = !!cs && /(auto|scroll)/.test(`${cs.overflowX} ${cs.overflowY}`)
  return refs
    .filter((r) => !/^--(tw|loupe)-/.test(r.name))
    .filter((r) => {
      if (!cs) return true
      if (/^border(-(top|right|bottom|left|block|inline)(-(start|end))?)?-color$/.test(r.prop)) return borderShown
      if (r.prop.startsWith("outline")) return outlineShown
      if (r.prop.startsWith("scrollbar")) return scrolls
      if (/^(transition|animation)/.test(r.prop)) return false
      return true
    })
    .sort((a, b) => Number(!known.has(a.name)) - Number(!known.has(b.name)) || Number(a.inherited) - Number(b.inherited) || weightOf(a.prop) - weightOf(b.prop))
}

function TokensSection({ refs: rawRefs, el, tokens, set, theme }: { refs: ReturnType<CssIndex["tokenRefs"]>; el: Element | null; tokens: TokensFile | null; set: TokenSet | null; theme: string }) {
  const [all, setAll] = useState(false)
  const known = useMemo(() => new Set([...(tokens?.tokens.map((t) => t.name) ?? []), ...Object.keys(set?.added?.[theme] ?? {})]), [tokens, set, theme])
  const refs = useMemo(() => relevantRefs(rawRefs, el, known), [rawRefs, el, known])
  if (!refs.length) return null
  const list = all ? refs : refs.slice(0, 14)
  return (
    <Section title="Tokens referenced" count={refs.length}>
      <div className="space-y-px">
        {list.map((r) => {
          const dv = displayValue(r.name, theme, tokens, set)
          const isKnown = known.has(r.name)
          return (
            <button
              key={`${r.name}|${r.prop}`}
              type="button"
              disabled={!isKnown}
              onClick={() => {
                const s = useStore.getState()
                s.setRightTab("tokens")
                s.setEditingToken(r.name)
              }}
              className="group flex h-7 w-full items-center gap-2 rounded-[5px] px-1.5 text-left hover:bg-hover disabled:hover:bg-transparent"
              title={`${r.name}: ${dv.value || "(not a captured token)"}\nused by ${r.prop}${r.inherited ? " (inherited from an ancestor)" : ""}${r.via === "inline" ? " · inline style" : ""}`}
            >
              {dv.hex ? <Swatch color={dv.hex} size={12} /> : <span className="flex h-3 w-3 shrink-0 items-center justify-center text-[9px] text-fg-3">{isKnown ? "#" : "?"}</span>}
              <span className={cx("min-w-0 flex-1 truncate font-mono text-[10.5px]", isKnown ? "text-fg" : "text-fg-3")}>{r.name}</span>
              <span className="max-w-[96px] shrink-0 truncate text-[10px] text-fg-3">
                {r.prop}
                {r.inherited ? " ↑" : ""}
              </span>
              {dv.changed ? <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" title="Changed by the active token set" /> : null}
              <ChevronRight size={12} className="shrink-0 text-fg-3 opacity-0 group-hover:opacity-100" />
            </button>
          )
        })}
      </div>
      {!all && refs.length > 14 ? (
        <button type="button" className="mt-1 text-2xs text-accent-fg hover:underline" onClick={() => setAll(true)}>
          Show all {refs.length}
        </button>
      ) : null}
    </Section>
  )
}

// ── contrast ─────────────────────────────────────────────────────────────────────────────────────

function ContrastSection({ st, twin, themeLabel }: { st: ElementStyle; twin: { label: string; style: ElementStyle; go: () => void } | null; themeLabel: string }) {
  const c = st.contrast!
  const w = wcag(c.ratio, c.large)
  const t = twin?.style.contrast
  const tw = t ? wcag(t.ratio, t.large) : null
  return (
    <Section
      title="Contrast"
      right={
        t && tw ? (
          // the same text in the other theme, from its capture census
          <button type="button" onClick={twin!.go} className="mr-1 inline-flex items-center gap-1 rounded px-1 text-2xs text-fg-3 hover:bg-hover hover:text-fg" title={`${twin!.label}: ${t.fg} on ${t.bg} — select it`}>
            <span className="h-2.5 w-2.5 rounded-sm" style={{ background: t.bg, boxShadow: `inset 0 0 0 1px rgb(127 127 127 / .35), inset 0 0 0 3px ${t.fg}` }} />
            {twin!.label} {num(t.ratio, 1)}
            <span className={tw.aa ? "text-ok" : "text-danger"}>{tw.aa ? "AA" : "✗"}</span>
          </button>
        ) : null
      }
    >
      {t ? <div className="-mt-1 mb-1 text-[10px] text-fg-3">{themeLabel}</div> : null}
      <div className="flex items-center gap-3">
        <div
          className="flex h-12 w-14 shrink-0 items-center justify-center rounded-md text-[18px] font-semibold"
          style={{ background: c.bg, color: c.fg, boxShadow: "inset 0 0 0 1px rgb(127 127 127 / 0.3)" }}
        >
          Aa
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-1">
            <span className="text-[18px] font-semibold tabular-nums leading-6 text-fg">{num(c.ratio, 2)}</span>
            <span className="text-2xs text-fg-3">: 1</span>
          </div>
          <div className="mt-0.5 flex flex-wrap gap-1">
            <Badge tone={w.aa ? "ok" : "fail"} title={`AA needs ${w.aaNeeds}:1`}>
              AA {w.aa ? "✓" : "✗"}
            </Badge>
            <Badge tone={w.aaa ? "ok" : "muted"} title={`AAA needs ${w.aaaNeeds}:1`}>
              AAA {w.aaa ? "✓" : "✗"}
            </Badge>
            {c.large ? <Badge tone="accent">large text</Badge> : null}
          </div>
        </div>
      </div>
      <Row label="Text · bg" className="mt-1">
        <Field icon={<Swatch color={c.fg} size={12} />} mono>
          {c.fg}
        </Field>
        <Field icon={<Swatch color={c.bg} size={12} />} mono>
          {c.bg}
        </Field>
      </Row>
      <Hint>
        {c.large ? "Large text (≥ 24 px, or ≥ 18.66 px bold): AA needs 3:1, AAA 4.5:1." : "Normal text: AA needs 4.5:1, AAA 7:1 (large text 3:1 / 4.5:1)."}
        {c.approximate ? " A background image sits behind the text — the ratio uses the background color." : ""}
      </Hint>
    </Section>
  )
}

// ── matched rules ────────────────────────────────────────────────────────────────────────────────

function RulesSection({ matched }: { matched: MatchedRule[] }) {
  const plain = matched.filter((m) => !m.state.length && !m.pseudoEl)
  const other = matched.filter((m) => m.state.length || m.pseudoEl)
  return (
    <Section title="CSS rules" count={matched.length} collapsible defaultOpen={false}>
      <div className="space-y-2 pb-1">
        {[...plain, ...other].slice(0, 40).map((m) => (
          <div key={m.rule.idx}>
            <div className="flex items-start gap-1.5">
              <span className="min-w-0 flex-1 break-all font-mono text-[10.5px] leading-[15px] text-fg-2">{m.part.raw.length > 140 ? m.part.raw.slice(0, 140) + "…" : m.part.raw}</span>
              {m.state.length ? <Badge tone="accent">{m.state.join(" ")}</Badge> : null}
              {m.pseudoEl ? <Badge>{m.pseudoEl}</Badge> : null}
            </div>
            <div className="text-[10px] text-fg-3">{[m.rule.source, m.rule.layer ? `@layer ${m.rule.layer}` : "", ...m.rule.conditions].filter(Boolean).join(" · ")}</div>
            {ruleDecls(m.rule, 16)}
          </div>
        ))}
        {matched.length > 40 ? <Hint>… {matched.length - 40} more</Hint> : null}
      </div>
    </Section>
  )
}
