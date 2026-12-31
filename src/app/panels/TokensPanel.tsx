/**
 * Tokens tab: pick / create token sets, browse every captured token (search, category filter,
 * collapsible groups), edit values per theme (OKLCH editor for colors), watch semantic contrast pairs,
 * and export. Every edit goes into the active set → overrideCss → all live frames repaint at once, and
 * the frames of the page are re-rendered server-side (progress in the toolbar).
 */
import { useEffect, useMemo, useRef, useState } from "react"
import { Check, ChevronDown, ChevronRight, Download, Layers, MoreHorizontal, Pencil, Plus, Search, SlidersHorizontal, Trash2, X } from "lucide-react"
import type { TokenCategory, TokenEntry, TokensFile, TokenSet } from "../../shared/types"
import { contrastRatio } from "../../shared/color"
import { useStore } from "../store"
import { exportTokensText, tokensExportUrl, type TokenExportFormat } from "../lib/api"
import { contrastPairs, declaredValue, isOverridden, setTouched } from "../lib/overrides"
import { Badge, Button, Hint, IconBtn, Menu, PanelScroll, Swatch, cx, num, useToast, type MenuItem } from "./design/ui"
import { displayValue, useActiveSet } from "./tokens/resolve"
import { TokenEditor } from "./tokens/TokenEditor"
// collaboration mount point (docs/COLLAB.md §4): "Mira is editing" this token set
import { EditingBadge } from "../collab/EditingBadge"
// tweak: the Tweak panel for any set, and a note when this page has sections bound to a set
import { openTweak } from "../tweak/state"
import { BoundSetsHint } from "../tweak/bound-ui"

const CATEGORIES: { id: TokenCategory | "all" | "changed"; label: string }[] = [
  { id: "all", label: "All" },
  { id: "changed", label: "Changed" },
  { id: "color", label: "Color" },
  { id: "shadow", label: "Shadow" },
  { id: "radius", label: "Radius" },
  { id: "size", label: "Size" },
  { id: "font", label: "Font" },
  { id: "number", label: "Number" },
  { id: "other", label: "Other" },
]

export function TokensPanel() {
  const tokens = useStore((s) => s.tokens)
  const manifest = useStore((s) => s.manifest)
  const sets = useStore((s) => s.board.tokenSets)
  const set = useActiveSet()
  const editing = useStore((s) => s.editingToken)
  const [q, setQ] = useState("")
  const [cat, setCat] = useState<(typeof CATEGORIES)[number]["id"]>("all")
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  const [toast, showToast] = useToast()
  const rowRefs = useRef(new Map<string, HTMLDivElement>())

  const themes = tokens?.themes.length ? tokens.themes : Object.keys(manifest?.themes ?? {})
  const themeLabels = useMemo(() => Object.fromEntries(Object.entries(manifest?.themes ?? {}).map(([k, v]) => [k, v.label || k])), [manifest])

  // tokens added by the set appear in their own group
  const all: { entry?: TokenEntry; name: string; group: string; category: TokenCategory }[] = useMemo(() => {
    const list: { entry?: TokenEntry; name: string; group: string; category: TokenCategory }[] = (tokens?.tokens ?? []).map((t) => ({ entry: t, name: t.name, group: t.group, category: t.category }))
    if (set) for (const n of setTouched(set).added) if (!list.some((x) => x.name === n)) list.push({ entry: undefined, name: n, group: "added by this set", category: "color" })
    return list
  }, [tokens, set])

  const changedNames = useMemo(() => {
    if (!set) return new Set<string>()
    const t = setTouched(set)
    return new Set([...t.overridden, ...t.added])
  }, [set])

  const counts = useMemo(() => {
    const c: Record<string, number> = { all: all.length, changed: changedNames.size }
    for (const t of all) c[t.category] = (c[t.category] ?? 0) + 1
    return c
  }, [all, changedNames])

  const visible = useMemo(() => {
    const ql = q.trim().toLowerCase()
    return all.filter((t) => {
      if (cat === "changed" ? !changedNames.has(t.name) : cat !== "all" && t.category !== cat) return false
      if (!ql) return true
      if (t.name.toLowerCase().includes(ql) || t.group.toLowerCase().includes(ql)) return true
      return themes.some((th) => (t.entry?.values[th]?.declared ?? "").toLowerCase().includes(ql) || (displayValue(t.name, th, tokens, set).hex ?? "").includes(ql))
    })
  }, [all, q, cat, changedNames, themes, tokens, set])

  const groups = useMemo(() => {
    const m = new Map<string, typeof visible>()
    for (const t of visible) {
      const arr = m.get(t.group)
      if (arr) arr.push(t)
      else m.set(t.group, [t])
    }
    return [...m.entries()]
  }, [visible])

  // focus a token requested from elsewhere (Design panel): reveal + scroll
  useEffect(() => {
    if (!editing) return
    const t = all.find((x) => x.name === editing)
    if (!t) return
    if (!visible.some((x) => x.name === editing)) {
      setQ("")
      setCat("all")
    }
    setCollapsed((c) => (c[t.group] ? { ...c, [t.group]: false } : c))
    const id = requestAnimationFrame(() => rowRefs.current.get(editing)?.scrollIntoView({ block: "nearest", behavior: "smooth" }))
    return () => cancelAnimationFrame(id)
  }, [editing])

  if (!tokens) {
    return (
      <div className="flex h-full flex-col p-4">
        <Hint>No tokens.json yet — run a capture first.</Hint>
      </div>
    )
  }

  return (
    <div className="relative flex h-full min-h-0 flex-col text-2xs text-fg">
      <Toolbar sets={sets} set={set} onToast={showToast} />
      <RenderProgress />
      <div className="shrink-0 space-y-2 border-b border-line-soft px-4 py-2">
        <div className="flex h-7 items-center gap-1.5 rounded-[5px] bg-panel-2 px-2">
          <Search size={12} className="shrink-0 text-fg-3" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={`Search ${all.length} tokens…`}
            spellCheck={false}
            className="h-full min-w-0 flex-1 bg-transparent text-2xs text-fg outline-none placeholder:text-fg-3"
            onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), setQ(""))}
          />
          {q ? (
            <button type="button" onClick={() => setQ("")} className="text-fg-3 hover:text-fg" aria-label="Clear search">
              <X size={12} />
            </button>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-1">
          {CATEGORIES.filter((c) => c.id === "all" || (counts[c.id] ?? 0) > 0).map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => setCat(c.id)}
              className={cx("inline-flex h-5 items-center gap-1 rounded px-1.5 text-[10.5px]", cat === c.id ? "bg-accent-soft text-accent-fg" : "text-fg-2 hover:bg-hover")}
            >
              {c.label}
              <span className="text-fg-3">{counts[c.id] ?? 0}</span>
            </button>
          ))}
        </div>
      </div>
      <PanelScroll>
        <PairsSection tokens={tokens} set={set} themes={themes} themeLabels={themeLabels} />
        {groups.length ? (
          groups.map(([group, list]) => {
            const isCollapsed = collapsed[group] ?? (list.length > 40 && !q && cat === "all")
            const changed = list.filter((t) => changedNames.has(t.name)).length
            return (
              <section key={group} className="border-b border-line-soft">
                <button
                  type="button"
                  onClick={() => setCollapsed((c) => ({ ...c, [group]: !isCollapsed }))}
                  className="sticky top-0 z-[1] flex h-8 w-full items-center gap-1 bg-panel px-2 text-left hover:bg-hover"
                >
                  {isCollapsed ? <ChevronRight size={12} className="text-fg-3" /> : <ChevronDown size={12} className="text-fg-3" />}
                  <span className="truncate text-2xs font-semibold text-fg">{group}</span>
                  <span className="text-2xs text-fg-3">{list.length}</span>
                  {changed ? <Badge tone="accent">{changed} changed</Badge> : null}
                  <span className="flex-1" />
                  <span className="flex gap-[18px] pr-[52px] text-[9px] uppercase tracking-[0.06em] text-fg-3">
                    {themes.map((th) => (
                      <span key={th} className="w-3.5 text-center" title={themeLabels[th]}>
                        {(themeLabels[th] ?? th).slice(0, 1)}
                      </span>
                    ))}
                  </span>
                </button>
                {!isCollapsed ? (
                  <div className="pb-1">
                    {list.map((t) => (
                      <TokenRow
                        key={t.name}
                        refCb={(el) => (el ? rowRefs.current.set(t.name, el) : rowRefs.current.delete(t.name))}
                        name={t.name}
                        entry={t.entry}
                        tokens={tokens}
                        set={set}
                        themes={themes}
                        themeLabels={themeLabels}
                        open={editing === t.name}
                      />
                    ))}
                  </div>
                ) : null}
              </section>
            )
          })
        ) : (
          <div className="p-4">
            <Hint>No token matches.</Hint>
          </div>
        )}
      </PanelScroll>
      {toast}
    </div>
  )
}

// ── toolbar: set picker, set menu, export ────────────────────────────────────────────────────────

function Toolbar({ sets, set, onToast }: { sets: TokenSet[]; set: TokenSet | null; onToast: (m: string) => void }) {
  const [menu, setMenu] = useState<null | "sets" | "more" | "export">(null)
  const [renaming, setRenaming] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const pickRef = useRef<HTMLButtonElement>(null)
  const moreRef = useRef<HTMLButtonElement>(null)
  const exportRef = useRef<HTMLButtonElement>(null)
  const s = useStore.getState
  const changed = set ? setTouched(set) : null
  const nChanged = changed ? changed.overridden.length + changed.added.length : 0

  const newSet = () => {
    const name = set ? `${set.name} copy` : "Untitled set"
    const id = s().createTokenSet(name, set?.id ?? null)
    s().activateTokenSet(id)
    setRenaming(true)
  }
  const doExport = async (format: TokenExportFormat) => {
    try {
      const text = await exportTokensText(set?.id ?? null, format)
      await navigator.clipboard.writeText(text)
      onToast(`${format.toUpperCase()} copied (${text.length.toLocaleString()} chars)`)
    } catch (err) {
      onToast(err instanceof Error ? err.message : "Export failed")
    }
  }
  const setItems: MenuItem[] = [
    { label: "Captured tokens", hint: "as captured", checked: !set, onSelect: () => s().activateTokenSet(null) },
    ...sets.map((t) => ({ label: t.name, checked: set?.id === t.id, hint: `${setTouched(t).overridden.length + setTouched(t).added.length}`, onSelect: () => s().activateTokenSet(t.id) })),
    { separator: true, label: "" },
    { label: set ? "New set (duplicate current)" : "New set", icon: <Plus size={12} />, onSelect: newSet },
  ]
  const moreItems: MenuItem[] = [
    { label: "Rename…", icon: <Pencil size={12} />, disabled: !set, onSelect: () => setRenaming(true) },
    { label: "Duplicate", icon: <Layers size={12} />, disabled: !set, onSelect: newSet },
    { separator: true, label: "" },
    { label: "Delete set…", icon: <Trash2 size={12} />, danger: true, disabled: !set, onSelect: () => setConfirmDelete(true) },
  ]
  const exportItems: MenuItem[] = [
    { label: "Copy CSS", hint: ":root / .dark", onSelect: () => void doExport("css") },
    { label: "Copy JSON", hint: "{ theme: { name } }", onSelect: () => void doExport("json") },
    { label: "Copy DTCG", hint: "W3C tokens", onSelect: () => void doExport("dtcg") },
    { separator: true, label: "" },
    { label: "Download CSS", onSelect: () => window.open(tokensExportUrl(set?.id ?? null, "css", true), "_blank") },
    { label: "Download DTCG", onSelect: () => window.open(tokensExportUrl(set?.id ?? null, "dtcg", true), "_blank") },
  ]

  return (
    <div className="shrink-0 border-b border-line-soft px-2 py-2">
      <div className="flex items-center gap-1">
        {renaming && set ? (
          <input
            autoFocus
            defaultValue={set.name}
            onFocus={(e) => e.target.select()}
            onBlur={(e) => {
              if (e.target.value.trim()) s().renameTokenSet(set.id, e.target.value)
              setRenaming(false)
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") (e.target as HTMLInputElement).blur()
              if (e.key === "Escape") {
                e.stopPropagation()
                setRenaming(false)
              }
            }}
            className="h-7 min-w-0 flex-1 rounded-[5px] bg-panel-2 px-2 text-2xs font-medium text-fg outline-none ring-1 ring-accent"
          />
        ) : (
          <button
            ref={pickRef}
            type="button"
            onClick={() => setMenu(menu === "sets" ? null : "sets")}
            className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-[5px] px-2 text-left hover:bg-hover"
            title="Token set: overrides applied to every frame"
          >
            <Layers size={13} className={set ? "shrink-0 text-accent-fg" : "shrink-0 text-fg-3"} />
            <span className="min-w-0 flex-1 truncate text-2xs font-semibold text-fg">{set ? set.name : "Captured tokens"}</span>
            {set ? <span className="shrink-0 text-2xs text-fg-3">{nChanged} changed</span> : null}
            <ChevronDown size={12} className="shrink-0 text-fg-3" />
          </button>
        )}
        <IconBtn label={set ? "Tweak colours: roles, pickers, before / after" : "Pick a set to tweak its colours"} disabled={!set} onClick={() => set && openTweak(set.id)}>
          <SlidersHorizontal size={13} />
        </IconBtn>
        <IconBtn ref={moreRef} label="Set actions" onClick={() => setMenu(menu === "more" ? null : "more")} active={menu === "more"}>
          <MoreHorizontal size={14} />
        </IconBtn>
        <IconBtn ref={exportRef} label="Export tokens" onClick={() => setMenu(menu === "export" ? null : "export")} active={menu === "export"}>
          <Download size={13} />
        </IconBtn>
      </div>
      {confirmDelete && set ? (
        <div className="mt-1.5 flex items-center gap-1.5 rounded-md bg-panel-2 p-1.5">
          <span className="min-w-0 flex-1 truncate text-2xs text-fg-2">Delete “{set.name}”?</span>
          <Button
            className="h-6"
            tone="danger"
            onClick={() => {
              s().deleteTokenSet(set.id)
              setConfirmDelete(false)
            }}
          >
            Delete
          </Button>
          <Button className="h-6" onClick={() => setConfirmDelete(false)}>
            Cancel
          </Button>
        </div>
      ) : null}
      {set ? <EditingBadge target={{ kind: "tokenSet", id: set.id }} variant="panel" /> : null}
      {!set ? <Hint className="mt-1 px-1">Showing the captured values. Editing any token starts a new set.</Hint> : null}
      <BoundSetsHint />
      {menu === "sets" ? <Menu anchor={pickRef.current} items={setItems} onClose={() => setMenu(null)} width={264} /> : null}
      {menu === "more" ? <Menu anchor={moreRef.current} items={moreItems} onClose={() => setMenu(null)} width={180} /> : null}
      {menu === "export" ? <Menu anchor={exportRef.current} items={exportItems} onClose={() => setMenu(null)} width={230} /> : null}
    </div>
  )
}

function RenderProgress() {
  const p = useStore((s) => s.renderProgress)
  const css = useStore((s) => s.overrideCss)
  if (!p || !css) return null
  const pct = p.total ? Math.round((p.done / p.total) * 100) : 0
  return (
    <div className="shrink-0 border-b border-line-soft px-4 py-1.5" title="Frames shown as images are re-rendered with the active set (visible ones first)">
      <div className="flex items-center gap-2 text-[10.5px] text-fg-3">
        {p.running ? <span className="inline-block h-2.5 w-2.5 shrink-0 animate-[lp-spin_0.9s_linear_infinite] rounded-full border-[1.5px] border-accent border-t-transparent" /> : <Check size={11} className="shrink-0 text-ok" />}
        <span className="min-w-0 flex-1 truncate">
          {p.running ? `Re-rendering frames ${p.done}/${p.total}` : `${p.done - p.failed} frame${p.done - p.failed === 1 ? "" : "s"} re-rendered`}
          {p.failed ? <span className="text-danger"> · {p.failed} failed</span> : null}
        </span>
        <span className="tabular-nums">{pct}%</span>
      </div>
      <div className="mt-1 h-[3px] overflow-hidden rounded-full bg-hover">
        <div className="h-full rounded-full bg-accent transition-[width] duration-300" style={{ width: `${pct}%` }} />
      </div>
    </div>
  )
}

// ── rows ─────────────────────────────────────────────────────────────────────────────────────────

function Preview({ entry, name, theme, tokens, set }: { entry?: TokenEntry; name: string; theme: string; tokens: TokensFile; set: TokenSet | null }) {
  const cat = entry?.category ?? "color"
  const dv = displayValue(name, theme, tokens, set)
  const declaredHere = !entry || !!entry.values[theme] || isOverridden(name, theme, set)
  if (!declaredHere) return <span className="h-3.5 w-3.5 rounded-[3px] border border-dashed border-line-strong" title="Not declared in this theme" />
  if (cat === "color") {
    const cap = displayValue(name, theme, tokens, null).hex
    const over = isOverridden(name, theme, set) || dv.changed
    return <Swatch color={over ? cap : dv.hex} split={over ? dv.hex : null} title={`${dv.value}${over ? `\ncaptured ${cap}` : ""}`} />
  }
  if (cat === "radius")
    return <span className="h-3.5 w-3.5 border-[1.5px] border-fg-3" style={{ borderRadius: Math.min(7, parseFloat(dv.value) || 0) }} title={dv.value} />
  if (cat === "shadow") return <span className="h-3.5 w-3.5 rounded-[3px] bg-white" style={{ boxShadow: dv.value }} title={dv.value} />
  return null
}

/** Short value for a row: an alias reads "→ gray-900", a literal as written. */
function shortValue(v: string | undefined): string {
  if (!v) return ""
  const alias = /^var\(\s*--([A-Za-z0-9_-]+)\s*(?:,[^)]*)?\)$/.exec(v.trim())
  return alias ? `→ ${alias[1]}` : v.trim()
}

function TokenRow({ name, entry, tokens, set, themes, themeLabels, open, refCb }: { name: string; entry?: TokenEntry; tokens: TokensFile; set: TokenSet | null; themes: string[]; themeLabels: Record<string, string>; open: boolean; refCb: (el: HTMLDivElement | null) => void }) {
  const overridden = themes.some((th) => isOverridden(name, th, set))
  const derived = !overridden && themes.some((th) => displayValue(name, th, tokens, set).changed)
  const valueText = shortValue(declaredValue(name, themes[0], tokens, set))
  return (
    <div ref={refCb}>
      <button
        type="button"
        onClick={() => useStore.getState().setEditingToken(open ? null : name)}
        className={cx("group flex h-7 w-full items-center gap-2 pl-4 pr-3 text-left", open ? "bg-accent-soft" : "hover:bg-hover")}
        title={themes.map((th) => `${themeLabels[th] ?? th}: ${entry?.values[th]?.declared ?? set?.added?.[th]?.[name] ?? "—"}`).join("\n")}
      >
        <span className={cx("min-w-0 flex-1 truncate font-mono text-[10.5px]", open ? "text-accent-fg" : "text-fg")}>{name}</span>
        {overridden ? <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" title="Changed in this set" /> : derived ? <span className="h-1.5 w-1.5 shrink-0 rounded-full border border-accent" title="Changes through a token it references" /> : null}
        {valueText ? <span className="max-w-[76px] shrink-0 truncate font-mono text-[10px] text-fg-3">{valueText}</span> : null}
        <span className="flex shrink-0 items-center gap-1">
          {themes.map((th) => (
            <span key={th} className="flex w-3.5 justify-center">
              <Preview entry={entry} name={name} theme={th} tokens={tokens} set={set} />
            </span>
          ))}
        </span>
        <UsageCount entry={entry} />
      </button>
      {open ? <TokenEditor token={entry} name={name} tokens={tokens} set={set} themes={themes} themeLabels={themeLabels} /> : null}
    </div>
  )
}

const compact = (n: number) => (n >= 10000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${num(n / 1000, 1)}k` : String(n))

/** Elements that paint from the token (not the ones that merely share its value); "unused" when none. */
function UsageCount({ entry }: { entry?: TokenEntry }) {
  if (!entry) return <span className="w-9 shrink-0 text-right text-[10px] text-fg-3">new</span>
  if (entry.refElements === undefined) {
    // an older capture: only the value matches are known
    return (
      <span className="w-9 shrink-0 text-right text-[10px] tabular-nums text-fg-3" title={`${entry.usage ?? 0} elements share its value (re-capture for real usage) · ${entry.refs} var() refs`}>
        {entry.usage != null ? `≈${compact(entry.usage)}` : `${entry.refs}r`}
      </span>
    )
  }
  if (!entry.refElements)
    return (
      <span className="w-9 shrink-0 text-right text-[9.5px] font-semibold uppercase tracking-[0.02em] text-warn" title={entry.refs ? `Referenced ${entry.refs}× in the CSS, but nothing on the captured screens paints from it` : "Not referenced in the captured CSS"}>
        unused
      </span>
    )
  return (
    <span
      className="w-9 shrink-0 text-right text-[10px] tabular-nums text-fg-3"
      title={`${entry.refElements} elements on ${entry.refFrames ?? 0} frames paint from it${entry.usage != null ? ` · ${entry.usage} share its value` : ""} · ${entry.refs} var() refs`}
    >
      {compact(entry.refElements)}
    </span>
  )
}

// ── contrast pairs ───────────────────────────────────────────────────────────────────────────────

function PairsSection({ tokens, set, themes, themeLabels }: { tokens: TokensFile; set: TokenSet | null; themes: string[]; themeLabels: Record<string, string> }) {
  const pairs = useMemo(() => contrastPairs(tokens, set ? setTouched(set).added : []), [tokens, set])
  const rows = useMemo(
    () =>
      pairs.map((p) => ({
        ...p,
        ratios: themes.map((th) => {
          const fg = displayValue(p.fg, th, tokens, set).hex
          const bg = displayValue(p.bg, th, tokens, set).hex
          return fg && bg ? contrastRatio(fg, bg) : null
        }),
      })),
    [pairs, themes, tokens, set],
  )
  const fails = rows.reduce((n, r) => n + r.ratios.filter((x) => x != null && x < 4.5).length, 0)
  const [open, setOpen] = useState(fails > 0)
  if (!rows.length) return null
  return (
    <section className="border-b border-line-soft">
      <button type="button" onClick={() => setOpen(!open)} className="flex h-8 w-full items-center gap-1 px-2 text-left hover:bg-hover">
        {open ? <ChevronDown size={12} className="text-fg-3" /> : <ChevronRight size={12} className="text-fg-3" />}
        <span className="text-2xs font-semibold text-fg">Contrast pairs</span>
        <span className="text-2xs text-fg-3">{rows.length}</span>
        {fails ? <Badge tone="fail">{fails} below AA</Badge> : <Badge tone="ok">all AA</Badge>}
        <span className="flex-1" />
        <span className="flex gap-1 pr-1 text-[9px] uppercase tracking-[0.06em] text-fg-3">
          {themes.map((th) => (
            <span key={th} className="w-11 text-center">
              {themeLabels[th] ?? th}
            </span>
          ))}
        </span>
      </button>
      {open ? (
        <div className="pb-1.5">
          {rows.map((r) => (
            <button
              key={`${r.fg}|${r.bg}`}
              type="button"
              onClick={() => useStore.getState().setEditingToken(r.fg)}
              className="flex h-7 w-full items-center gap-2 pl-4 pr-3 text-left hover:bg-hover"
              title={`${r.fg} on ${r.bg}`}
            >
              <span className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-fg-2">
                {r.fg.replace(/^--/, "")} <span className="text-fg-3">/</span> {r.bg.replace(/^--/, "")}
              </span>
              {r.ratios.map((x, i) => (
                <span
                  key={themes[i]}
                  className={cx(
                    "w-11 shrink-0 rounded py-px text-center text-[10px] font-semibold tabular-nums",
                    x == null ? "text-fg-3" : x >= 4.5 ? "bg-[color-mix(in_srgb,var(--ui-ok)_14%,transparent)] text-ok" : x >= 3 ? "bg-[color-mix(in_srgb,var(--ui-warn)_16%,transparent)] text-warn" : "bg-[color-mix(in_srgb,var(--ui-danger)_16%,transparent)] text-danger",
                  )}
                  title={x == null ? "Not a color in this theme" : x >= 4.5 ? "AA" : x >= 3 ? "AA large text only" : "Fails AA"}
                >
                  {x == null ? "–" : num(x, 1)}
                </span>
              ))}
            </button>
          ))}
        </div>
      ) : null}
    </section>
  )
}
