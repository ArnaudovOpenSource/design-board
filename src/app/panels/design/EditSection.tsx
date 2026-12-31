/** Design panel state (d): editing an element of an entered proposal (text, classes, inline styles, structure). */
import { useEffect, useMemo, useRef, useState } from "react"
import { ArrowDown, ArrowUp, CopyPlus, GitFork, Pipette, Plus, Redo2, Trash2, Type, Undo2, X } from "lucide-react"
import type { ElementRef } from "../../store/contract"
import type { TokensFile, TokenSet } from "../../../shared/types"
import { nodeId as nid } from "../../../shared/ids"
import { useStore } from "../../store"
import type { CssIndex } from "../../lib/css-index"
import {
  addClass,
  canMove,
  commitTextEdit,
  deleteEl,
  duplicateEl,
  editTarget,
  isTextEditable,
  moveEl,
  redo,
  removeClass,
  setInlineStyle,
  startTextEdit,
  undo,
  useEditStore,
  useProposalEditState,
} from "../../lib/dom-edit"
import { displayValue } from "../tokens/resolve"
import { Badge, Button, Floating, Hint, IconBtn, Row, Section, Swatch, cx, useToast } from "./ui"

export function ForkToEdit({ frameId }: { frameId: string }) {
  const [busy, setBusy] = useState(false)
  const [toast, showToast] = useToast()
  return (
    <Section title="Edit">
      <Hint className="mb-2">Captured frames are read-only. Fork this frame into a proposal to edit its text, classes and styles.</Hint>
      <Button
        tone="proposal"
        disabled={busy}
        className="w-full"
        onClick={async () => {
          setBusy(true)
          try {
            const s = useStore.getState()
            const id = await s.createProposal(frameId)
            s.focusNode(nid.proposal(id))
          } catch (err) {
            showToast(err instanceof Error ? err.message : "Could not create the proposal")
          } finally {
            setBusy(false)
          }
        }}
      >
        <GitFork size={12} /> Fork as proposal to edit
      </Button>
      {toast}
    </Section>
  )
}

const STYLE_PROPS: { prop: string; label: string; color?: boolean; computed: string }[] = [
  { prop: "color", label: "Text color", color: true, computed: "color" },
  { prop: "background", label: "Background", color: true, computed: "background-color" },
  { prop: "border-color", label: "Border", color: true, computed: "border-top-color" },
  { prop: "border-radius", label: "Radius", computed: "border-radius" },
  { prop: "padding", label: "Padding", computed: "padding" },
  { prop: "gap", label: "Gap", computed: "gap" },
  { prop: "font-size", label: "Font size", computed: "font-size" },
  { prop: "font-weight", label: "Weight", computed: "font-weight" },
  { prop: "line-height", label: "Line height", computed: "line-height" },
  { prop: "letter-spacing", label: "Tracking", computed: "letter-spacing" },
  { prop: "width", label: "Width", computed: "width" },
  { prop: "height", label: "Height", computed: "height" },
  { prop: "margin", label: "Margin", computed: "margin" },
]

/** "16" → "16px", "8 24" → "8px 24px": a plain number in a field of lengths means pixels. */
const LENGTHS = new Set(["border-radius", "padding", "gap", "font-size", "letter-spacing", "width", "height", "margin"])
const withUnit = (prop: string, v: string) => (LENGTHS.has(prop) ? v.trim().replace(/(^|\s)(-?\d*\.?\d+)(?=\s|$)/g, (_, a: string, n: string) => a + (Number(n) ? `${n}px` : n)) : v.trim())

/** The names of the colours a drawing brings itself (its brand's values, or its own :root). */
function ownColors(doc: Document): { name: string; hex: string }[] {
  const out = new Map<string, string>()
  const cs = doc.defaultView?.getComputedStyle(doc.documentElement)
  for (const sheet of Array.from(doc.styleSheets)) {
    let rules: CSSRuleList
    try {
      rules = sheet.cssRules
    } catch {
      continue
    }
    for (const r of Array.from(rules)) {
      if (r.type !== 1 || !/(^|,)\s*(:root|html)\b/.test((r as CSSStyleRule).selectorText)) continue
      const st = (r as CSSStyleRule).style
      for (const name of Array.from(st)) {
        if (!name.startsWith("--") || out.has(name)) continue
        const hex = hexOf(cs?.getPropertyValue(name).trim() ?? "")
        if (hex) out.set(name, hex)
      }
    }
  }
  return [...out].map(([name, hex]) => ({ name, hex }))
}

/** Any opaque colour as #rrggbb, for the native colour field; null when it is not a colour. */
function hexOf(v: string): string | null {
  if (!v || !CSS.supports("color", v) || /^(inherit|initial|unset|currentcolor|transparent)$/i.test(v)) return null
  const c = document.createElement("canvas").getContext("2d")
  if (!c) return null
  c.fillStyle = "#000000"
  c.fillStyle = v
  const s = String(c.fillStyle)
  if (s.startsWith("#")) return s
  const m = /^rgba?\((\d+), (\d+), (\d+)/.exec(s)
  return m ? `#${m.slice(1, 4).map((n) => Number(n).toString(16).padStart(2, "0")).join("")}` : null
}

export function EditSection({
  sel,
  el,
  proposalId,
  index,
  tokens,
  set,
  theme,
}: {
  sel: ElementRef
  el: Element
  proposalId: string
  index: CssIndex | null
  tokens: TokensFile | null
  set: TokenSet | null
  theme: string
}) {
  const state = useProposalEditState(proposalId)
  const drawn = useStore((s) => !!s.board.proposals.find((p) => p.id === proposalId)?.sizes)
  const textEditing = useEditStore((s) => s.textEditing)
  const version = useEditStore((s) => s.version)
  const editingThis = textEditing?.node === sel.node && textEditing.el === sel.el
  const target = () => editTarget(sel.node)
  const doc = el.ownerDocument
  const isRoot = el === doc.body || el === doc.documentElement

  // ⌘Z / ⇧⌘Z / ⌘D while the board (not the frame) has focus
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return
      const tg = e.target as HTMLElement | null
      if (tg?.closest?.("input, textarea, select, [contenteditable]")) return
      const t = editTarget(sel.node)
      if (!t) return
      const k = e.key.toLowerCase()
      if (k === "z") {
        e.preventDefault()
        if (e.shiftKey) redo(t)
        else undo(t)
      } else if (k === "y") {
        e.preventDefault()
        redo(t)
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [sel.node])

  const status = state.error ? (
    <span className="text-danger" title={state.error}>
      Save failed
    </span>
  ) : state.saving || state.dirty ? (
    "Saving…"
  ) : state.savedAt ? (
    "Saved"
  ) : null

  return (
    <Section
      title={
        <span className="flex items-center gap-1.5">
          {drawn ? "Change it" : <>Edit <Badge tone="proposal">Proposal</Badge></>}
        </span>
      }
      right={
        <>
          <span className="mr-1 text-2xs text-fg-3">{status}</span>
          <IconBtn label="Undo (⌘Z)" disabled={!state.canUndo} onClick={() => target() && undo(target()!)}>
            <Undo2 size={13} />
          </IconBtn>
          <IconBtn label="Redo (⇧⌘Z)" disabled={!state.canRedo} onClick={() => target() && redo(target()!)}>
            <Redo2 size={13} />
          </IconBtn>
        </>
      }
    >
      {/* text */}
      <Row label="Text">
        {editingThis ? (
          <>
            <span className="min-w-0 flex-1 truncate text-accent-fg">Editing in the frame…</span>
            <Button className="h-6" primary onClick={() => commitTextEdit()}>
              Done
            </Button>
          </>
        ) : (
          <Button
            className="h-6 flex-1"
            disabled={!isTextEditable(el)}
            title={isTextEditable(el) ? "Edit the text in place (double-click, F2). Enter commits, Esc cancels." : "Only elements with their own text can be edited"}
            onClick={() => {
              const t = target()
              if (t) startTextEdit(t, el as HTMLElement)
            }}
          >
            <Type size={12} /> Edit text in place
          </Button>
        )}
      </Row>

      {/* classes */}
      <ClassEditor key={`${sel.el}-${version}`} el={el} index={index} onAdd={(c) => target() && addClass(target()!, el, c)} onRemove={(c) => target() && removeClass(target()!, el, c)} />

      {/* inline styles */}
      <div className="mt-1.5 border-t border-line-soft pt-1.5">
        <div className="mb-0.5 text-2xs font-medium text-fg-2">{drawn ? "Look" : "Inline style"}</div>
        {STYLE_PROPS.map((p) => (
          <StyleRow key={`${p.prop}-${sel.el}-${version}`} drawn={drawn} el={el} spec={p} tokens={tokens} set={set} theme={theme} onSet={(v) => target() && setInlineStyle(target()!, el, p.prop, v)} />
        ))}
      </div>

      {/* structure */}
      <div className="mt-1.5 grid grid-cols-4 gap-1 border-t border-line-soft pt-2">
        <Button className="h-7 px-1" disabled={isRoot} title="Duplicate (⌘D)" onClick={() => target() && duplicateEl(target()!, el)}>
          <CopyPlus size={13} />
        </Button>
        <Button className="h-7 px-1" disabled={isRoot || !canMove(el, -1)} title="Move up (before the previous sibling)" onClick={() => target() && moveEl(target()!, el, -1)}>
          <ArrowUp size={13} />
        </Button>
        <Button className="h-7 px-1" disabled={isRoot || !canMove(el, 1)} title="Move down (after the next sibling)" onClick={() => target() && moveEl(target()!, el, 1)}>
          <ArrowDown size={13} />
        </Button>
        <Button className="h-7 px-1" tone="danger" disabled={isRoot} title="Delete (⌫)" onClick={() => target() && deleteEl(target()!, el)}>
          <Trash2 size={13} />
        </Button>
      </div>
      <Hint className="mt-1.5">{drawn ? "Saves by itself, for all widths at once. A plain number means pixels." : "Edits save automatically to the proposal file."}</Hint>
    </Section>
  )
}

// ── classes ──────────────────────────────────────────────────────────────────────────────────────

function rank(all: string[], q: string, exclude: Set<string>): string[] {
  const ql = q.toLowerCase()
  const starts: string[] = []
  const contains: string[] = []
  for (const c of all) {
    if (exclude.has(c)) continue
    const cl = c.toLowerCase()
    if (cl.startsWith(ql)) starts.push(c)
    else if (cl.includes(ql)) contains.push(c)
    if (starts.length > 60) break
  }
  starts.sort((a, b) => a.length - b.length)
  return [...starts, ...contains].slice(0, 50)
}

function ClassEditor({ el, index, onAdd, onRemove }: { el: Element; index: CssIndex | null; onAdd: (c: string) => void; onRemove: (c: string) => void }) {
  const classes = Array.from(el.classList)
  const [q, setQ] = useState("")
  const [hi, setHi] = useState(0)
  const [focus, setFocus] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const all = useMemo(() => index?.availableClasses() ?? [], [index])
  const list = useMemo(() => (q.trim() ? rank(all, q.trim(), new Set(classes)) : []), [all, q])
  const typed = q.trim()
  const unknown = typed && index && !typed.split(/\s+/).every((c) => index.hasClass(c))
  const commit = (c: string) => {
    if (!c.trim()) return
    onAdd(c.trim())
    setQ("")
    setHi(0)
  }
  return (
    <div className="mt-1.5 border-t border-line-soft pt-1.5">
      <div className="mb-1 flex items-center justify-between">
        <span className="text-2xs font-medium text-fg-2">Classes</span>
        <span className="text-[10px] text-fg-3">{classes.length}</span>
      </div>
      <div className="flex flex-wrap gap-1">
        {classes.map((c) => (
          <span key={c} className={cx("group inline-flex h-5 max-w-full items-center gap-0.5 rounded bg-panel-2 pl-1.5 pr-0.5 font-mono text-[10.5px] text-fg-2", index && !index.hasClass(c) && "text-warn")}>
            <span className="truncate">{c}</span>
            <button type="button" title={`Remove ${c}`} onClick={() => onRemove(c)} className="flex h-4 w-4 shrink-0 items-center justify-center rounded text-fg-3 hover:bg-active hover:text-danger">
              <X size={10} />
            </button>
          </span>
        ))}
      </div>
      <div className="relative mt-1.5 flex items-center gap-1">
        <input
          ref={inputRef}
          value={q}
          placeholder="Add class…"
          spellCheck={false}
          onFocus={() => setFocus(true)}
          onBlur={() => setTimeout(() => setFocus(false), 120)}
          onChange={(e) => {
            setQ(e.target.value)
            setHi(0)
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault()
              setHi((h) => Math.min(h + 1, Math.max(list.length - 1, 0)))
            } else if (e.key === "ArrowUp") {
              e.preventDefault()
              setHi((h) => Math.max(h - 1, 0))
            } else if (e.key === "Enter") {
              e.preventDefault()
              commit(list.length && focus && list[hi] && !e.shiftKey ? list[hi] : q)
            } else if (e.key === "Escape") {
              e.stopPropagation()
              setQ("")
              inputRef.current?.blur()
            }
          }}
          className="h-6 min-w-0 flex-1 rounded-[5px] bg-panel-2 px-1.5 font-mono text-[10.5px] text-fg outline-none placeholder:font-sans placeholder:text-fg-3 focus:ring-1 focus:ring-accent"
        />
        <IconBtn label="Add class" disabled={!typed} onClick={() => commit(q)}>
          <Plus size={13} />
        </IconBtn>
      </div>
      {unknown ? <Hint className="mt-1 text-warn">No rule for this class in the captured CSS — it will have no effect.</Hint> : null}
      {focus && list.length ? (
        <Floating anchor={inputRef.current} width={inputRef.current?.offsetWidth ?? 220} placement="below">
          <div className="lp-scroll max-h-56 overflow-y-auto py-1">
            {list.map((c, i) => (
              <button
                key={c}
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault()
                  commit(c)
                }}
                onMouseEnter={() => setHi(i)}
                className={cx("block h-6 w-full truncate px-2 text-left font-mono text-[10.5px]", i === hi ? "bg-accent text-on-accent" : "text-fg")}
              >
                {c}
              </button>
            ))}
          </div>
        </Floating>
      ) : null}
    </div>
  )
}

// ── inline style rows ────────────────────────────────────────────────────────────────────────────

function StyleRow({
  el,
  spec,
  tokens,
  set,
  theme,
  onSet,
  drawn,
}: {
  drawn: boolean
  el: Element
  spec: (typeof STYLE_PROPS)[number]
  tokens: TokensFile | null
  set: TokenSet | null
  theme: string
  onSet: (value: string | null) => void
}) {
  const inline = (el as HTMLElement).style?.getPropertyValue(spec.prop) ?? ""
  const computed = el.ownerDocument.defaultView?.getComputedStyle(el).getPropertyValue(spec.computed) ?? ""
  const [val, setVal] = useState(inline)
  const [picker, setPicker] = useState(false)
  const btn = useRef<HTMLButtonElement>(null)
  const now = spec.color ? hexOf(computed) : null
  const swatch = now && !/^rgba\(.*, 0\)$/.test(computed) ? now : null
  return (
    <Row label={spec.label}>
      <input
        value={val}
        placeholder={swatch ?? computed}
        spellCheck={false}
        onChange={(e) => setVal(e.target.value)}
        onBlur={() => val !== inline && onSet(withUnit(spec.prop, val) || null)}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur()
          if (e.key === "Escape") {
            e.stopPropagation()
            setVal(inline)
          }
        }}
        className={cx(
          "h-6 min-w-0 flex-1 rounded-[5px] bg-panel-2 px-1.5 font-mono text-[10.5px] text-fg outline-none placeholder:text-fg-3 focus:ring-1 focus:ring-accent",
          inline && "ring-1 ring-proposal/60",
        )}
      />
      {spec.color ? (
        <button
          ref={btn}
          type="button"
          title="Pick a color token"
          onClick={() => setPicker((p) => !p)}
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[5px] text-fg-3 hover:bg-hover hover:text-fg"
        >
          {swatch ? <Swatch color={swatch} size={12} /> : <Pipette size={12} />}
        </button>
      ) : null}
      <button
        type="button"
        title="Remove the inline value"
        disabled={!inline}
        onClick={() => {
          setVal("")
          onSet(null)
        }}
        className="flex h-6 w-5 shrink-0 items-center justify-center rounded text-fg-3 hover:text-danger disabled:invisible"
      >
        <X size={11} />
      </button>
      {picker ? (
        <TokenPicker
          anchor={btn.current}
          tokens={tokens}
          set={set}
          theme={theme}
          own={drawn ? ownColors(el.ownerDocument) : undefined}
          now={now}
          onColor={(hex) => {
            setVal(hex)
            onSet(hex)
          }}
          onClose={() => setPicker(false)}
          onPick={(name) => {
            setPicker(false)
            setVal(`var(${name})`)
            onSet(`var(${name})`)
          }}
        />
      ) : null}
    </Row>
  )
}

export function TokenPicker({
  anchor,
  tokens,
  set,
  theme,
  own = [],
  now,
  onColor,
  onPick,
  onClose,
}: {
  anchor: HTMLElement | null
  tokens: TokensFile | null
  set: TokenSet | null
  theme: string
  /** colours the document brings itself, offered first */
  own?: { name: string; hex: string }[]
  now?: string | null
  /** any colour, not only a named one */
  onColor?: (hex: string) => void
  onPick: (name: string) => void
  onClose: () => void
}) {
  const [q, setQ] = useState("")
  const names = useMemo(() => {
    // a drawing with colours of its own knows only those: the names of the captured apps mean nothing in it
    if (own.length) return []
    const list = [...(tokens?.tokens.filter((t) => t.category === "color").map((t) => t.name) ?? []), ...Object.keys(set?.added?.[theme] ?? {})]
    const ql = q.trim().toLowerCase()
    return ql ? list.filter((n) => n.toLowerCase().includes(ql)) : list
  }, [tokens, set, theme, q, own.length])
  return (
    <Floating anchor={anchor} onClose={onClose} width={240} placement="below">
      <div className="border-b border-line-soft p-1.5">
        <input
          autoFocus
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={own.length ? "Search its colours…" : "Search color tokens…"}
          className="h-6 w-full rounded-[5px] bg-panel-2 px-1.5 text-2xs text-fg outline-none placeholder:text-fg-3"
        />
      </div>
      {onColor ? (
        <label className="flex h-8 cursor-pointer items-center gap-2 border-b border-line-soft px-2 text-2xs text-fg hover:bg-hover">
          <input type="color" defaultValue={now ?? "#000000"} aria-label="Any colour" onChange={(e) => onColor(e.target.value)} className="h-4 w-4 shrink-0 cursor-pointer rounded border-0 bg-transparent p-0" />
          Any colour
        </label>
      ) : null}
      <div className="lp-scroll max-h-64 overflow-y-auto py-1">
        {own
          .filter((o) => o.name.includes(q.trim().toLowerCase()))
          .map((o) => (
            <button key={o.name} type="button" onClick={() => onPick(o.name)} className="flex h-6 w-full items-center gap-2 px-2 text-left hover:bg-hover">
              <Swatch color={o.hex} size={12} />
              <span className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-fg">{o.name}</span>
            </button>
          ))}
        {names.slice(0, 200).map((n) => (
          <button key={n} type="button" onClick={() => onPick(n)} className="flex h-6 w-full items-center gap-2 px-2 text-left hover:bg-hover">
            <Swatch color={displayValue(n, theme, tokens, set).hex} size={12} />
            <span className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-fg">{n}</span>
          </button>
        ))}
        {!names.length && !own.length ? <div className="px-2 py-1.5 text-2xs text-fg-3">No color token matches.</div> : null}
      </div>
    </Floating>
  )
}
