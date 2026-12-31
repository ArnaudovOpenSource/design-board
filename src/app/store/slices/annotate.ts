/**
 * Notes and comment threads. Every write goes through updateBoard (the data slice persists the
 * board doc and records an undo entry); recipes replace the touched objects instead of mutating them
 * in place, so they are correct whether the draft is a deep or a shallow copy. Deleting a note or a
 * thread shows an "Undo" toast that reverts exactly that deletion.
 *
 * Collab (docs/COLLAB.md §2, §7): `author` is the person's identity name (CollabSlice.me); notes and
 * messages also get the identity colour (`authorColor`). An @mention of the agent assigns the thread
 * (a new thread or a reply that mentions it — again after an unassign) or the note (an edit that adds
 * the mention; removing the last mention from a note unassigns it) via `assignee`.
 */
import { newId, nodeId } from "../../../shared/ids"
import { mentions } from "../../../shared/inbox"
import { DEFAULT_AGENT, type CommentThread, type Note } from "../../../shared/types"
import type { AnnotateSlice, Store } from "../contract"
import type { SliceCreator } from "./_types"
import { useAnnoUi } from "../../panels/comments/ui-state"
import { undoToast } from "../../shell/state"
import { readIdentity } from "../../collab/identity"

const AUTHOR_KEY = "loupe:author"
const DEFAULT_AUTHOR = "You"
export const NOTE_W = 280
export const NOTE_H = 180

function readAuthor(): string {
  try {
    const v = globalThis.localStorage?.getItem(AUTHOR_KEY)
    if (v && v.trim()) return v.trim()
  } catch {
    /* storage blocked */
  }
  return DEFAULT_AUTHOR
}

const now = () => new Date().toISOString()
const round = (v: number) => Math.round(v * 10) / 10

/** `{ authorColor }` of the person's identity, or nothing before they picked one. */
const stamp = (s: Store): { authorColor?: string } => (s.me ? { authorColor: s.me.color } : {})

/** The agent's name (`@Claude`) as the server announces it. */
const agentName = (s: Store): string => s.collabServer?.agent.name ?? DEFAULT_AGENT.name

/** A note after a text edit: adding an @agent mention assigns it; removing the last one unassigns it.
 *  An explicit unassign (null) stays while the mention is unchanged. */
function reassignNote(n: Note, nextText: string, agent: string): Note {
  const before = mentions(n.text, agent)
  const after = mentions(nextText, agent)
  if (after && (!before || n.assignee === undefined)) return { ...n, assignee: agent }
  if (!after && before && n.assignee === agent) {
    const { assignee: _drop, ...rest } = n
    void _drop
    return rest
  }
  return n
}

export const createAnnotateSlice: SliceCreator<AnnotateSlice> = (set, get) => ({
  author: readIdentity()?.name ?? readAuthor(),

  setAuthor: (name) => {
    // the agent's name is reserved: its messages are recognised by it (src/shared/inbox.ts)
    if (name.trim().toLowerCase() === agentName(get()).toLowerCase()) return
    const author = name.trim() || get().author || DEFAULT_AUTHOR
    try {
      globalThis.localStorage?.setItem(AUTHOR_KEY, author)
    } catch {
      /* storage blocked — keep it for this session */
    }
    // the identity is the source of truth: setIdentity updates `me` and `author` together
    get().setIdentity({ name: author })
  },

  addNote: (page, x, y, color = "yellow") => {
    const id = newId("n-")
    const t = now()
    const note: Note = { id, page, x: round(x), y: round(y), w: NOTE_W, h: NOTE_H, text: "", color, author: get().author, ...stamp(get()), createdAt: t, updatedAt: t }
    get().updateBoard(
      (d) => {
        d.notes = [...d.notes, note]
      },
      { label: "Add note" },
    )
    useAnnoUi.getState().setEditingNote(id)
    return id
  },

  updateNote: (id, patch) => {
    const clean: Partial<Note> = {}
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined) continue
      ;(clean as Record<string, unknown>)[k] = typeof v === "number" ? round(v) : v
    }
    const content = "text" in clean || "color" in clean
    const moved = "x" in clean || "y" in clean
    const agent = agentName(get())
    get().updateBoard(
      (d) => {
        d.notes = d.notes.map((n) => (n.id === id ? { ...(typeof clean.text === "string" ? reassignNote(n, clean.text, agent) : n), ...clean, ...(content ? { updatedAt: now() } : {}) } : n))
        // once x/y is set explicitly (e.g. resized from a corner) the note's own position wins
        if (moved && d.positions[nodeId.note(id)]) {
          const positions = { ...d.positions }
          delete positions[nodeId.note(id)]
          d.positions = positions
        }
      },
      { label: "text" in clean ? "Edit note" : "color" in clean ? "Recolor note" : "w" in clean ? "Resize note" : "Move note", coalesce: `note:${id}:${Object.keys(clean).sort().join(",")}` },
    )
  },

  deleteNote: (id) => {
    const entry = get().updateBoard(
      (d) => {
        d.notes = d.notes.filter((n) => n.id !== id)
        if (d.positions[nodeId.note(id)]) {
          const positions = { ...d.positions }
          delete positions[nodeId.note(id)]
          d.positions = positions
        }
      },
      { label: "Delete note" },
    )
    if (useAnnoUi.getState().editingNote === id) useAnnoUi.getState().setEditingNote(null)
    undoToast("Note deleted", entry, (e) => get().undoBoard(e))
  },

  addComment: (page, anchor, text) => {
    const id = newId("c-")
    const t = now()
    const body = text.trim()
    const agent = agentName(get())
    const thread: CommentThread = {
      id,
      page,
      anchor: { ...anchor, x: round(anchor.x), y: round(anchor.y) },
      resolved: false,
      messages: [{ id: newId("m-"), author: get().author, ...stamp(get()), text: body, createdAt: t }],
      createdAt: t,
      // "@Claude …" asks the agent: the thread shows up in `design-board inbox`
      ...(mentions(body, agent) ? { assignee: agent } : {}),
    }
    get().updateBoard(
      (d) => {
        d.comments = [...d.comments, thread]
      },
      { label: "Add comment" },
    )
    return id
  },

  replyComment: (thread, text) => {
    const body = text.trim()
    if (!body) return
    const msg = { id: newId("m-"), author: get().author, ...stamp(get()), text: body, createdAt: now() }
    const agent = agentName(get())
    // a reply that mentions the agent (re)assigns the thread to it, even after an explicit unassign
    const assign = mentions(body, agent) ? { assignee: agent } : {}
    get().updateBoard(
      (d) => {
        d.comments = d.comments.map((c) => (c.id === thread ? { ...c, messages: [...c.messages, msg], ...assign } : c))
      },
      { label: "Reply" },
    )
  },

  resolveComment: (thread, resolved) => {
    get().updateBoard(
      (d) => {
        d.comments = d.comments.map((c) => (c.id === thread ? { ...c, resolved } : c))
      },
      { label: resolved ? "Resolve thread" : "Reopen thread" },
    )
  },

  deleteComment: (thread) => {
    const t = get().board.comments.find((c) => c.id === thread)
    const entry = get().updateBoard(
      (d) => {
        d.comments = d.comments.filter((c) => c.id !== thread)
      },
      { label: "Delete thread" },
    )
    if (get().openThread === thread) set({ openThread: null })
    const n = t?.messages.length ?? 0
    undoToast(n > 1 ? `Thread deleted (${n} messages)` : "Thread deleted", entry, (e) => get().undoBoard(e))
  },

  openThread: null,
  setOpenThread: (openThread) => set({ openThread }),

  assignThread: (thread, assignee) =>
    void get().updateBoard(
      (d) => {
        d.comments = d.comments.map((c) => (c.id === thread ? { ...c, assignee } : c))
      },
      { label: assignee ? `Assign to ${assignee}` : "Unassign thread" },
    ),

  // assignment is not a content change: updatedAt (the note's text version) stays
  assignNote: (note, assignee) =>
    void get().updateBoard(
      (d) => {
        d.notes = d.notes.map((n) => (n.id === note ? { ...n, assignee } : n))
      },
      { label: assignee ? `Assign to ${assignee}` : "Unassign note" },
    ),
})
