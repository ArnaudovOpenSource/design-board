/** Expanded editor of one token: per theme an OKLCH editor (colors) or a text field, reset, contrast preview. */
import { useEffect, useMemo, useRef, useState } from "react"
import { ArrowRightLeft, RotateCcw, TriangleAlert } from "lucide-react"
import { converter } from "culori/fn"
import type { TokenEntry, TokensFile, TokenSet } from "../../../shared/types"
import { contrastRatio, formatOklch, parseColor, toOklch } from "../../../shared/color"
import { useStore } from "../../store"
import { counterpart, declaredValue, isOverridden } from "../../lib/overrides"
import { Badge, Hint, IconBtn, Swatch, cssColorHex, cx, num } from "../design/ui"
import { capturedValue, displayValue } from "./resolve"
import { findUsages, type FrameUsage } from "./usages"
import { frameShort } from "../../pages/native/frame-data"
import "./tokens.css"

const toRgb = converter("rgb")

/** Write a token value; editing while "Captured tokens" is active creates and activates "Untitled set". */
export function editToken(theme: string, name: string, value: string | null): void {
  const s = useStore.getState()
  let id = s.activeSet
  if (!id || !s.board.tokenSets.some((t) => t.id === id)) {
    if (value == null) return
    const n = s.board.tokenSets.filter((t) => /^Untitled set( \d+)?$/.test(t.name)).length
    id = s.createTokenSet(n ? `Untitled set ${n + 1}` : "Untitled set", null)
    s.activateTokenSet(id)
  }
  s.setTokenValue(id, theme, name, value)
}

function inGamut(l: number, c: number, h: number): boolean {
  const rgb = toRgb({ mode: "oklch", l, c, h })
  if (!rgb) return true
  const e = 0.0015
  return [rgb.r, rgb.g, rgb.b].every((v) => v >= -e && v <= 1 + e)
}

export function TokenEditor({ token, name, tokens, set, themes, themeLabels }: { token: TokenEntry | undefined; name: string; tokens: TokensFile | null; set: TokenSet | null; themes: string[]; themeLabels: Record<string, string> }) {
  const isColor = !token || token.category === "color"
  return (
    <div className="space-y-2 bg-panel-2/60 px-4 pb-3 pt-2" onClick={(e) => e.stopPropagation()}>
      {(() => {
        // the theme declarations (also on a lower selector, like next/font's body class) are overridden;
        // other component-scoped re-declarations keep their own value under their selector
        const own = new Set(Object.values(token?.values ?? {}).map((v) => v.selector))
        const scoped = (token?.scoped ?? []).filter((x) => !own.has(x.selector))
        return scoped.length ? (
          <Hint>
            Not overridden under {scoped.slice(0, 3).map((x) => x.selector).join(", ")}
            {scoped.length > 3 ? ` +${scoped.length - 3}` : ""}: those re-declare it, so their elements keep their own value.
          </Hint>
        ) : null
      })()}
      {themes.map((th) =>
        isColor ? (
          <ColorThemeEditor key={th} theme={th} label={themeLabels[th] ?? th} name={name} tokens={tokens} set={set} themes={themes} themeLabels={themeLabels} />
        ) : (
          <TextThemeEditor key={th} theme={th} label={themeLabels[th] ?? th} name={name} tokens={tokens} set={set} themes={themes} themeLabels={themeLabels} />
        ),
      )}
      {token ? <UsageFooter token={token} tokens={tokens} /> : <Hint>Added by this token set (not in the capture).</Hint>}
    </div>
  )
}

/**
 * What changes when this token changes: the elements that PAINT from it (a matching rule or inline
 * style references it, directly or through other tokens) — not the elements whose color happens to
 * equal its value. "Show usages" lists the frames and pulses the elements on the board.
 */
function UsageFooter({ token, tokens }: { token: TokenEntry; tokens: TokensFile | null }) {
  const manifest = useStore((s) => s.manifest)
  const [open, setOpen] = useState(false)
  const [found, setFound] = useState<FrameUsage[] | null>(null)
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const audited = token.refElements !== undefined
  const unused = audited && !token.refElements
  useEffect(() => {
    setFound(null)
    setProgress(null)
    if (!open || !manifest) return
    const signal = { cancelled: false }
    void findUsages(token.name, manifest, tokens, {
      signal,
      onProgress: (f, done, total) => {
        if (signal.cancelled) return
        setFound(f)
        setProgress({ done, total })
      },
    })
    return () => {
      signal.cancelled = true
    }
  }, [open, token.name, manifest, tokens])

  const nodeOf = (frame: string) => useStore.getState().locateFrame(frame)?.node
  const flashPage = () => {
    const s = useStore.getState()
    const byNode: Record<string, string[]> = {}
    for (const u of found ?? []) for (const n of s.nodes) if ((n.kind === "frame" && n.frame === u.frame && !n.proposal) || (n.kind === "clip" && n.frame === u.frame)) byNode[n.id] = u.els
    s.flashMany(byNode)
  }
  const onPage = useStore((s) => (found ?? []).filter((u) => s.nodes.some((n) => n.kind === "frame" && n.frame === u.frame)).length)

  return (
    <div className="space-y-1.5 text-[10px] text-fg-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
        {audited ? (
          unused ? (
            <span className="font-semibold text-warn" title={token.refs ? `${token.refs} var() references in the CSS, but nothing on the captured screens paints from it` : "Not referenced anywhere in the captured CSS"}>
              {token.refs ? "Unused on the captured screens" : "Unused"}
            </span>
          ) : (
            <span className="text-fg-2" title="Elements whose matching rules (or inline style) reference this token, directly or through other tokens">
              <b className="font-semibold text-fg">{token.refElements}</b> elements on {token.refFrames} frame{token.refFrames === 1 ? "" : "s"} paint from it
            </span>
          )
        ) : null}
        {token.usage != null ? <span title="Elements whose computed color equals this token's value — used or not; tokens with the same value share this number">{token.usage} share its value</span> : null}
        <span>{token.refs} var() refs</span>
        <span className="truncate">group {token.group}</span>
      </div>
      {!unused ? (
        <div>
          <button type="button" className="h-5 rounded px-1 text-[10.5px] font-medium text-accent-fg hover:bg-hover" onClick={() => setOpen(!open)}>
            {open ? "Hide usages" : "Show usages"}
          </button>
          {open ? (
            <div className="mt-1 rounded-md bg-panel p-1 shadow-[inset_0_0_0_1px_var(--ui-line-soft)]">
              <div className="flex items-center gap-2 px-1 py-0.5">
                <span className="min-w-0 flex-1 truncate">
                  {progress && progress.done < progress.total ? `Reading frames ${progress.done}/${progress.total}…` : found ? `${found.length} frame${found.length === 1 ? "" : "s"}` : "Reading frames…"}
                </span>
                {onPage ? (
                  <button type="button" className="h-5 shrink-0 rounded px-1 font-medium text-accent-fg hover:bg-hover" onClick={flashPage} title="Pulse these elements on the frames of this page">
                    Flash on this page
                  </button>
                ) : null}
              </div>
              <div className="max-h-44 overflow-y-auto lp-scroll">
                {(found ?? []).map((u) => (
                  <button
                    key={u.frame}
                    type="button"
                    className="flex h-6 w-full items-center gap-2 rounded px-1 text-left text-[10.5px] text-fg-2 hover:bg-hover hover:text-fg"
                    title={`${u.frame}: ${u.els.length} element${u.els.length === 1 ? "" : "s"} — show them`}
                    onClick={() => {
                      const node = nodeOf(u.frame)
                      if (!node) return
                      const s = useStore.getState()
                      s.focusNode(node)
                      setTimeout(() => useStore.getState().flashEls(node, u.els), 350)
                    }}
                  >
                    <span className="min-w-0 flex-1 truncate">{frameShort(u.frame)}</span>
                    <span className="shrink-0 tabular-nums text-fg-3">{u.els.length}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

interface ThemeProps {
  theme: string
  label: string
  name: string
  tokens: TokensFile | null
  set: TokenSet | null
  themes: string[]
  themeLabels: Record<string, string>
}

function ThemeHeader({ theme, label, name, tokens, set, themes, themeLabels }: ThemeProps) {
  const overridden = isOverridden(name, theme, set)
  const others = themes.filter((t) => t !== theme)
  const current = declaredValue(name, theme, tokens, set)
  return (
    <div className="flex h-6 items-center gap-1">
      <span className="text-2xs font-semibold text-fg">{label}</span>
      {overridden ? <Badge tone="accent">changed</Badge> : null}
      <span className="flex-1" />
      {others.length && current ? (
        <IconBtn label={`Copy this value to ${others.map((o) => themeLabels[o] ?? o).join(", ")}`} onClick={() => others.forEach((o) => editToken(o, name, current))}>
          <ArrowRightLeft size={12} />
        </IconBtn>
      ) : null}
      <IconBtn label="Reset to the captured value" disabled={!overridden} onClick={() => editToken(theme, name, null)}>
        <RotateCcw size={12} />
      </IconBtn>
    </div>
  )
}

function CapturedLine({ name, theme, tokens }: { name: string; theme: string; tokens: TokensFile | null }) {
  const t = tokens?.tokens.find((x) => x.name === name)
  const v = t?.values[theme]
  if (!v) return <Hint>Not declared in this theme.</Hint>
  const cap = capturedValue(name, theme, tokens)
  return (
    <div className="flex min-w-0 items-center gap-1.5 text-[10px] text-fg-3" title={`${v.selector} { ${name}: ${v.declared} }\nresolved: ${v.resolved}`}>
      <span className="shrink-0">Captured</span>
      {cap.hex ? <Swatch color={cap.hex} size={10} /> : null}
      <span className="min-w-0 truncate font-mono">{v.declared}</span>
      <span className="shrink-0 opacity-70">· {v.selector}</span>
    </div>
  )
}

function ColorThemeEditor(props: ThemeProps) {
  const { theme, name, tokens, set } = props
  const dv = displayValue(name, theme, tokens, set)
  const declared = declaredValue(name, theme, tokens, set) ?? ""
  // channels from the resolved color; keep the last hue for greys so chroma can grow back into it
  const base = useMemo(() => {
    const o = dv.hex ? toOklch(dv.value && parseColor(dv.value) ? dv.value : dv.hex) ?? toOklch(dv.hex) : null
    const a = dv.hex ? (parseColor(dv.hex)?.a ?? 1) : 1
    return o ? { l: o[0], c: o[1], h: o[2], a } : { l: 0.5, c: 0, h: 0, a: 1 }
  }, [dv.hex, dv.value])
  const [ch, setCh] = useState(base)
  const dragging = useRef(false)
  useEffect(() => {
    if (dragging.current) return
    setCh((cur) => ({ ...base, h: base.c < 0.0005 ? cur.h : base.h }))
  }, [base])
  const [text, setText] = useState(declared)
  const [bad, setBad] = useState(false)
  useEffect(() => {
    setText(declared)
    setBad(false)
  }, [declared])

  const write = (next: typeof ch) => {
    setCh(next)
    editToken(theme, name, formatOklch(next.l, next.c, next.h, next.a))
  }
  const commitText = () => {
    const v = text.trim()
    if (v === declared) return
    if (!v) {
      editToken(theme, name, null)
      return
    }
    const ok = v.includes("var(") || !!cssColorHex(v) || /^(transparent|currentcolor)$/i.test(v)
    setBad(!ok)
    if (ok) editToken(theme, name, v)
  }
  const gamut = inGamut(ch.l, ch.c, ch.h)
  const L = `${num(ch.l, 3)}`
  const C = `${num(ch.c, 3)}`
  const H = `${num(ch.h, 1)}`
  const solid = `oklch(${L} ${C} ${H})`
  const tracks = {
    l: `linear-gradient(to right, oklch(0 ${C} ${H}), oklch(0.5 ${C} ${H}), oklch(1 ${C} ${H}))`,
    c: `linear-gradient(to right, oklch(${L} 0 ${H}), oklch(${L} 0.37 ${H}))`,
    h: `linear-gradient(to right, ${[0, 45, 90, 135, 180, 225, 270, 315, 360].map((hh) => `oklch(${L} ${Math.max(ch.c, 0.08)} ${hh})`).join(", ")})`,
    a: `linear-gradient(to right, transparent, ${solid}), repeating-conic-gradient(#8a8a8a 0 25%, #cfcfcf 0 50%) 0 0 / 8px 8px`,
  }
  return (
    <div className="rounded-md bg-panel p-2 shadow-[inset_0_0_0_1px_var(--ui-line-soft)]">
      <ThemeHeader {...props} />
      <div className="mt-1 flex items-center gap-2">
        <Swatch color={dv.hex} size={28} className="rounded-md" />
        <div className="min-w-0 flex-1">
          <input
            value={text}
            spellCheck={false}
            onChange={(e) => {
              setText(e.target.value)
              setBad(false)
            }}
            onBlur={commitText}
            onKeyDown={(e) => {
              if (e.key === "Enter") (e.target as HTMLInputElement).blur()
              if (e.key === "Escape") {
                e.stopPropagation()
                setText(declared)
              }
            }}
            className={cx("h-6 w-full rounded-[5px] bg-panel-2 px-1.5 font-mono text-[10.5px] text-fg outline-none focus:ring-1 focus:ring-accent", bad && "ring-1 ring-danger")}
            title="Any CSS color (#hex, rgb(), hsl(), oklch(), color-mix()…) or var(--token)"
          />
          <div className="mt-0.5 flex items-center gap-1 text-[10px] text-fg-3">
            <span className="font-mono">{dv.hex ?? "—"}</span>
            {!gamut ? (
              <span className="flex items-center gap-0.5 text-warn" title="Outside the sRGB gamut: sRGB screens clip it">
                <TriangleAlert size={10} /> out of sRGB
              </span>
            ) : null}
            {bad ? <span className="text-danger">not a color</span> : null}
          </div>
        </div>
      </div>
      <div className="mt-2 space-y-1.5">
        {(
          [
            ["L", "l", 0, 1, 0.001, tracks.l, L],
            ["C", "c", 0, 0.37, 0.001, tracks.c, C],
            ["H", "h", 0, 360, 0.1, tracks.h, `${H}°`],
            ["A", "a", 0, 1, 0.01, tracks.a, `${Math.round(ch.a * 100)}%`],
          ] as const
        ).map(([label, key, min, max, step, bg, shown]) => (
          <label key={key} className="flex items-center gap-2" title={{ l: "Lightness", c: "Chroma", h: "Hue", a: "Alpha" }[key]}>
            <span className="w-3 shrink-0 text-[10px] font-semibold text-fg-3">{label}</span>
            <input
              type="range"
              className="lp-range"
              min={min}
              max={max}
              step={step}
              value={ch[key]}
              style={{ background: bg }}
              onPointerDown={() => (dragging.current = true)}
              onPointerUp={() => (dragging.current = false)}
              onBlur={() => (dragging.current = false)}
              onChange={(e) => write({ ...ch, [key]: Number(e.target.value) })}
            />
            <span className="w-10 shrink-0 text-right text-[10px] tabular-nums text-fg-2">{shown}</span>
          </label>
        ))}
      </div>
      <CapturedLine name={name} theme={theme} tokens={tokens} />
      <ContrastPreview name={name} theme={theme} tokens={tokens} set={set} />
    </div>
  )
}

function ContrastPreview({ name, theme, tokens, set }: { name: string; theme: string; tokens: TokensFile | null; set: TokenSet | null }) {
  const cp = counterpart(name, tokens)
  if (!cp) return null
  const me = displayValue(name, theme, tokens, set).hex
  const other = displayValue(cp.name, theme, tokens, set).hex
  if (!me || !other) return null
  const fg = cp.role === "bg" ? me : other
  const bg = cp.role === "bg" ? other : me
  const ratio = contrastRatio(fg, bg)
  return (
    <div className="mt-1.5 flex items-center gap-2 rounded-[5px] p-1.5" style={{ background: bg, boxShadow: "inset 0 0 0 1px rgb(127 127 127 / 0.25)" }}>
      <span className="text-[13px] font-semibold" style={{ color: fg }}>
        Aa
      </span>
      <span className="min-w-0 flex-1 truncate text-[10px]" style={{ color: fg }} title={`${cp.role === "bg" ? `${name} on ${cp.name}` : `${cp.name} on ${name}`}`}>
        {cp.role === "bg" ? `on ${cp.name}` : `${cp.name} on it`}
      </span>
      <span className="rounded bg-black/55 px-1 text-[10px] font-semibold tabular-nums text-white">{num(ratio, 2)}</span>
      <Badge tone={ratio >= 4.5 ? "ok" : ratio >= 3 ? "warn" : "fail"} title="AA: 4.5:1 normal text, 3:1 large text">
        {ratio >= 4.5 ? "AA" : ratio >= 3 ? "AA large" : "fail"}
      </Badge>
    </div>
  )
}

function TextThemeEditor(props: ThemeProps) {
  const { theme, name, tokens, set } = props
  const declared = declaredValue(name, theme, tokens, set) ?? ""
  const [text, setText] = useState(declared)
  useEffect(() => setText(declared), [declared])
  const token = tokens?.tokens.find((t) => t.name === name)
  return (
    <div className="rounded-md bg-panel p-2 shadow-[inset_0_0_0_1px_var(--ui-line-soft)]">
      <ThemeHeader {...props} />
      <input
        value={text}
        spellCheck={false}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => text.trim() !== declared && editToken(theme, name, text.trim() || null)}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur()
          if (e.key === "Escape") {
            e.stopPropagation()
            setText(declared)
          }
        }}
        className="mt-1 h-6 w-full rounded-[5px] bg-panel-2 px-1.5 font-mono text-[10.5px] text-fg outline-none focus:ring-1 focus:ring-accent"
      />
      {token?.category === "shadow" || token?.category === "radius" ? (
        <div className="mt-2 flex items-center justify-center rounded-[5px] bg-panel-2 py-3">
          <div
            className="h-10 w-16 bg-white"
            style={token.category === "shadow" ? { boxShadow: displayValue(name, theme, tokens, set).value, borderRadius: 6 } : { borderRadius: displayValue(name, theme, tokens, set).value, background: "var(--ui-accent-soft)", boxShadow: "inset 0 0 0 1.5px var(--ui-accent)" }}
          />
        </div>
      ) : null}
      <div className="mt-1">
        <CapturedLine name={name} theme={theme} tokens={tokens} />
      </div>
    </div>
  )
}
