/**
 * Assertions for the agent inbox rules (src/shared/inbox.ts, docs/COLLAB.md §7).
 *   pnpm exec tsx scripts/check-inbox.ts
 */
import assert from "node:assert/strict"
import { inboxOf, mentions, mentionSpans, noteAgentStatus, pendingMessages, threadAgentStatus, threadLink } from "../src/shared/inbox"
import { EMPTY_BOARD, type BoardDoc, type CommentMessage, type CommentThread, type Note } from "../src/shared/types"

const A = "Claude"
let n = 0
const t0 = Date.parse("2026-10-29T10:00:00.000Z")
const at = () => new Date(t0 + ++n * 1000).toISOString()

const msg = (author: string, text: string, extra: Partial<CommentMessage> = {}): CommentMessage => ({ id: `m${++n}`, author, text, createdAt: at(), ...extra })
const thread = (messages: CommentMessage[], extra: Partial<CommentThread> = {}): CommentThread => ({
  id: `c-${++n}`,
  page: "app",
  anchor: { kind: "frame", node: "frame:planner--default--desktop--light--en", frame: "planner--default--desktop--light--en", x: 10, y: 20 },
  resolved: false,
  messages,
  createdAt: messages[0]?.createdAt ?? at(),
  ...extra,
})
const note = (text: string, extra: Partial<Note> = {}): Note => {
  const ts = at()
  return { id: `n-${++n}`, page: "foundations", x: 0, y: 0, w: 280, h: 180, text, color: "yellow", author: "Mira", createdAt: ts, updatedAt: ts, ...extra }
}
const board = (comments: CommentThread[], notes: Note[] = []): BoardDoc => ({ ...structuredClone(EMPTY_BOARD), comments, notes })

// ── mentions ──
assert.equal(mentions("@Claude make it green", A), true)
assert.equal(mentions("hey @claude, please", A), true)
assert.equal(mentions("(@Claude)", A), true)
assert.equal(mentions("Здрасти @Claude, виж това", A), true)
assert.equal(mentions("mail alex@claude.ai", A), false)
assert.equal(mentions("@Claudette is someone else", A), false)
assert.equal(mentions("@@Claude", A), false)
assert.equal(mentions("Claude without at", A), false)
assert.deepEqual(
  mentionSpans("@Mira and @Claude and @Mira P", ["Mira", "Claude", "Mira P"]).map((s) => s.name),
  ["Mira", "Claude", "Mira P"],
)

// ── thread lifecycle ──
const m1 = msg("Alex", "@Claude make this button use the primary token")
let t = thread([m1])
assert.equal(threadAgentStatus(t, A), "open")
let inbox = inboxOf(board([t]), A)
assert.equal(inbox.length, 1)
assert.equal(inbox[0].key, `thread:${t.id}@${m1.id}`)
assert.equal(inbox[0].status, "open")
assert.equal(inbox[0].text, m1.text)
assert.equal(inbox[0].link, `/#page=app&node=frame:planner--default--desktop--light--en&thread=${t.id}`)
assert.equal(threadLink(t), inbox[0].link)

t = { ...t, agentAck: { message: m1.id, at: at(), by: A } }
assert.equal(threadAgentStatus(t, A), "working")
assert.equal(inboxOf(board([t]), A)[0].status, "working")

const r1 = msg(A, "Done — see the proposal", { agent: true })
t = { ...t, messages: [...t.messages, r1] }
assert.equal(threadAgentStatus(t, A), "answered")
assert.equal(inboxOf(board([t]), A).length, 0)

const m2 = msg("Alex", "Can you make it a bit darker?")
t = { ...t, messages: [...t.messages, m2] }
assert.equal(threadAgentStatus(t, A), "open", "a follow-up in an assigned thread re-opens it (stale ack ignored)")
inbox = inboxOf(board([t]), A)
assert.equal(inbox[0].key, `thread:${t.id}@${m2.id}`)
assert.equal(inbox[0].text, m2.text)
assert.deepEqual(pendingMessages(t, A).map((m) => m.id), [m2.id])

assert.equal(threadAgentStatus({ ...t, resolved: true }, A), "none")
assert.equal(threadAgentStatus({ ...t, assignee: null }, A), "none", "explicit unassign wins over old mentions")
assert.equal(threadAgentStatus({ ...t, assignee: "Mira" }, A), "none")

// chat before the mention: the request starts at the mention
const c1 = msg("Mira", "I think the card is too busy")
const c2 = msg("Alex", "agree")
const c3 = msg("Alex", "@Claude can you propose a calmer card?")
const chat = thread([c1, c2, c3])
assert.equal(inboxOf(board([chat]), A)[0].text, c3.text)

// assigned without a mention (from the UI): every human message counts
const plain = thread([msg("Mira", "tighten the spacing here")], { assignee: A })
assert.equal(threadAgentStatus(plain, A), "open")
assert.equal(threadAgentStatus(thread([msg("Mira", "no agent here")]), A), "none")

// an agent message written before the `agent` flag existed (author name only)
const legacy = thread([msg("Alex", "@Claude hi"), msg(A, "hello")])
assert.equal(threadAgentStatus(legacy, A), "answered")

// ── notes ──
let nt = note("@Claude propose a calmer green scale")
assert.equal(noteAgentStatus(nt, A), "open")
assert.equal(inboxOf(board([], [nt]), A)[0].key, `note:${nt.id}@${nt.updatedAt}`)
nt = { ...nt, agentAck: { version: nt.updatedAt, at: at(), by: A } }
assert.equal(noteAgentStatus(nt, A), "working")
nt = { ...nt, agentDone: { version: nt.updatedAt, at: at(), by: A, text: "Made set “Calm greens”" } }
assert.equal(noteAgentStatus(nt, A), "answered")
assert.equal(inboxOf(board([], [nt]), A).length, 0)
nt = { ...nt, text: nt.text + " — and a dark variant", updatedAt: at() }
assert.equal(noteAgentStatus(nt, A), "open", "editing the note re-opens the request")
assert.equal(noteAgentStatus(note("@Claude I did this", { author: A, agent: true }), A), "none", "the agent's own note")
assert.equal(noteAgentStatus(note("@Claude please", { assignee: null }), A), "none")

// ── ordering: oldest first across threads and notes ──
const early = thread([msg("Alex", "@Claude first")])
const mid = note("@Claude second")
const late = thread([msg("Mira", "@Claude third")])
assert.deepEqual(
  inboxOf(board([late, early], [mid]), A).map((r) => r.id),
  [early.id, mid.id, late.id],
)

console.log("check-inbox: all assertions passed")
