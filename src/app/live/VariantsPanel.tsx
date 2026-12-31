/**
 * The Design panel on live frames (the live components page):
 *   - a live frame selected → its story, every component in it that has design alternatives
 *     (the workbench's defineAlternatives), the story's sibling stories, and its props (args)
 *   - an element of an entered live frame selected → the same for the component that element belongs to
 *     (nearest data-ds-component root, else the React components around it that have stories)
 * Picking an alternative switches this frame (board.live.frames[slot].alts); "Apply to all live frames"
 * makes it the board-wide choice (board.live.alts). Picking a sibling story swaps the frame's story.
 * Props go through Storybook's channel and are kept with the frame. All of it is in board.json, so a
 * teammate sees the same.
 *
 * On captured frames: "Open live version" when a component around the selected element has stories.
 */
import { useEffect, useMemo, useState } from "react"
import { ArrowLeftRight, Check, ExternalLink, Globe2, Layers3, RotateCcw } from "lucide-react"
import type { BoardDoc, LiveArgValue, LiveBoardState, LiveStory, LiveThumbRequest } from "../../shared/types"
import { liveNodeId, storyViewports } from "../../shared/live"
import { useStore } from "../store"
import type { FrameNodeData } from "../store/contract"
import { Badge, Button, Hint, Row, Section } from "../panels/design/ui"
import { liveSection, titleName } from "../pages/live"
import { altComponentOf, componentNames } from "./storybook"
import { requestThumb, thumbKey, useLiveStore, type AltComponent, type ArgControl } from "./store"
import "./live.css"

// ── board edits ──────────────────────────────────────────────────────────────────────────────────

function editLive(label: string, fn: (live: LiveBoardState, board: BoardDoc) => void): void {
  useStore.getState().updateBoard(
    (d) => {
      const live: LiveBoardState = d.live ? { alts: { ...d.live.alts }, frames: { ...d.live.frames } } : { alts: {}, frames: {} }
      fn(live, d)
      for (const [k, c] of Object.entries(live.frames)) {
        const empty = !c.story && !(c.alts && Object.keys(c.alts).length) && !(c.args && Object.keys(c.args).length)
        if (empty) delete live.frames[k]
      }
      d.live = Object.keys(live.alts).length || Object.keys(live.frames).length ? live : undefined
    },
    { label },
  )
}

/** Show `alt` of `comp` in this frame only. */
function chooseForFrame(slot: string, comp: string, alt: string, label: string): void {
  editLive(`${label}: ${alt}`, (live) => {
    const c = { ...(live.frames[slot] ?? {}) }
    const alts = { ...(c.alts ?? {}) }
    const boardWide = live.alts[comp] ?? "current"
    if (alt === boardWide) delete alts[comp]
    else alts[comp] = alt
    c.alts = Object.keys(alts).length ? alts : undefined
    live.frames[slot] = c
  })
}

/** Every live frame shows `alt` of `comp` (frame-only choices of it are dropped). */
function chooseEverywhere(comp: string, alt: string, label: string): void {
  editLive(`${label} everywhere: ${alt}`, (live) => {
    if (alt === "current") delete live.alts[comp]
    else live.alts[comp] = alt
    for (const [slot, c] of Object.entries(live.frames)) {
      if (!c.alts?.[comp]) continue
      const alts = { ...c.alts }
      delete alts[comp]
      live.frames[slot] = { ...c, alts: Object.keys(alts).length ? alts : undefined }
    }
  })
}

function swapStory(slot: string, story: string, name: string): void {
  editLive(`Show ${name}`, (live) => {
    const c = { ...(live.frames[slot] ?? {}) }
    c.story = story === slot ? undefined : story
    c.args = undefined
    live.frames[slot] = c
  })
}

function setArg(slot: string, name: string, value: LiveArgValue | undefined): void {
  editLive(`Change ${name}`, (live) => {
    const c = { ...(live.frames[slot] ?? {}) }
    const args = { ...(c.args ?? {}) }
    if (value === undefined) delete args[name]
    else args[name] = value
    c.args = Object.keys(args).length ? args : undefined
    live.frames[slot] = c
  })
}

// ── thumbnails ───────────────────────────────────────────────────────────────────────────────────

function Thumb({ req }: { req: LiveThumbRequest }) {
  const key = thumbKey(req)
  const t = useLiveStore((s) => s.thumbs[key])
  const version = useLiveStore((s) => s.version)
  const err = useLiveStore((s) => s.thumbErrors[key])
  useEffect(() => {
    if (!t || t.version !== version) requestThumb(req)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, version, t?.version])
  if (t) return <img src={t.small} alt="" draggable={false} />
  return <span className="text-[10px] text-fg-3">{err ? "could not render" : "rendering…"}</span>
}

function VariantCard({ on, name, sub, everywhere, req, onPick, title }: { on: boolean; name: string; sub?: string; everywhere?: boolean; req: LiveThumbRequest; onPick(): void; title?: string }) {
  return (
    <button type="button" className="lp-variant" data-on={on ? "" : undefined} onClick={onPick} title={title ?? name} aria-pressed={on}>
      <span className="lp-variant-thumb">
        <Thumb req={req} />
        {on && (
          <span className="lp-variant-check">
            <Check size={10} strokeWidth={3} />
          </span>
        )}
        {everywhere && <span className="lp-variant-everywhere">Everywhere</span>}
      </span>
      <span className="lp-variant-name">
        <span>{name}</span>
      </span>
      {sub && <span className="lp-variant-sub">{sub}</span>}
    </button>
  )
}

// ── sections ─────────────────────────────────────────────────────────────────────────────────────

interface Ctx {
  node: FrameNodeData
  slot: string
  shown: LiveStory | undefined
  slotStory: LiveStory | undefined
}

/** The component's own stories (its title's last segment = the component name). */
function storiesOfComponent(byTitle: Map<string, LiveStory[]>, name: string): LiveStory[] {
  for (const [title, list] of byTitle) if (titleName(title) === name) return list
  return []
}

function AlternativesBlock({ ctx, comp, present }: { ctx: Ctx; comp: AltComponent; present: boolean }) {
  const live = useStore((s) => s.board.live)
  const byTitle = useLiveStore((s) => s.byTitle)
  const ref = ctx.node.live!
  const chosen = ref.alts[comp.name] ?? "current"
  const boardWide = live?.alts[comp.name] ?? "current"
  // the preview: the component's own first story when it has one (small, the component alone), else this frame
  const own = storiesOfComponent(byTitle, comp.name)[0]
  const previewStory = own?.id ?? ref.story
  const previewVp = own ? (storyViewports(own, Object.keys(useLiveStore.getState().info?.viewports ?? { desktop: 1 }))[0] ?? ref.viewport) : ref.viewport
  return (
    <div className="pb-1">
      {comp.description && <Hint className="mb-2">{comp.description}</Hint>}
      <div className="lp-variants-grid">
        {comp.alternatives.map((alt) => (
          <VariantCard
            key={alt}
            on={chosen === alt}
            name={comp.labels[alt] ?? alt}
            everywhere={boardWide === alt && alt !== "current"}
            req={{ story: previewStory, viewport: previewVp, theme: ref.theme, locale: ref.locale, ...(alt !== "current" ? { alts: { [comp.name]: alt } } : {}) }}
            onPick={() => chooseForFrame(ctx.slot, comp.name, alt, comp.label)}
            title={`Show “${comp.labels[alt] ?? alt}” in this frame`}
          />
        ))}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        {chosen !== boardWide ? (
          <Button primary onClick={() => chooseEverywhere(comp.name, chosen, comp.label)} title={`Every live frame shows “${comp.labels[chosen] ?? chosen}” for ${comp.label} — your teammates see it too`}>
            <Globe2 size={12} /> Apply to all live frames
          </Button>
        ) : boardWide !== "current" ? (
          <>
            <span className="text-2xs text-fg-3">Every live frame shows this.</span>
            <Button onClick={() => chooseEverywhere(comp.name, "current", comp.label)} title="Back to the current look on every live frame">
              <RotateCcw size={12} /> Current everywhere
            </Button>
          </>
        ) : (
          <span className="text-2xs text-fg-3">{present ? "Pick a look — this frame switches at once." : "Not on screen in this frame right now."}</span>
        )}
      </div>
    </div>
  )
}

function StoriesBlock({ ctx, stories, own }: { ctx: Ctx; stories: LiveStory[]; own: boolean }) {
  const ref = ctx.node.live!
  const s = useStore.getState
  if (!stories.length) return null
  const open = (story: LiveStory) => {
    const vps = storyViewports(story, Object.keys(useLiveStore.getState().info?.viewports ?? {}))
    s().focusNode(liveNodeId(story.id, vps.includes(ref.viewport) ? ref.viewport : (vps[0] ?? ref.viewport), ref.theme))
  }
  return (
    <div className="lp-variants-grid">
      {stories.map((st) => (
        <VariantCard
          key={st.id}
          on={own && st.id === ref.story}
          name={st.name}
          sub={own && st.id === ctx.slot && ref.story !== ctx.slot ? "this frame's story" : undefined}
          req={{ story: st.id, viewport: storyViewports(st, Object.keys(useLiveStore.getState().info?.viewports ?? {})).includes(ref.viewport) ? ref.viewport : (storyViewports(st, Object.keys(useLiveStore.getState().info?.viewports ?? {}))[0] ?? ref.viewport), theme: ref.theme, locale: ref.locale, ...(Object.keys(ref.alts).length ? { alts: ref.alts } : {}) }}
          onPick={() => (own ? swapStory(ctx.slot, st.id, st.name) : open(st))}
          title={own ? `Show “${st.name}” in this frame` : `Go to ${st.title} · ${st.name} on the board`}
        />
      ))}
    </div>
  )
}

function PropsBlock({ ctx, controls, args, initial }: { ctx: Ctx; controls: ArgControl[]; args: Record<string, unknown>; initial: Record<string, unknown> }) {
  const saved = ctx.node.live!.args ?? {}
  if (!controls.length) return <Hint>This story has no props to change.</Hint>
  return (
    <div className="space-y-0.5">
      {controls.map((c) => {
        const v = c.name in saved ? saved[c.name] : args[c.name]
        const changed = c.name in saved && saved[c.name] !== initial[c.name]
        const set = (value: LiveArgValue | undefined) => setArg(ctx.slot, c.name, value === initial[c.name] ? undefined : value)
        return (
          <Row key={c.name} label={<span className={changed ? "text-accent-fg" : undefined}>{c.name}</span>} title={c.description}>
            {c.kind === "select" ? (
              <select className="lp-select h-6 min-w-0 flex-1 rounded-[5px] bg-panel-2 px-1 text-2xs text-fg" value={String(v ?? "")} onChange={(e) => set(c.options?.find((o) => String(o) === e.target.value) ?? e.target.value)}>
                {v == null || v === "" ? <option value="">—</option> : null}
                {c.options!.map((o) => (
                  <option key={String(o)} value={String(o)}>
                    {String(o)}
                  </option>
                ))}
              </select>
            ) : c.kind === "boolean" ? (
              <label className="flex h-6 cursor-pointer items-center gap-1.5 text-2xs text-fg-2">
                <input type="checkbox" checked={v === true} onChange={(e) => set(e.target.checked)} className="accent-[var(--ui-accent)]" />
                {v === true ? "On" : "Off"}
              </label>
            ) : c.kind === "number" ? (
              <input
                type="number"
                className="h-6 min-w-0 flex-1 rounded-[5px] bg-panel-2 px-1.5 text-2xs text-fg tabular-nums"
                defaultValue={typeof v === "number" ? v : ""}
                key={`${c.name}-${String(v)}`}
                onBlur={(e) => {
                  const n = e.target.value === "" ? undefined : Number(e.target.value)
                  if (n === undefined || Number.isFinite(n)) set(n)
                }}
                onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
              />
            ) : (
              <input
                type="text"
                className="h-6 min-w-0 flex-1 rounded-[5px] bg-panel-2 px-1.5 text-2xs text-fg"
                defaultValue={typeof v === "string" ? v : ""}
                key={`${c.name}-${String(v)}`}
                onBlur={(e) => set(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
              />
            )}
          </Row>
        )
      })}
      {Object.keys(saved).length ? (
        <div className="pt-1.5">
          <Button onClick={() => editLive("Reset props", (live) => void (live.frames[ctx.slot] = { ...(live.frames[ctx.slot] ?? {}), args: undefined }))}>
            <RotateCcw size={12} /> Reset props
          </Button>
        </div>
      ) : null}
    </div>
  )
}

// ── the panels ───────────────────────────────────────────────────────────────────────────────────

function useCtx(node: FrameNodeData): Ctx {
  const stories = useLiveStore((s) => s.stories)
  const ref = node.live!
  return { node, slot: ref.slot, shown: stories.get(ref.story), slotStory: stories.get(ref.slot) }
}

function ComponentTabs({ comps, active, onPick }: { comps: AltComponent[]; active: string; onPick(name: string): void }) {
  if (comps.length < 2) return null
  return (
    <div className="lp-comp-tabs mb-2">
      {comps.map((c) => (
        <button key={c.name} type="button" className="lp-comp-tab" data-on={c.name === active ? "" : undefined} onClick={() => onPick(c.name)}>
          {c.label}
        </button>
      ))}
    </div>
  )
}

/** Frame selected (not an element): the story, its components' alternatives, sibling stories, props. */
export function LiveFrameInfo({ node }: { node: FrameNodeData }) {
  const ctx = useCtx(node)
  const ref = node.live!
  const doc = useLiveStore((s) => s.docs[node.id])
  const byTitle = useLiveStore((s) => s.byTitle)
  const manifest = useStore((s) => s.manifest)
  const isLiveNow = useStore((s) => !!s.liveFrames[node.id])
  const present = doc?.present ?? []
  // components with alternatives that are in this frame (or chosen for it)
  const comps = useMemo(() => (doc?.components ?? []).filter((c) => present.includes(c.name) || ref.alts[c.name]), [doc?.components, present, ref.alts])
  const [active, setActive] = useState<string | null>(null)
  const comp = comps.find((c) => c.name === active) ?? comps[0]
  const siblings = ctx.shown ? (byTitle.get(ctx.shown.title) ?? []) : []
  const title = ctx.shown?.title ?? ref.story
  const s = useStore.getState
  return (
    <div className="lp-scroll min-h-0 flex-1 overflow-y-auto overflow-x-hidden">
      <section className="border-b border-line-soft px-4 pb-3 pt-3">
        <div className="flex items-center gap-1.5">
          <span className="min-w-0 flex-1 truncate text-xs font-semibold text-fg" title={title}>
            {titleName(title)} · {ctx.shown?.name ?? ""}
          </span>
          <Badge tone="ok">Live</Badge>
        </div>
        <div className="mt-1 truncate text-2xs text-fg-3">
          {liveSection(title)} · {manifest?.viewports[ref.viewport]?.label ?? ref.viewport} · {manifest?.themes[ref.theme]?.label ?? ref.theme} · {ref.size.w} × {ref.size.h}
        </div>
        {ref.story !== ref.slot && ctx.slotStory ? (
          <div className="mt-2 flex items-center gap-2">
            <ArrowLeftRight size={12} className="text-fg-3" />
            <span className="min-w-0 flex-1 truncate text-2xs text-fg-2">Showing “{ctx.shown?.name}” instead of “{ctx.slotStory.name}”</span>
            <Button onClick={() => swapStory(ctx.slot, ctx.slot, ctx.slotStory!.name)}>Back</Button>
          </div>
        ) : null}
        <div className="mt-2.5 flex gap-1.5">
          <Button onClick={() => s().enter(node.id)} title="Double-click the frame: pick one part (a card, a gauge) and see its variants">
            <Layers3 size={12} /> Pick a part
          </Button>
        </div>
      </section>

      <Section title="Design alternatives" count={comps.length || undefined}>
        {!isLiveNow && !doc ? (
          <Hint>Loading the live story…</Hint>
        ) : comps.length && comp ? (
          <>
            <ComponentTabs comps={comps} active={comp.name} onPick={setActive} />
            <AlternativesBlock ctx={ctx} comp={comp} present={present.includes(comp.name)} />
          </>
        ) : (
          <Hint>Nothing in this story has design alternatives yet. They are made in the workbench with defineAlternatives() (design-system/lib/alternatives.tsx).</Hint>
        )}
      </Section>

      <Section title="Stories" count={siblings.length || undefined}>
        <Hint className="mb-2">Other states of {titleName(title)} — pick one to show it in this frame.</Hint>
        <StoriesBlock ctx={ctx} stories={siblings} own />
      </Section>

      <Section title="Props" collapsible defaultOpen={!!doc?.controls.length}>
        {doc ? <PropsBlock ctx={ctx} controls={doc.controls} args={doc.args} initial={doc.initialArgs} /> : <Hint>Loading the live story…</Hint>}
      </Section>
    </div>
  )
}

/** An element of an entered live frame: the component it belongs to. Rendered at the top of ElementInfo. */
export function LiveElementVariants({ node, el }: { node: FrameNodeData; el: Element | null }) {
  const ctx = useCtx(node)
  const doc = useLiveStore((s) => s.docs[node.id])
  const byTitle = useLiveStore((s) => s.byTitle)
  const marked = altComponentOf(el)
  const names = useMemo(() => componentNames(el), [el])
  const comp = marked ? doc?.components.find((c) => c.name === marked.name) : undefined
  // the nearest component (innermost first) that has stories of its own
  const storyComp = useMemo(() => {
    const order = marked ? [marked.name, ...names] : names
    for (const n of order) if (storiesOfComponent(byTitle, n).length) return n
    return null
  }, [marked, names, byTitle])
  const stories = storyComp ? storiesOfComponent(byTitle, storyComp) : []
  const own = !!storyComp && !!ctx.shown && titleName(ctx.shown.title) === storyComp
  if (!comp && !stories.length) {
    return (
      <Section title="Variants">
        <Hint>
          No alternatives or stories for this part{names.length ? ` (${names.slice(0, 3).join(" › ")})` : ""}. Select its parent (↑) to look further out.
        </Hint>
      </Section>
    )
  }
  return (
    <>
      {comp ? (
        <Section title={<span className="flex items-center gap-1.5">Design alternatives <span className="lp-comp-pill">{comp.label}</span></span>}>
          <AlternativesBlock ctx={ctx} comp={comp} present />
        </Section>
      ) : null}
      {stories.length ? (
        <Section title={<span className="flex items-center gap-1.5">Stories <span className="lp-comp-pill">{storyComp}</span></span>} count={stories.length}>
          <Hint className="mb-2">{own ? "Pick one to show it in this frame." : `${storyComp} on its own — pick one to go to it on the board.`}</Hint>
          <StoriesBlock ctx={ctx} stories={stories} own={own} />
        </Section>
      ) : null}
    </>
  )
}

/** On a captured frame: the nearest component around the element that has workbench stories. */
export function OpenLiveVersion({ names, theme }: { names: string[]; theme: string | undefined }) {
  const byTitle = useLiveStore((s) => s.byTitle)
  const info = useLiveStore((s) => s.info)
  const hit = useMemo(() => {
    for (const n of [...names].reverse()) {
      const list = storiesOfComponent(byTitle, n)
      if (list.length) return { name: n, story: list[0]! }
    }
    return null
  }, [names, byTitle])
  if (!info || !hit) return null
  const go = () => {
    const vps = storyViewports(hit.story, Object.keys(info.viewports))
    const th = theme && theme in info.themes ? theme : Object.keys(info.themes)[0]!
    useStore.getState().focusNode(liveNodeId(hit.story.id, vps[0] ?? "desktop", th))
  }
  return (
    <div className="lp-live-callout">
      <span className="min-w-0 flex-1 text-2xs leading-4 text-fg-2">
        <b className="text-fg">{hit.name}</b> has a live version in the workbench — switch its variants there.
      </span>
      <Button primary onClick={go}>
        <ExternalLink size={12} /> Open live version
      </Button>
    </div>
  )
}
