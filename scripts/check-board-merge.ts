/**
 * Assertions for the three-way board merge (src/app/store/board-merge.ts): concurrent edits by two
 * people, or a person and the agent's server-side mutations, never lose data.
 *   pnpm exec tsx scripts/check-board-merge.ts
 */
import assert from "node:assert/strict"
import { mergeBoards } from "../src/app/store/board-merge"
import { EMPTY_BOARD, type BoardDoc, type CommentThread, type Note, type TokenSet } from "../src/shared/types"

const T = "2026-10-29T10:00:00.000Z"
const doc = (patch: Partial<BoardDoc>): BoardDoc => ({ ...structuredClone(EMPTY_BOARD), ...structuredClone(patch) })
const clone = <V>(v: V): V => structuredClone(v)

const thread: CommentThread = {
  id: "c-1",
  page: "app",
  anchor: { kind: "canvas", x: 0, y: 0 },
  resolved: false,
  messages: [{ id: "m-1", author: "Alex", text: "@Claude make it green", createdAt: T }],
  createdAt: T,
}
const note: Note = { id: "n-1", page: "app", x: 0, y: 0, w: 280, h: 180, text: "@Claude calmer greens", color: "yellow", author: "Mira", createdAt: T, updatedAt: T }
const set: TokenSet = { id: "ts-1", name: "Calm", overrides: { light: { "--a": "#111" } }, createdAt: T, updatedAt: T }

const base = doc({ comments: [thread], notes: [note], tokenSets: [set], activeTokenSet: "ts-1" })

// 1. thread: I reply while the agent acknowledges (server-side) → both survive
{
  const mine = clone(base)
  mine.comments[0].messages.push({ id: "m-2", author: "Alex", text: "and darker", createdAt: "2026-10-29T10:01:00.000Z" })
  const theirs = clone(base)
  theirs.comments[0].agentAck = { message: "m-1", at: T, by: "Claude" }
  theirs.comments[0].assignee = "Claude"
  const out = mergeBoards(base, mine, theirs).comments[0]
  assert.deepEqual(out.messages.map((m) => m.id), ["m-1", "m-2"])
  assert.equal(out.agentAck?.message, "m-1")
  assert.equal(out.assignee, "Claude")
}

// 2. thread: I resolve while someone replies → resolved and the reply kept
{
  const mine = clone(base)
  mine.comments[0].resolved = true
  const theirs = clone(base)
  theirs.comments[0].messages.push({ id: "m-3", author: "Mira", text: "agree", createdAt: "2026-10-29T10:02:00.000Z" })
  const out = mergeBoards(base, mine, theirs).comments[0]
  assert.equal(out.resolved, true)
  assert.equal(out.messages.length, 2)
}

// 3. note: I edit the text while the agent acknowledges → both
{
  const mine = clone(base)
  mine.notes[0].text = "@Claude calmer greens, and a dark variant"
  mine.notes[0].updatedAt = "2026-10-29T10:03:00.000Z"
  const theirs = clone(base)
  theirs.notes[0].agentAck = { version: T, at: T, by: "Claude" }
  const out = mergeBoards(base, mine, theirs).notes[0]
  assert.equal(out.text, mine.notes[0].text)
  assert.equal(out.agentAck?.version, T)
}

// 4. token set: two people tune different tokens of one set → both values kept
{
  const mine = clone(base)
  mine.tokenSets[0].overrides.light["--b"] = "#222"
  mine.tokenSets[0].updatedAt = "2026-10-29T10:04:00.000Z"
  const theirs = clone(base)
  theirs.tokenSets[0].overrides.dark = { "--c": "#333" }
  theirs.tokenSets[0].overrides.light["--a"] = "#999"
  theirs.tokenSets[0].updatedAt = "2026-10-29T10:05:00.000Z"
  const out = mergeBoards(base, mine, theirs).tokenSets[0]
  assert.deepEqual(out.overrides, { light: { "--a": "#999", "--b": "#222" }, dark: { "--c": "#333" } })
}

// 5. token set: the same token changed on both sides → mine wins
{
  const mine = clone(base)
  mine.tokenSets[0].overrides.light["--a"] = "#mine"
  const theirs = clone(base)
  theirs.tokenSets[0].overrides.light["--a"] = "#theirs"
  assert.equal(mergeBoards(base, mine, theirs).tokenSets[0].overrides.light["--a"], "#mine")
}

// 6. token set: I remove an override while someone else edits another → removal and edit kept
{
  const mine = clone(base)
  delete mine.tokenSets[0].overrides.light["--a"]
  const theirs = clone(base)
  theirs.tokenSets[0].overrides.light["--z"] = "#zzz"
  assert.deepEqual(mergeBoards(base, mine, theirs).tokenSets[0].overrides, { light: { "--z": "#zzz" } })
}

// 7. deleted on one side, edited on the other → the edit wins (nobody loses words they just typed)
{
  const mine = clone(base)
  mine.notes[0].text = "edited"
  const theirs = clone(base)
  theirs.notes = []
  assert.equal(mergeBoards(base, mine, theirs).notes[0]?.text, "edited")
}

// 8. per-person fields: the legacy activeTokenSet follows board.json unless I changed it
{
  const mine = clone(base)
  const theirs = clone(base)
  theirs.activeTokenSet = null
  assert.equal(mergeBoards(base, mine, theirs).activeTokenSet, null)
}

// 9. new items on both sides are united; positions merge by key
{
  const mine = clone(base)
  mine.notes.push({ ...note, id: "n-2" })
  mine.positions["frame:a"] = { x: 1, y: 2 }
  const theirs = clone(base)
  theirs.notes.push({ ...note, id: "n-3" })
  theirs.positions["frame:b"] = { x: 3, y: 4 }
  const out = mergeBoards(base, mine, theirs)
  assert.deepEqual(out.notes.map((x) => x.id).sort(), ["n-1", "n-2", "n-3"])
  assert.deepEqual(out.positions, { "frame:a": { x: 1, y: 2 }, "frame:b": { x: 3, y: 4 } })
}

console.log("check-board-merge: all assertions passed")
