/**
 * @mentions in the comment composer and in sticky notes (docs/COLLAB.md §7): typing "@" offers the
 * agent first, then the people online, then everyone who wrote on the board; ↑/↓ choose, Enter or Tab
 * inserts "@Name ", Esc closes the list (the composer stays open). Mentioning the agent assigns the
 * thread / note to it (annotate slice). `MentionText` highlights mentions in rendered text.
 *
 * The list is portalled to <body> and placed at the caret (a mirror element measures it), so it keeps
 * a constant screen size whether the textarea sits in a 1/zoom popover or in a note scaled with the
 * canvas. Its rows never take focus (mousedown is prevented): a note's textarea commits on blur.
 */
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react"
import { createPortal } from "react-dom"
import { Sparkles } from "lucide-react"
import { mentionSpans } from "../../../shared/inbox"
import { useStore } from "../../store"
import type { Store } from "../../store/contract"
import { avatarColor, initialOf } from "./thread-utils"
import { agentOf } from "./people"

export interface MentionCandidate {
  name: string
  color: string
  kind: "agent" | "online" | "person"
}

const MAX_ITEMS = 7
const NOT_A_NAME = new Set(["?", "anonymous", "unknown"])

/** The agent, then people online (A–Z), then other authors on the board (most recent first); me excluded. */
export function mentionCandidates(s: Store, query: string): MentionCandidate[] {
  const agent = agentOf(s)
  const myName = (s.me?.name ?? s.author ?? "").trim().toLowerCase()
  const seen = new Set<string>([agent.name.toLowerCase(), myName])
  const online: MentionCandidate[] = []
  for (const p of Object.values(s.peers)) {
    if (p.kind !== "board") continue
    const name = p.name.trim()
    if (!name || seen.has(name.toLowerCase())) continue
    seen.add(name.toLowerCase())
    online.push({ name, color: p.color, kind: "online" })
  }
  online.sort((a, b) => a.name.localeCompare(b.name))
  // other authors, most recent activity first
  const last = new Map<string, { name: string; color?: string; at: string }>()
  const saw = (name: string | undefined, color: string | undefined, at: string) => {
    const n = name?.trim()
    if (!n) return
    const k = n.toLowerCase()
    if (seen.has(k)) return
    const cur = last.get(k)
    if (!cur || at > cur.at) last.set(k, { name: n, color: color ?? cur?.color, at })
  }
  for (const t of s.board.comments) for (const m of t.messages) if (!m.agent) saw(m.author, m.authorColor, m.createdAt)
  for (const n of s.board.notes) if (!n.agent) saw(n.author, n.authorColor, n.updatedAt)
  for (const p of s.board.proposals) saw(p.author, undefined, p.updatedAt)
  const others = [...last.values()]
    .filter((a) => !NOT_A_NAME.has(a.name.toLowerCase()))
    .sort((a, b) => (a.at < b.at ? 1 : -1))
    .map((a): MentionCandidate => ({ name: a.name, color: a.color ?? avatarColor(a.name), kind: "person" }))
  const all: MentionCandidate[] = [{ name: agent.name, color: agent.color, kind: "agent" }, ...online, ...others]
  const q = query.trim().toLowerCase()
  if (!q) return all.slice(0, MAX_ITEMS)
  const starts = all.filter((c) => c.name.toLowerCase().startsWith(q))
  const words = all.filter((c) => !starts.includes(c) && c.name.toLowerCase().split(/\s+/).some((w) => w.startsWith(q)))
  const inside = all.filter((c) => !starts.includes(c) && !words.includes(c) && c.name.toLowerCase().includes(q))
  return [...starts, ...words, ...inside].slice(0, MAX_ITEMS)
}

/** An "@query" ending at the caret, not inside a word or an e-mail address. */
const TRIGGER = /(^|[^\p{L}\p{N}_@])@([\p{L}\p{N}_.'’-]{0,32})$/u

function triggerAt(value: string, caret: number): { start: number; query: string } | null {
  const m = TRIGGER.exec(value.slice(0, caret))
  return m ? { start: m.index + m[1].length, query: m[2] } : null
}

const MIRROR_PROPS = [
  "boxSizing",
  "width",
  "paddingTop",
  "paddingRight",
  "paddingBottom",
  "paddingLeft",
  "borderTopWidth",
  "borderRightWidth",
  "borderBottomWidth",
  "borderLeftWidth",
  "borderStyle",
  "fontFamily",
  "fontSize",
  "fontWeight",
  "fontStyle",
  "fontVariationSettings",
  "letterSpacing",
  "lineHeight",
  "textTransform",
  "wordSpacing",
  "textIndent",
  "tabSize",
] as const

/** Caret position inside the textarea in its own (unscaled) CSS px: top-left of the character at `pos`. */
function caretOffset(el: HTMLTextAreaElement, pos: number): { x: number; y: number; h: number } {
  const cs = getComputedStyle(el)
  const div = document.createElement("div")
  const st = div.style as unknown as Record<string, string>
  for (const p of MIRROR_PROPS) st[p] = (cs as unknown as Record<string, string>)[p]
  div.style.position = "absolute"
  div.style.visibility = "hidden"
  div.style.left = "-10000px"
  div.style.top = "0"
  div.style.whiteSpace = "pre-wrap"
  div.style.overflowWrap = "break-word"
  div.style.wordBreak = cs.wordBreak
  div.textContent = el.value.slice(0, pos)
  // the marker carries the word that starts at `pos` ("@cl"), so it wraps to the next line exactly
  // where the textarea wraps it
  const mark = document.createElement("span")
  mark.textContent = /^\S*/.exec(el.value.slice(pos))?.[0] || "​"
  div.appendChild(mark)
  document.body.appendChild(div)
  const lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.35 || 16
  const x = mark.offsetLeft + (parseFloat(cs.borderLeftWidth) || 0) - el.scrollLeft
  const y = mark.offsetTop + (parseFloat(cs.borderTopWidth) || 0) - el.scrollTop
  div.remove()
  return { x, y, h: lh }
}

export interface MentionsApi {
  /** call from the textarea's onKeyDown first; true = handled (do nothing else) */
  onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>): boolean
  /** call after the value or the caret changed (onChange, onSelect, onBlur) */
  sync(): void
  /** close the list (e.g. the editor is closing) */
  close(): void
  /** the open list (a portal) or null */
  menu: ReactNode
  open: boolean
  /** combobox ARIA for the textarea: spread them on it */
  inputProps: {
    "aria-autocomplete": "list"
    "aria-expanded": boolean
    "aria-controls"?: string
    "aria-activedescendant"?: string
  }
}

/**
 * @mention autocomplete for a controlled textarea. `setValue` receives the new text after a pick; the
 * caret is placed after the inserted "@Name ".
 */
export function useMentions(ref: RefObject<HTMLTextAreaElement | null>, setValue: (v: string) => void): MentionsApi {
  const [trigger, setTrigger] = useState<{ start: number; query: string } | null>(null)
  const [index, setIndex] = useState(0)
  const dismissed = useRef<number | null>(null)
  const listId = useId()
  // caret after a pick: placed right after the re-render that applied the new text (before the next
  // keystroke is handled), so fast typing never lands in front of the inserted name
  const pendingCaret = useRef<number | null>(null)
  useLayoutEffect(() => {
    const pos = pendingCaret.current
    const el = ref.current
    if (pos === null || !el) return
    pendingCaret.current = null
    el.focus({ preventScroll: true })
    el.setSelectionRange(pos, pos)
  })

  const sync = useCallback(() => {
    const el = ref.current
    if (!el || document.activeElement !== el) {
      setTrigger(null)
      return
    }
    const t = el.selectionStart === el.selectionEnd ? triggerAt(el.value, el.selectionStart ?? el.value.length) : null
    if (!t) dismissed.current = null
    const next = t && dismissed.current !== t.start ? t : null
    setTrigger((cur) => (cur?.start === next?.start && cur?.query === next?.query ? cur : next))
  }, [ref])

  const items = useMemo(() => (trigger ? mentionCandidates(useStore.getState(), trigger.query) : []), [trigger])
  useEffect(() => setIndex(0), [trigger?.query, trigger?.start])
  const open = !!trigger && items.length > 0

  const pick = useCallback(
    (c: MentionCandidate) => {
      const el = ref.current
      if (!el || !trigger) return
      const caret = el.selectionStart ?? el.value.length
      const before = el.value.slice(0, trigger.start)
      const after = el.value.slice(caret).replace(/^[\p{L}\p{N}_.'’-]*/u, "")
      const insert = `@${c.name} `
      const next = before + insert + after.replace(/^ /, "")
      pendingCaret.current = before.length + insert.length
      setValue(next)
      setTrigger(null)
    },
    [ref, setValue, trigger],
  )

  const onKeyDown = useCallback(
    (e: KeyboardEvent<HTMLTextAreaElement>): boolean => {
      if (!open || e.nativeEvent.isComposing) return false
      if (e.key === "ArrowDown" || (e.key === "n" && e.ctrlKey)) {
        e.preventDefault()
        setIndex((i) => (i + 1) % items.length)
        return true
      }
      if (e.key === "ArrowUp" || (e.key === "p" && e.ctrlKey)) {
        e.preventDefault()
        setIndex((i) => (i - 1 + items.length) % items.length)
        return true
      }
      if ((e.key === "Enter" && !e.shiftKey && !e.metaKey && !e.ctrlKey) || (e.key === "Tab" && !e.shiftKey)) {
        e.preventDefault()
        const c = items[Math.min(index, items.length - 1)]
        if (c) pick(c)
        return true
      }
      if (e.key === "Escape") {
        e.preventDefault()
        dismissed.current = trigger?.start ?? null
        setTrigger(null)
        return true
      }
      return false
    },
    [open, items, index, pick, trigger],
  )

  const close = useCallback(() => setTrigger(null), [])
  const menu = open && trigger ? <MentionMenu id={listId} anchor={ref} at={trigger.start} query={trigger.query} items={items} index={index} onPick={pick} onHover={setIndex} /> : null
  const inputProps = {
    "aria-autocomplete": "list" as const,
    "aria-expanded": open,
    ...(open ? { "aria-controls": listId, "aria-activedescendant": `${listId}-${Math.min(index, items.length - 1)}` } : {}),
  }
  return { onKeyDown, sync, close, menu, open, inputProps }
}

function MentionAvatar({ c }: { c: MentionCandidate }) {
  return (
    <span className={`lp-mention-av${c.kind === "agent" ? " is-agent" : ""}`} style={{ background: c.color }}>
      {c.kind === "agent" ? <Sparkles size={10} strokeWidth={2.5} /> : initialOf(c.name)}
    </span>
  )
}

function MentionMenu({
  id,
  anchor,
  at,
  query,
  items,
  index,
  onPick,
  onHover,
}: {
  id: string
  anchor: RefObject<HTMLTextAreaElement | null>
  at: number
  query: string
  items: MentionCandidate[]
  index: number
  onPick(c: MentionCandidate): void
  onHover(i: number): void
}) {
  const box = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)

  // where the "@word" starts inside the textarea (unscaled px) — again when the word grows and wraps
  const local = useRef<{ x: number; y: number; h: number } | null>(null)
  useLayoutEffect(() => {
    const el = anchor.current
    local.current = el ? caretOffset(el, at) : null
  }, [anchor, at, query])

  // follow the textarea while open (the canvas can pan or zoom under a note being edited)
  useLayoutEffect(() => {
    let raf = 0
    let last = ""
    const place = () => {
      const el = anchor.current
      const off = local.current
      const menu = box.current
      if (!el || !el.isConnected) {
        if (last !== "hidden") {
          last = "hidden"
          setPos(null)
        }
      } else if (off) {
        const r = el.getBoundingClientRect()
        const k = r.width / (el.offsetWidth || r.width || 1)
        const caretX = r.left + off.x * k
        const caretTop = r.top + off.y * k
        const caretBottom = caretTop + off.h * k
        const mw = menu?.offsetWidth ?? 240
        const mh = menu?.offsetHeight ?? 200
        let top = caretBottom + 6
        if (top + mh > window.innerHeight - 8) top = Math.max(8, caretTop - mh - 6)
        const left = Math.max(8, Math.min(caretX - 10, window.innerWidth - mw - 8))
        const key = `${Math.round(left)},${Math.round(top)}`
        if (key !== last) {
          last = key
          setPos({ left, top })
        }
      }
      raf = requestAnimationFrame(place)
    }
    place()
    return () => cancelAnimationFrame(raf)
  }, [anchor])

  return createPortal(
    <div
      ref={box}
      id={id}
      className="lp-mention-menu"
      role="listbox"
      aria-label="Mention someone"
      style={pos ? { left: pos.left, top: pos.top } : { left: -9999, top: -9999 }}
      onMouseDown={(e) => e.preventDefault()}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {items.map((c, i) => (
        <div
          key={`${c.kind}:${c.name}`}
          id={`${id}-${i}`}
          role="option"
          aria-selected={i === index}
          className={`lp-mention-item${i === index ? " is-on" : ""}`}
          onMouseEnter={() => onHover(i)}
          onClick={() => onPick(c)}
        >
          <MentionAvatar c={c} />
          <span className="lp-mention-name">{c.name}</span>
          <span className="lp-mention-hint">{c.kind === "agent" ? "Agent · picks it up" : c.kind === "online" ? "Online" : ""}</span>
        </div>
      ))}
    </div>,
    document.body,
  )
}

/** Text with @mentions of `names` highlighted (the agent's in its own colour). */
export function MentionText({ text, names, agent }: { text: string; names: readonly string[]; agent: string }) {
  const spans = useMemo(() => (text.includes("@") ? mentionSpans(text, names) : []), [text, names])
  if (!spans.length) return <>{text}</>
  const out: ReactNode[] = []
  let i = 0
  for (const s of spans) {
    if (s.start > i) out.push(text.slice(i, s.start))
    const isAgent = s.name.toLowerCase() === agent.toLowerCase()
    out.push(
      <span key={s.start} className={`lp-mention${isAgent ? " is-agent" : ""}`}>
        {text.slice(s.start, s.end)}
      </span>,
    )
    i = s.end
  }
  if (i < text.length) out.push(text.slice(i))
  return <>{out}</>
}
