/**
 * Figma-like sticky note: soft fill per NoteColor, author + relative date footer, double-click to
 * edit (autosizing textarea; Esc / blur / ⌘↵ commit), a hover toolbar (colors, delete) at constant
 * screen size, and corner/edge resizing that persists x/y/w/h. Plain DOM text, so it stays crisp at
 * any zoom.
 * Collab (docs/COLLAB.md §7): "@" autocompletes mentions while editing; "@Claude …" assigns the note
 * to the agent, which shows a chip ("Waiting for Claude" / "Claude is working on it…") and, once
 * done, its reply. Notes the agent wrote carry its name with a sparkle.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react"
import { NodeResizer, NodeToolbar, Position, useInternalNode, useNodeId } from "@xyflow/react"
import { Sparkles, Trash2 } from "lucide-react"
import type { NoteColor } from "../../shared/types"
import { noteAssigned } from "../../shared/inbox"
import { useStore } from "../store"
import type { NoteNodeData } from "../store/contract"
import { useAnnoUi } from "../panels/comments/ui-state"
import { relTime } from "../pages/native/format"
import { NoteAgentChip } from "../panels/comments/agent"
import { MentionText, useMentions } from "../panels/comments/mentions"
import { useAgent, useMentionNames } from "../panels/comments/people"
import "../panels/comments/annotate.css"

export const NOTE_COLORS: { id: NoteColor; fill: string; label: string }[] = [
  { id: "yellow", fill: "#fff0a6", label: "Yellow" },
  { id: "pink", fill: "#ffd2e1", label: "Pink" },
  { id: "green", fill: "#c8f0cf", label: "Green" },
  { id: "blue", fill: "#cfe4ff", label: "Blue" },
  { id: "purple", fill: "#e3d7ff", label: "Purple" },
  { id: "gray", fill: "#e7e7e7", label: "Gray" },
]
const fillOf = (c: NoteColor) => NOTE_COLORS.find((x) => x.id === c)?.fill ?? NOTE_COLORS[0].fill

const MIN_W = 140
const MIN_H = 96
const FOOTER_H = 30
const PAD_Y = 16

export function NoteNodeView({ node, selected }: { node: NoteNodeData; selected: boolean }) {
  const note = useStore((s) => s.board.notes.find((n) => n.id === node.note))
  const editingId = useAnnoUi((s) => s.editingNote)
  const rfId = useNodeId() ?? node.id
  const internal = useInternalNode(rfId)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState("")
  const [grownH, setGrownH] = useState<number | null>(null)
  const [live, setLive] = useState<{ x: number; y: number; w: number; h: number } | null>(null)
  const [hover, setHover] = useState(false)
  const hideTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const ta = useRef<HTMLTextAreaElement>(null)
  const committed = useRef(false)
  const mentions = useMentions(ta, setDraft)
  const agent = useAgent()
  const names = useMentionNames(true)

  const start = useCallback(() => {
    if (!note) return
    committed.current = false
    setDraft(note.text)
    setGrownH(null)
    setEditing(true)
  }, [note])

  // a note created a moment ago opens straight in edit mode
  useEffect(() => {
    if (note && editingId === note.id) {
      useAnnoUi.getState().setEditingNote(null)
      start()
    }
  }, [editingId, note, start])

  useLayoutEffect(() => {
    if (!editing || !ta.current) return
    const el = ta.current
    el.focus({ preventScroll: true })
    el.setSelectionRange(el.value.length, el.value.length)
  }, [editing])

  // autosize: the textarea grows with its content; the note grows with it (persisted on commit)
  useLayoutEffect(() => {
    if (!editing || !ta.current || !note) return
    const el = ta.current
    el.style.height = "0px"
    const need = el.scrollHeight
    el.style.height = `${need}px`
    const total = Math.ceil(need + PAD_Y * 2 + FOOTER_H)
    setGrownH(total > note.h ? total : null)
  }, [draft, editing, note])

  const closeMentions = mentions.close
  const commit = useCallback(() => {
    if (!note || committed.current) return
    committed.current = true
    closeMentions()
    setEditing(false)
    const patch: { text?: string; h?: number } = {}
    if (draft !== note.text) patch.text = draft
    if (grownH && grownH > note.h) patch.h = grownH
    setGrownH(null)
    if (Object.keys(patch).length) useStore.getState().updateNote(note.id, patch)
  }, [draft, grownH, note, closeMentions])

  useEffect(() => () => clearTimeout(hideTimer.current), [])

  if (!note) return null

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    e.stopPropagation()
    if (mentions.onKeyDown(e)) return
    if (e.key === "Escape" || (e.key === "Enter" && (e.metaKey || e.ctrlKey))) {
      e.preventDefault()
      commit()
    }
  }

  const showBar = (hover || selected) && !editing && !live
  const enter = () => {
    clearTimeout(hideTimer.current)
    setHover(true)
  }
  const leave = () => {
    clearTimeout(hideTimer.current)
    hideTimer.current = setTimeout(() => setHover(false), 220)
  }

  // body box: fills the node; while resizing it follows the resizer even if the canvas has not
  // applied the dimension change yet (offset from the node's current position)
  const pos = internal?.internals.positionAbsolute ?? { x: node.x, y: node.y }
  const box = live
    ? { left: live.x - pos.x, top: live.y - pos.y, width: live.w, height: live.h }
    : { left: 0, top: 0, width: "100%", height: grownH ? Math.max(grownH, node.h) : "100%" }
  const author = note.author?.trim() || (note.agent ? agent.name : "Anonymous")
  const assigned = noteAssigned(note, agent.name)
  const edited = !!note.updatedAt && new Date(note.updatedAt).getTime() - new Date(note.createdAt).getTime() > 90_000

  return (
    <>
      <NodeResizer
        isVisible={selected && !editing}
        minWidth={MIN_W}
        minHeight={MIN_H}
        color="var(--ui-accent, #0d99ff)"
        handleClassName="lp-note-handle"
        lineClassName="lp-note-line"
        // annotate.css already sizes the handles at a constant screen size (calc(8px / var(--z)));
        // React Flow's own autoScale would divide by the zoom a second time (70 px handles at 11 %)
        autoScale={false}
        onResize={(_, p) => setLive({ x: p.x, y: p.y, w: p.width, h: p.height })}
        onResizeEnd={(_, p) => {
          setLive(null)
          useStore.getState().updateNote(note.id, { x: p.x, y: p.y, w: p.width, h: p.height })
        }}
      />
      <NodeToolbar isVisible={showBar} position={Position.Top} offset={10}>
        <div className="lp-note-bar nodrag nopan" onMouseEnter={enter} onMouseLeave={leave} onPointerDown={(e) => e.stopPropagation()}>
          {NOTE_COLORS.map((c) => (
            <button
              key={c.id}
              type="button"
              className={`lp-note-dot${c.id === note.color ? " is-on" : ""}`}
              style={{ background: c.fill }}
              title={c.label}
              aria-label={`${c.label} note`}
              onClick={(e) => {
                e.stopPropagation()
                if (c.id !== note.color) useStore.getState().updateNote(note.id, { color: c.id })
              }}
            />
          ))}
          <span className="lp-note-sep" />
          {note.agent ? null : (
            <button
              type="button"
              className={`lp-note-del lp-note-assign${assigned ? " is-on" : ""}`}
              style={{ ["--agent" as string]: agent.color }}
              title={assigned ? `Unassign ${agent.name}` : `Assign to ${agent.name}`}
              aria-label={assigned ? `Unassign ${agent.name}` : `Assign to ${agent.name}`}
              aria-pressed={assigned}
              onClick={(e) => {
                e.stopPropagation()
                useStore.getState().assignNote(note.id, assigned ? null : agent.name)
              }}
            >
              <Sparkles size={14} strokeWidth={2} />
            </button>
          )}
          <button
            type="button"
            className="lp-note-del"
            title="Delete note"
            aria-label="Delete note"
            onClick={(e) => {
              e.stopPropagation()
              useStore.getState().deleteNote(note.id)
            }}
          >
            <Trash2 size={14} strokeWidth={2} />
          </button>
        </div>
      </NodeToolbar>
      <div
        className={`lp-note${selected ? " is-selected" : ""}${editing ? " is-editing" : ""}${live ? " is-resizing" : ""}`}
        style={{ ...box, background: fillOf(note.color) }}
        onMouseEnter={(e) => {
          if (!e.buttons) enter()
        }}
        onMouseLeave={leave}
        onDoubleClick={(e) => {
          e.stopPropagation()
          if (!editing) start()
        }}
      >
        {editing ? (
          <textarea
            ref={ta}
            className="lp-note-text lp-note-input nodrag nopan nowheel"
            value={draft}
            placeholder={`Write a note… (@${agent.name} asks the agent)`}
            spellCheck
            {...mentions.inputProps}
            onChange={(e) => {
              setDraft(e.target.value)
              mentions.sync()
            }}
            onSelect={mentions.sync}
            onKeyDown={onKey}
            onBlur={() => {
              mentions.sync()
              commit()
            }}
            onPointerDown={(e) => e.stopPropagation()}
          />
        ) : (
          <div className={`lp-note-text${note.text ? "" : " is-empty"}`}>{note.text ? <MentionText text={note.text} names={names} agent={agent.name} /> : "Double-click to write"}</div>
        )}
        {mentions.menu}
        <NoteAgentChip note={note} />
        <div className="lp-note-foot">
          <span className={`lp-note-author${note.agent ? " is-agent" : ""}`}>
            {note.agent ? <Sparkles size={11} strokeWidth={2.5} style={{ color: agent.color }} /> : null}
            {author}
          </span>
          <span title={new Date(edited ? note.updatedAt : note.createdAt).toLocaleString()}>
            {relTime(edited ? note.updatedAt : note.createdAt)}
            {edited ? " · edited" : ""}
          </span>
        </div>
      </div>
    </>
  )
}
