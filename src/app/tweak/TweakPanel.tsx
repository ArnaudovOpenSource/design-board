/**
 * The Tweak panel: curated colour roles of one token set, grouped (Sidebar, Page, Surfaces, Brand,
 * Text). Each role: on/off, swatch, picker, hex; derived shades listed under it
 * (following the base, or pinned by hand). Light / Dark tabs, Reset role / Reset all, Duplicate as
 * Experiment N, Experiment ⇄ Shipped and Compare with shipped.
 *
 * It floats over the right edge of the canvas. It opens when a section (or frame) bound to a set is
 * selected, from the section's "Tweak colours" button, and from the Tokens tab for any set. Edits are
 * board edits (saved, pushed to everyone); while a picker is dragged the live frames repaint at once
 * and thumbnails re-render on release.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react"
import { ChevronDown, ChevronRight, Columns2, Copy, Link2, Palette, RotateCcw, X } from "lucide-react"
import type { TokenSet, TokensFile } from "../../shared/types"
import { normalizeColor, readableOn } from "../../shared/color"
import { useStore } from "../store"
import type { CanvasNode } from "../store/contract"
import { cx } from "../shell/ui"
import { ColorPicker } from "./ColorPicker"
import { ROLE_GROUPS, isSet, rolesFor, roleTokens, setValue, shippedValue, type RoleDef } from "./roles"
import { boundSourceOf, duplicateAsExperiment, nextExperimentName, resetAll, resetRole, setDerived, setRoleBase, setRoleEnabled } from "./actions"
import { closeTweak, openTweak, useTweak } from "./state"
import { BeforeAfter, compareWithShipped, shortSetName } from "./bound-ui"
import { startBoundRenders, useBoundRenders } from "./renders"
import "./tweak.css"

const THROTTLE_MS = 50

/** Mount once (App): starts the bound render engine and opens the panel on bound selections. */
export function TweakRoot() {
  useEffect(() => startBoundRenders(), [])
  // opt-in debug handle next to the board store (CollabRoot: localStorage["loupe:debug"] = "1")
  useEffect(() => {
    try {
      if (window.localStorage?.getItem("loupe:debug") !== "1") return
      const w = window as unknown as { __loupe?: Record<string, unknown> }
      w.__loupe = Object.assign(w.__loupe ?? {}, { tweak: useTweak })
    } catch {
      // storage blocked
    }
  }, [])
  useEffect(
    () =>
      useStore.subscribe((s, p) => {
        if (s.selection === p.selection) return
        const bound = boundOfSelection(s.selection, s.nodes)
        const t = useTweak.getState()
        if (bound) {
          if (t.panelSet !== bound) openTweak(bound, !t.panelSet || t.panelAuto)
        } else if (t.panelSet && t.panelAuto) closeTweak()
      }),
    [],
  )
  // a set deleted (by anyone): close its panel
  useEffect(
    () =>
      useStore.subscribe((s) => {
        const id = useTweak.getState().panelSet
        if (id && !s.board.tokenSets.some((t) => t.id === id)) closeTweak()
      }),
    [],
  )
  return <TweakPanel />
}

function boundOfSelection(selection: string[], nodes: CanvasNode[]): string | null {
  if (selection.length !== 1) return null
  const n = nodes.find((x) => x.id === selection[0])
  if (!n) return null
  if (n.kind === "section" || (n.kind === "frame" && !n.proposal)) return n.tokenSet ?? null
  return null
}

function TweakPanel() {
  const setId = useTweak((t) => t.panelSet)
  const set = useStore((s) => (setId ? s.board.tokenSets.find((t) => t.id === setId) : undefined))
  const tokens = useStore((s) => s.tokens)
  const manifest = useStore((s) => s.manifest)
  const themeTab = useTweak((t) => t.theme)
  const roles = useMemo(() => rolesFor(tokens), [tokens])
  const themes = tokens?.themes ?? Object.keys(manifest?.themes ?? {})
  const theme = themes.includes(themeTab) ? themeTab : (themes[0] ?? "")
  const [openRole, setOpenRole] = useState<string | null>(null)
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  const folded = useTweak((t) => t.folded)
  if (!setId || !set || !tokens) return null
  const bound = !!manifest?.targets.some((t) => t.tokenSet === set.id) || !!set.mirror
  const nOn = roles.filter((r) => roleTokens(r).some((n) => isSet(n, theme, set))).length
  return (
    <aside className="tw-panel" data-folded={folded ? "" : undefined} aria-label="Tweak colours">
      <header className="tw-head">
        <button type="button" className="tw-icon" onClick={() => useTweak.setState({ folded: !folded })} title={folded ? "Unfold the panel" : "Fold the panel to this header"} aria-expanded={!folded}>
          {folded ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
        </button>
        <Palette size={14} className="shrink-0 text-accent-fg" />
        <div className="min-w-0 flex-1 cursor-default" onDoubleClick={() => useTweak.setState({ folded: !folded })}>
          <div className="tw-title">Tweak colours</div>
          <div className="tw-sub" title={set.name}>
            {set.name}
          </div>
        </div>
        <button type="button" className="tw-icon" onClick={closeTweak} title="Close (the colours stay)">
          <X size={14} />
        </button>
      </header>
      {bound ? (
        <div className="tw-row-ba">
          <BeforeAfter setId={set.id} size="sm" />
          <button type="button" className="tw-btn tw-btn--sm" onClick={() => compareWithShipped(set.id, sectionNodeOf(set.id))} title="Shipped colours left, this experiment right">
            <Columns2 size={12} />
            Compare
          </button>
        </div>
      ) : (
        <div className="tw-note">
          <Link2 size={12} className="mt-px shrink-0" />
          <span>Shows on every screen while this set is your active set (Tokens tab). Duplicate it as an experiment to give it its own section.</span>
        </div>
      )}
      {!folded && (
      <>
      <div className="tw-tabs" role="tablist" aria-label="Theme">
        {themes.map((th) => (
          <button key={th} type="button" role="tab" aria-selected={th === theme} data-on={th === theme ? "" : undefined} onClick={() => useTweak.setState({ theme: th })}>
            {manifest?.themes[th]?.label ?? th}
          </button>
        ))}
        <span className="tw-tabs-count" title={`Roles changed in ${manifest?.themes[theme]?.label ?? theme}`}>
          {nOn} changed
        </span>
      </div>
      <RenderStatus setId={set.id} />
      <div className="tw-scroll lp-scroll">
        {ROLE_GROUPS.map((g) => {
          const list = roles.filter((r) => r.group === g)
          if (!list.length) return null
          const shut = collapsed[g]
          const on = list.filter((r) => roleTokens(r).some((n) => isSet(n, theme, set))).length
          return (
            <section key={g} className="tw-group">
              <button type="button" className="tw-group-head" onClick={() => setCollapsed({ ...collapsed, [g]: !shut })} aria-expanded={!shut}>
                {shut ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                <span>{g}</span>
                {on > 0 && <span className="tw-group-count">{on}</span>}
              </button>
              {!shut &&
                list.map((r) => (
                  <RoleRow key={r.id} role={r} set={set} theme={theme} tokens={tokens} open={openRole === r.id} onOpen={(o) => setOpenRole(o ? r.id : null)} />
                ))}
            </section>
          )
        })}
      </div>
      <footer className="tw-foot">
        <button type="button" className="tw-btn tw-btn--danger" onClick={() => resetAll(set.id)} disabled={!Object.keys(set.overrides ?? {}).length} title="Drop every colour of this set (Light and Dark) — Undo brings them back">
          <RotateCcw size={12} />
          Reset all
        </button>
        <DuplicateButton set={set} />
      </footer>
      </>
      )}
    </aside>
  )
}

function sectionNodeOf(setId: string): string | undefined {
  return useStore.getState().nodes.find((n) => n.kind === "section" && n.tokenSet === setId)?.id
}

function DuplicateButton({ set }: { set: TokenSet }) {
  const name = useStore((s) => nextExperimentName(s.board.tokenSets))
  const source = boundSourceOf(set.id)
  return (
    <button
      type="button"
      className="tw-btn tw-btn--primary"
      onClick={() => duplicateAsExperiment(set.id, source)}
      title={source ? `A new token set “${name}” with these colours, and a new section showing the same screens with it` : `A new token set “${name}” with these colours`}
    >
      <Copy size={12} />
      Duplicate as {name}
    </button>
  )
}

function RenderStatus({ setId }: { setId: string }) {
  const pending = useBoundRenders((r) => r.pending[setId] ?? 0)
  const dragging = useTweak((t) => t.dragging)
  if (!pending) return <div className="tw-status" />
  return (
    <div className="tw-status" data-on="">
      <span className="tw-spin" />
      {dragging ? "Release to update the thumbnails" : `Updating ${pending} thumbnail${pending === 1 ? "" : "s"}…`}
    </div>
  )
}

// ── one role ─────────────────────────────────────────────────────────────────────────────────────

/** Calls `fn` at most every THROTTLE_MS with the latest value; `flush` sends the last one now. */
function useThrottled(fn: (v: string) => void) {
  const ref = useRef<{ t: number; timer?: ReturnType<typeof setTimeout>; last?: string }>({ t: 0 })
  const fnRef = useRef(fn)
  fnRef.current = fn
  const call = useCallback((v: string) => {
    const r = ref.current
    r.last = v
    const now = performance.now()
    if (now - r.t >= THROTTLE_MS) {
      r.t = now
      clearTimeout(r.timer)
      r.timer = undefined
      fnRef.current(v)
    } else if (!r.timer) {
      r.timer = setTimeout(() => {
        r.timer = undefined
        r.t = performance.now()
        if (r.last) fnRef.current(r.last)
      }, THROTTLE_MS - (now - r.t))
    }
  }, [])
  const flush = useCallback((v: string) => {
    const r = ref.current
    clearTimeout(r.timer)
    r.timer = undefined
    r.t = performance.now()
    fnRef.current(v)
  }, [])
  useEffect(() => () => clearTimeout(ref.current.timer), [])
  return { call, flush }
}

function RoleRow({ role, set, theme, tokens, open, onOpen }: { role: RoleDef; set: TokenSet; theme: string; tokens: TokensFile; open: boolean; onOpen: (o: boolean) => void }) {
  const on = roleTokens(role).some((n) => isSet(n, theme, set))
  const parked = roleTokens(role).some((n) => set.tweak?.parked?.[theme]?.[n] != null)
  const value = setValue(role.base, theme, tokens, set)
  const shipped = shippedValue(role.base, theme, tokens)
  const base = useThrottled((v) => setRoleBase(set.id, role, theme, v))
  const toggle = () => {
    if (on) setRoleEnabled(set.id, role, theme, false)
    else if (parked) setRoleEnabled(set.id, role, theme, true)
    else onOpen(true) // nothing to switch back on: pick a colour
  }
  return (
    <div className="tw-role" data-open={open ? "" : undefined} data-on={on ? "" : undefined}>
      <div className="tw-role-row">
        <button
          type="button"
          role="switch"
          aria-checked={on}
          className="tw-switch"
          data-on={on ? "" : undefined}
          onClick={toggle}
          title={on ? "On — click to show the shipped colour" : parked ? "Off — click to bring your colour back" : "Off (shipped colour) — pick a colour to turn it on"}
        />
        <button type="button" className="tw-role-main" onClick={() => onOpen(!open)} title={`${role.hint}\n${role.base}${on ? ` · shipped ${shipped}` : ""}`}>
          <Chip color={value} shipped={on ? shipped : null} />
          <span className="tw-role-label">{role.label}</span>
        </button>
        <HexField value={value} onCommit={(v) => base.flush(v)} />
      </div>
      {open && (
        <div className="tw-role-body">
          <div className="tw-hint">{role.hint}</div>
          <ColorPicker value={value} onChange={base.call} onCommit={base.flush} />
          {!!role.derived?.length && (
            <div className="tw-derived">
              {role.derived.map((d) => (
                <DerivedRow key={d.name} role={role} name={d.name} label={d.label} set={set} theme={theme} tokens={tokens} />
              ))}
            </div>
          )}
          {!!role.same?.length && <div className="tw-tokens" title="These tokens take the same colour">{[role.base, ...role.same].join(" · ")}</div>}
          <div className="tw-role-actions">
            <span className="tw-shipped">
              Shipped <Chip color={shipped} small /> {shipped}
            </span>
            <button type="button" className="tw-btn tw-btn--sm" disabled={!on && !parked} onClick={() => resetRole(set.id, role, theme)} title="Back to the shipped colour (this theme)">
              <RotateCcw size={11} />
              Reset role
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

function DerivedRow({ role, name, label, set, theme, tokens }: { role: RoleDef; name: string; label: string; set: TokenSet; theme: string; tokens: TokensFile }) {
  const value = setValue(name, theme, tokens, set)
  const pinned = (set.tweak?.pinned?.[theme] ?? []).includes(name)
  const [picking, setPicking] = useState(false)
  const t = useThrottled((v) => setDerived(set.id, role, theme, name, v))
  return (
    <div className="tw-drow">
      <div className="tw-drow-line">
        <button type="button" className="tw-drow-main" onClick={() => setPicking(!picking)} title={`${name}${pinned ? " — set by hand" : " — follows the base"}`}>
          <Chip color={value} small />
          <span className="tw-drow-label">{label}</span>
          <span className={cx("tw-tag", pinned && "tw-tag--pinned")}>{pinned ? "by hand" : "auto"}</span>
        </button>
        {pinned && (
          <button type="button" className="tw-icon tw-icon--sm" onClick={() => setDerived(set.id, role, theme, name, null)} title="Follow the base again">
            <RotateCcw size={11} />
          </button>
        )}
        <HexField value={value} onCommit={(v) => t.flush(v)} small />
      </div>
      {picking && <ColorPicker value={value} onChange={t.call} onCommit={t.flush} />}
    </div>
  )
}

function Chip({ color, shipped, small }: { color: string; shipped?: string | null; small?: boolean }) {
  return (
    <span className={cx("tw-chip", small && "tw-chip--sm")} style={{ background: color }}>
      {shipped && shipped.toLowerCase() !== color.toLowerCase() && <span className="tw-chip-was" style={{ background: shipped }} title={`shipped ${shipped}`} />}
    </span>
  )
}

/** "#25503D" text field: Enter / blur applies a valid colour, Escape reverts. */
function HexField({ value, onCommit, small }: { value: string; onCommit: (hex: string) => void; small?: boolean }) {
  const [text, setText] = useState(value)
  const [focused, setFocused] = useState(false)
  useEffect(() => {
    if (!focused) setText(value)
  }, [value, focused])
  const apply = () => {
    const raw = text.trim()
    const hex = normalizeColor(/^[0-9a-f]{3,8}$/i.test(raw) ? `#${raw}` : raw)
    if (hex && hex.toLowerCase() !== value.toLowerCase()) onCommit(hex)
    else setText(value)
  }
  const onKey = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") e.currentTarget.blur()
    if (e.key === "Escape") {
      setText(value)
      e.currentTarget.blur()
    }
  }
  const valid = !!normalizeColor(/^[0-9a-f]{3,8}$/i.test(text.trim()) ? `#${text.trim()}` : text.trim())
  return (
    <input
      className={cx("tw-hex", small && "tw-hex--sm")}
      value={focused ? text : value.toUpperCase()}
      spellCheck={false}
      aria-label="Hex colour"
      data-invalid={focused && !valid ? "" : undefined}
      onFocus={(e) => {
        setFocused(true)
        setText(value.toUpperCase())
        e.currentTarget.select()
      }}
      onBlur={() => {
        setFocused(false)
        apply()
      }}
      onChange={(e) => setText(e.target.value)}
      onKeyDown={onKey}
      style={{ ["--sw" as string]: value, ["--sw-ink" as string]: readableOn(value) }}
    />
  )
}
