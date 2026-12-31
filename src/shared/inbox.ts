/**
 * The agent inbox — which comment threads and notes are open requests for the agent (docs/COLLAB.md §7).
 * Pure and isomorphic: the server (GET /api/inbox), the CLI and the board UI all use these rules, so
 * "Waiting for Claude" on the board and a line from `design-board inbox --watch` always agree.
 *
 * Threads (resolved threads never count):
 *   assigned ⇔ assignee === agent, or assignee is absent and a human message mentions @agent
 *   the request starts at the first human message that mentions the agent (0 without a mention)
 *   open ⇔ the last message is human; its text = every human message since the agent last spoke
 *   key = "thread:<id>@<last message id>", working ⇔ agentAck.message === that id
 * Notes: assigned the same way on the note text (never the agent's own note); version = updatedAt;
 *   open unless agentDone.version === version; key = "note:<id>@<version>"; working ⇔ agentAck.version === version.
 */
import { PICKS_PAGE } from "./board-pages"
import { nodeId } from "./ids"
import { chosenOf, notChosenOf, openOf, pickAgentStatus, pickText } from "./picks"
import type { AgentStatus, BoardDoc, CommentMessage, CommentThread, InboxRequest, NetworkVia, Note, PickGroup } from "./types"

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

const reCache = new Map<string, RegExp>()

/** `@name` not inside a word or an e-mail address (letters/digits of any script count as word chars). */
function mentionRe(name: string, flags = "iu"): RegExp {
  const key = `${flags}:${name.toLowerCase()}`
  let re = reCache.get(key)
  if (!re) {
    re = new RegExp(`(^|[^\\p{L}\\p{N}_@])@${escapeRe(name)}(?![\\p{L}\\p{N}_])`, flags)
    reCache.set(key, re)
  }
  re.lastIndex = 0
  return re
}

/** Does `text` mention `@name` (case-insensitive)? */
export function mentions(text: string | undefined, name: string): boolean {
  if (!text || !name.trim()) return false
  return mentionRe(name.trim()).test(text)
}

/** Character ranges of `@name` mentions of any of `names` (longest name wins on overlap), for highlighting. */
export function mentionSpans(text: string, names: readonly string[]): { start: number; end: number; name: string }[] {
  const found: { start: number; end: number; name: string }[] = []
  for (const raw of names) {
    const name = raw.trim()
    if (!name) continue
    const re = mentionRe(name, "giu")
    let m: RegExpExecArray | null
    while ((m = re.exec(text))) {
      const start = m.index + m[1].length
      found.push({ start, end: start + 1 + name.length, name })
      if (re.lastIndex === m.index) re.lastIndex++
    }
  }
  found.sort((a, b) => a.start - b.start || b.end - a.end)
  const out: typeof found = []
  for (const f of found) if (!out.length || f.start >= out[out.length - 1].end) out.push(f)
  return out
}

/** A message written by the agent (flagged, or — for messages from before the flag — authored under its name). */
export function isAgentMessage(m: Pick<CommentMessage, "author" | "agent">, agent: string): boolean {
  return m.agent === true || (m.agent === undefined && m.author === agent)
}

function isAgentNote(n: Pick<Note, "author" | "agent">, agent: string): boolean {
  return n.agent === true || (n.agent === undefined && n.author === agent)
}

export function threadAssigned(t: CommentThread, agent: string): boolean {
  if (t.assignee !== undefined) return t.assignee === agent
  return t.messages.some((m) => !isAgentMessage(m, agent) && mentions(m.text, agent))
}

export function noteAssigned(n: Note, agent: string): boolean {
  if (isAgentNote(n, agent)) return false
  if (n.assignee !== undefined) return n.assignee === agent
  return mentions(n.text, agent)
}

function requestStart(t: CommentThread, agent: string): number {
  const i = t.messages.findIndex((m) => !isAgentMessage(m, agent) && mentions(m.text, agent))
  return i >= 0 ? i : 0
}

/** The human messages the agent has not answered yet (empty when the request is not open). */
export function pendingMessages(t: CommentThread, agent: string): CommentMessage[] {
  const start = requestStart(t, agent)
  let from = start
  for (let i = t.messages.length - 1; i >= start; i--) {
    if (isAgentMessage(t.messages[i], agent)) {
      from = i + 1
      break
    }
  }
  return t.messages.slice(from).filter((m) => !isAgentMessage(m, agent))
}

/** none: not the agent's · open: waiting · working: acknowledged · answered: the agent spoke last. */
export function threadAgentStatus(t: CommentThread, agent: string): AgentStatus {
  if (t.resolved || !t.messages.length || !threadAssigned(t, agent)) return "none"
  const last = t.messages[t.messages.length - 1]
  if (isAgentMessage(last, agent)) return "answered"
  return t.agentAck?.message === last.id ? "working" : "open"
}

export function noteAgentStatus(n: Note, agent: string): AgentStatus {
  if (!noteAssigned(n, agent)) return "none"
  if (n.agentDone?.version === n.updatedAt) return "answered"
  return n.agentAck?.version === n.updatedAt ? "working" : "open"
}

const hashOf = (q: URLSearchParams) => "/#" + q.toString().replace(/%3A/gi, ":")

/** "/#page=app&node=frame:…&thread=c-…" — opens the thread on the board. */
export function threadLink(t: Pick<CommentThread, "id" | "page" | "anchor">): string {
  const q = new URLSearchParams({ page: t.page })
  if (t.anchor.kind === "frame") q.set("node", t.anchor.node)
  q.set("thread", t.id)
  return hashOf(q)
}

export function noteLink(n: Pick<Note, "id" | "page">): string {
  return hashOf(new URLSearchParams({ page: n.page, node: nodeId.note(n.id) }))
}

export function pickLink(p: Pick<PickGroup, "id">): string {
  return hashOf(new URLSearchParams({ page: PICKS_PAGE, node: nodeId.section(PICKS_PAGE, p.id) }))
}

const byTime = (a: InboxRequest, b: InboxRequest) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.key < b.key ? -1 : 1)

/** Open requests for `agent`, oldest first. Frame context (InboxRequest.frame) is added by the server. */
/** The least trusted source of a request's texts: any non-local text makes it non-local; unknown
 *  (unstamped, older data) only when nothing says otherwise. */
function viaOf(list: (NetworkVia | undefined)[]): { via?: NetworkVia } {
  const remote = list.find((v) => v && v !== "local")
  if (remote) return { via: remote }
  if (list.length && list.every((v) => v === "local")) return { via: "local" }
  return {}
}

export function inboxOf(board: BoardDoc, agent: string): InboxRequest[] {
  const out: InboxRequest[] = []
  for (const t of board.comments ?? []) {
    const status = threadAgentStatus(t, agent)
    if (status !== "open" && status !== "working") continue
    const last = t.messages[t.messages.length - 1]
    out.push({
      key: `thread:${t.id}@${last.id}`,
      kind: "thread",
      id: t.id,
      page: t.page,
      status,
      text: pendingMessages(t, agent)
        .map((m) => m.text)
        .join("\n\n"),
      author: last.author,
      at: last.createdAt,
      thread: { anchor: t.anchor, messages: t.messages, resolved: t.resolved },
      link: threadLink(t),
      ...viaOf(pendingMessages(t, agent).map((m) => m.via)),
    })
  }
  for (const n of board.notes ?? []) {
    const status = noteAgentStatus(n, agent)
    if (status !== "open" && status !== "working") continue
    out.push({
      key: `note:${n.id}@${n.updatedAt}`,
      kind: "note",
      id: n.id,
      page: n.page,
      status,
      text: n.text,
      author: n.author ?? "Unknown",
      at: n.updatedAt,
      note: { x: n.x, y: n.y, w: n.w, h: n.h, color: n.color },
      link: noteLink(n),
      ...viaOf([n.via]),
    })
  }
  for (const p of board.picks ?? []) {
    const status = pickAgentStatus(p)
    if (status !== "open" && status !== "working") continue
    out.push({
      key: `pick:${p.id}@${p.choice!.at}`,
      kind: "pick",
      id: p.id,
      page: PICKS_PAGE,
      status,
      text: pickText(p),
      author: p.choice!.by,
      at: p.choice!.at,
      pick: { title: p.title, ...(p.screen ? { screen: p.screen } : {}), chosen: chosenOf(p), notChosen: notChosenOf(p), open: openOf(p) },
      link: pickLink(p),
      ...viaOf([p.via]),
    })
  }
  return out.sort(byTime)
}
