/**
 * Three-way merge of board documents: `base` is the version both sides started from, `local` and
 * `remote` the two edited versions. Items are merged by id (notes, comment threads, token sets,
 * proposals) and positions by key: a side that did not touch an item takes the other side's version.
 * When both changed the same item, its fields are merged one by one (local wins a field both changed)
 * — so the agent's `agentAck` on a thread survives a person editing that thread, comment messages are
 * united by id, and token-set values merge per theme and token (two people tuning different tokens of
 * one set both keep theirs). An edit beats a deletion on the other side (nobody loses words they just
 * typed).
 *
 * Used for three things:
 *   - a 409 on save (another tab, a teammate or a server-side mutation wrote board.json): merge(base, mine, theirs)
 *   - polling / push events: pick up other people's changes while keeping my unsaved ones
 *   - undo/redo of one history entry on top of whatever happened since:
 *       undo = merge(after, before, current), redo = merge(before, after, current), with
 *       prefer: "remote" — a field (or position) someone changed since keeps their value
 */
import type { BoardDoc, CommentThread, LiveBoardState, PickGroup, TokenSet } from "../../shared/types"

function same(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (a === undefined || b === undefined || a === null || b === null) return false
  try {
    return JSON.stringify(a) === JSON.stringify(b)
  } catch {
    return false
  }
}

function byId<T extends { id: string }>(list: readonly T[]): Map<string, T> {
  const m = new Map<string, T>()
  for (const x of list) if (x && typeof x.id === "string") m.set(x.id, x)
  return m
}

/** Who wins a field both sides changed: "local" for saves (my words are never lost), "remote" for
 *  undo / redo (reverting my old change must never undo what a teammate did since). */
export type MergePrefer = "local" | "remote"
let prefer: MergePrefer = "local"

/** Field-by-field three-way merge of one object both sides changed: local wins a field both changed. */
function mergeFields<T extends object>(b: T | undefined, l: T, r: T): T {
  // no base: both sides have an item the base lacks — the same item (ids are random), e.g. a draft
  // replayed after its save had landed, or a server-stamped field (`via`) on one side: one item with
  // the preferred side's fields on top
  if (!b) return (prefer === "remote" ? { ...l, ...r } : { ...r, ...l }) as T
  const B = b as Record<string, unknown>
  const L = l as Record<string, unknown>
  const R = r as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const k of new Set([...Object.keys(R), ...Object.keys(L), ...Object.keys(B)])) {
    const v = same(B[k], L[k]) ? R[k] : prefer === "remote" && !same(B[k], R[k]) ? R[k] : L[k]
    if (v !== undefined) out[k] = v
  }
  return out as T
}

function mergeById<T extends { id: string }>(base: readonly T[], local: readonly T[], remote: readonly T[], both: (b: T | undefined, l: T, r: T) => T = mergeFields): T[] {
  const B = byId(base)
  const L = byId(local)
  const R = byId(remote)
  // remote order first, then items only local has (in local order)
  const ids = [...R.keys(), ...[...L.keys()].filter((id) => !R.has(id))]
  const out: T[] = []
  for (const id of ids) {
    const b = B.get(id)
    const l = L.get(id)
    const r = R.get(id)
    const lChanged = !same(b, l)
    const rChanged = !same(b, r)
    let v: T | undefined
    if (!lChanged) v = r
    else if (!rChanged) v = l
    else if (l && r) v = both(b, l, r)
    else v = l ?? r // deleted on one side, edited on the other: keep the edit
    if (v) out.push(v)
  }
  // items only base had: deleted on both sides (or deleted on one, untouched on the other) → gone
  return out
}

function mergeRecord<V>(base: Record<string, V>, local: Record<string, V>, remote: Record<string, V>): Record<string, V> {
  const out: Record<string, V> = {}
  const keys = new Set([...Object.keys(remote), ...Object.keys(local), ...Object.keys(base)])
  for (const k of keys) {
    const b = base[k]
    const l = local[k]
    const r = remote[k]
    let v = !same(b, l) ? (l ?? (same(b, r) ? undefined : r)) : r
    if (prefer === "remote" && !same(b, r)) v = r
    if (v !== undefined) out[k] = v
  }
  return out
}

/** theme → token → value, merged per token; themes left empty are dropped. */
function mergeThemeMap(
  base: Record<string, Record<string, string>> = {},
  local: Record<string, Record<string, string>> = {},
  remote: Record<string, Record<string, string>> = {},
): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {}
  for (const theme of new Set([...Object.keys(remote), ...Object.keys(local), ...Object.keys(base)])) {
    const m = mergeRecord(base[theme] ?? {}, local[theme] ?? {}, remote[theme] ?? {})
    if (Object.keys(m).length) out[theme] = m
  }
  return out
}

function mergeThread(b: CommentThread | undefined, l: CommentThread, r: CommentThread): CommentThread {
  const msgs = mergeById(b?.messages ?? [], l.messages, r.messages).sort((x, y) => (x.createdAt < y.createdAt ? -1 : x.createdAt > y.createdAt ? 1 : 0))
  const fields = mergeFields(b, l, r)
  return { ...fields, messages: msgs.length ? msgs : l.messages }
}

/** Options are merged one by one: words written on A survive a choice made on B in another window. */
function mergePick(b: PickGroup | undefined, l: PickGroup, r: PickGroup): PickGroup {
  return { ...mergeFields(b, l, r), options: mergeById(b?.options ?? [], l.options, r.options) }
}

function mergeTokenSet(b: TokenSet | undefined, l: TokenSet, r: TokenSet): TokenSet {
  const fields = mergeFields(b, l, r)
  if (!b) return fields
  const out: TokenSet = { ...fields, overrides: mergeThemeMap(b.overrides, l.overrides, r.overrides) }
  const added = mergeThemeMap(b.added, l.added, r.added)
  if (Object.keys(added).length) out.added = added
  else delete out.added
  return out
}

/** board.live: alternatives by component, frame choices by slot (a side that did not touch one takes the other's). */
function mergeLive(base: LiveBoardState | undefined, local: LiveBoardState | undefined, remote: LiveBoardState | undefined): LiveBoardState | undefined {
  if (!base && !local && !remote) return undefined
  const alts = mergeRecord(base?.alts ?? {}, local?.alts ?? {}, remote?.alts ?? {})
  const frames = mergeRecord(base?.frames ?? {}, local?.frames ?? {}, remote?.frames ?? {})
  return Object.keys(alts).length || Object.keys(frames).length ? { alts, frames } : undefined
}

export function mergeBoards(base: BoardDoc, local: BoardDoc, remote: BoardDoc, opts?: { prefer?: MergePrefer }): BoardDoc {
  const was = prefer
  prefer = opts?.prefer ?? "local"
  try {
    return mergeBoardsWith(base, local, remote)
  } finally {
    prefer = was
  }
}

function mergeBoardsWith(base: BoardDoc, local: BoardDoc, remote: BoardDoc): BoardDoc {
  const tokenSets = mergeById(base.tokenSets, local.tokenSets, remote.tokenSets, mergeTokenSet)
  // legacy shared field: clients no longer change it (the active set is per person), so it follows board.json
  let active = local.activeTokenSet !== base.activeTokenSet ? local.activeTokenSet : remote.activeTokenSet
  if (active && !tokenSets.some((t) => t.id === active)) active = null
  const work = mergeRecord(base.work ?? {}, local.work ?? {}, remote.work ?? {})
  const picks = mergeById(base.picks ?? [], local.picks ?? [], remote.picks ?? [], mergePick)
  return {
    version: 1,
    positions: mergeRecord(base.positions ?? {}, local.positions ?? {}, remote.positions ?? {}),
    notes: mergeById(base.notes, local.notes, remote.notes),
    comments: mergeById(base.comments, local.comments, remote.comments, mergeThread),
    tokenSets,
    activeTokenSet: active,
    proposals: mergeById(base.proposals, local.proposals, remote.proposals),
    cameras: mergeRecord(base.cameras ?? {}, local.cameras ?? {}, remote.cameras ?? {}),
    live: mergeLive(base.live, local.live, remote.live),
    ...(picks.length ? { picks } : {}),
    ...(Object.keys(work).length ? { work } : {}),
  }
}

/** Key order never matters: a doc from the server (canonical order), one from a merge and one from
 *  a local edit list their fields differently. */
function stable(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(stable)
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>
    const out: Record<string, unknown> = {}
    for (const k of Object.keys(o).sort()) if (o[k] !== undefined) out[k] = stable(o[k])
    return out
  }
  return v
}

export function sameBoard(a: BoardDoc, b: BoardDoc): boolean {
  if (a === b) return true
  try {
    return JSON.stringify(stable(a)) === JSON.stringify(stable(b))
  } catch {
    return false
  }
}
