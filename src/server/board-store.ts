/**
 * board.json on the server (docs/COLLAB.md §3, §7): read (cached by stat), repair, stable stringify,
 * revision, the write lock, and server-side mutations.
 *
 * Every agent write and every mutation endpoint goes through mutateBoard: under the board lock read
 * board.json → apply the recipe → repairBoard → atomic write → new rev → broadcast
 * { t: "board", rev, by } — never a blind whole-doc PUT. PUT /api/board (api.ts) shares the same lock,
 * cache and announcement bookkeeping, so the file watcher never announces the server's own writes.
 */
import { createHash } from "node:crypto"
import { promises as fs } from "node:fs"
import { join } from "node:path"
import type { BoardDoc, CommentAnchor, CommentThread, LiveArgValue, LiveBoardState, LiveFrameChoice, NetworkVia, Note, PickGroup, PickOption, Proposal, ResolvedConfig, TokenSet } from "../shared/types"
import { EMPTY_BOARD } from "../shared/types"
import { cleanLine, cleanText } from "../shared/text"
import { HttpError, errorText, writeFileAtomic } from "./http"
import type { CollabHub } from "./hub"

export const PROPOSAL_ID = /^[A-Za-z0-9_-]{1,80}$/
export const FRAME_ID = /^[a-z0-9]+(?:-{1,2}[a-z0-9]+)*$/

// ── stable stringify ─────────────────────────────────────────────────────────

const BOARD_KEY_ORDER = ["version", "activeTokenSet", "tokenSets", "notes", "comments", "proposals", "picks", "work", "live", "positions", "cameras"]
const PRIORITY_KEYS = ["version", "id", "kind", "page", "title", "name", "source", "file", "anchor"]

function keyRank(k: string, order: string[]): number {
  const i = order.indexOf(k)
  return i === -1 ? order.length : i
}

function canonical(value: unknown, order: string[] = PRIORITY_KEYS): unknown {
  if (Array.isArray(value)) return value.map((v) => canonical(v))
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>
    const keys = Object.keys(obj)
      .filter((k) => obj[k] !== undefined)
      .sort((a, b) => keyRank(a, order) - keyRank(b, order) || (a < b ? -1 : a > b ? 1 : 0))
    const out: Record<string, unknown> = {}
    for (const k of keys) out[k] = canonical(obj[k])
    return out
  }
  return value
}

/** Pretty JSON with a stable key order, so board.json diffs stay reviewable. */
export function stringifyBoard(board: BoardDoc): string {
  return JSON.stringify(canonical(board, BOARD_KEY_ORDER), null, 2) + "\n"
}

// ── repair ───────────────────────────────────────────────────────────────────
// board.json is committed and merged by hand: every item is checked, and one that the board app could
// not render (a thread without messages, a note without a position…) is dropped with a log line instead
// of reaching the client, where a single bad item would blank the whole board.

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v)
const isStr = (v: unknown): v is string => typeof v === "string"
const isFin = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v)
export const NOTE_COLORS = new Set(["yellow", "pink", "green", "blue", "purple", "gray"])
const FILE_NAME = /^[A-Za-z0-9_.-]{1,120}$/
/** where a comment message or note text came from (stamped by the server, never trusted from a client) */
const VIAS = new Set(["local", "wifi", "tailscale", "other"])

function repairNote(n: unknown, now: string): Note | null {
  if (!isObj(n) || !isStr(n.id) || !n.id || !isStr(n.page) || !isFin(n.x) || !isFin(n.y)) return null
  const created = isStr(n.createdAt) ? n.createdAt : now
  const note = {
    ...n,
    id: n.id,
    page: n.page,
    x: n.x,
    y: n.y,
    w: isFin(n.w) && n.w > 0 ? n.w : 280,
    h: isFin(n.h) && n.h > 0 ? n.h : 180,
    text: isStr(n.text) ? cleanText(n.text) : "",
    color: isStr(n.color) && NOTE_COLORS.has(n.color) ? n.color : "yellow",
    createdAt: created,
    updatedAt: isStr(n.updatedAt) ? n.updatedAt : created,
  } as Note
  if (n.author !== undefined && !isStr(n.author)) delete (note as Partial<Note>).author
  else if (isStr(n.author)) note.author = cleanLine(n.author)
  if (n.via !== undefined && !VIAS.has(n.via as string)) delete (note as Partial<Note>).via
  if (isObj(n.agentDone) && isStr(n.agentDone.text)) note.agentDone = { ...(n.agentDone as unknown as NonNullable<Note["agentDone"]>), text: cleanText(n.agentDone.text) }
  return note
}

export function repairAnchor(a: unknown): CommentAnchor | null {
  if (!isObj(a) || !isFin(a.x) || !isFin(a.y)) return null
  if (a.kind === "canvas") return { kind: "canvas", x: a.x, y: a.y }
  if (a.kind === "frame" && isStr(a.node) && isStr(a.frame)) return isStr(a.el) ? { kind: "frame", node: a.node, frame: a.frame, x: a.x, y: a.y, el: a.el } : { kind: "frame", node: a.node, frame: a.frame, x: a.x, y: a.y }
  return null
}

function repairThread(t: unknown, now: string): CommentThread | null {
  if (!isObj(t) || !isStr(t.id) || !t.id || !isStr(t.page)) return null
  const anchor = repairAnchor(t.anchor)
  if (!anchor) return null
  const messages = (Array.isArray(t.messages) ? t.messages : [])
    .filter((m): m is Obj => isObj(m) && isStr(m.id) && isStr(m.text))
    .map((m) => {
      const msg: Obj & { id: string; text: string; author: string; createdAt: string } = { ...m, id: m.id as string, text: cleanText(m.text as string), author: isStr(m.author) && cleanLine(m.author).trim() ? cleanLine(m.author) : "Unknown", createdAt: isStr(m.createdAt) ? m.createdAt : now }
      if (msg.via !== undefined && !VIAS.has(msg.via as string)) delete msg.via
      return msg
    })
  if (!messages.length) return null
  return { ...t, id: t.id, page: t.page, anchor, resolved: t.resolved === true, messages, createdAt: isStr(t.createdAt) ? t.createdAt : messages[0].createdAt } as CommentThread
}

/** theme → token → value, string values only. */
function strMapMap(v: unknown): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {}
  if (!isObj(v)) return out
  for (const [theme, m] of Object.entries(v)) {
    if (!isObj(m)) continue
    const inner: Record<string, string> = {}
    for (const [k, val] of Object.entries(m)) if (isStr(val)) inner[k] = val
    out[theme] = inner
  }
  return out
}

function repairTokenSet(s: unknown, now: string): TokenSet | null {
  if (!isObj(s) || !isStr(s.id) || !s.id) return null
  const set = {
    ...s,
    id: s.id,
    name: isStr(s.name) && cleanLine(s.name).trim() ? cleanLine(s.name) : "Untitled set",
    overrides: strMapMap(s.overrides),
    createdAt: isStr(s.createdAt) ? s.createdAt : now,
    updatedAt: isStr(s.updatedAt) ? s.updatedAt : now,
  } as TokenSet
  if (s.added !== undefined) set.added = strMapMap(s.added)
  // tweak (additive): a mirror section and the Tweak panel's pins / parked values
  if (s.mirror !== undefined) {
    if (isObj(s.mirror) && isStr(s.mirror.page) && isStr(s.mirror.section)) set.mirror = { page: s.mirror.page, section: cleanLine(s.mirror.section) }
    else delete set.mirror
  }
  if (s.tweak !== undefined) {
    const tw: NonNullable<TokenSet["tweak"]> = {}
    if (isObj(s.tweak) && isObj(s.tweak.pinned)) {
      const pinned: Record<string, string[]> = {}
      for (const [th, list] of Object.entries(s.tweak.pinned)) if (Array.isArray(list)) pinned[th] = list.filter(isStr)
      tw.pinned = pinned
    }
    if (isObj(s.tweak) && s.tweak.parked !== undefined) tw.parked = strMapMap(s.tweak.parked)
    if (Object.keys(tw).length) set.tweak = tw
    else delete set.tweak
  }
  if (s.description !== undefined && !isStr(s.description)) delete set.description
  else if (isStr(s.description)) set.description = cleanText(s.description)
  return set
}

function repairProposal(p: unknown, now: string): Proposal | null {
  if (!isObj(p) || !isStr(p.id) || !PROPOSAL_ID.test(p.id) || !isStr(p.source)) return null
  const proposal = {
    ...p,
    id: p.id,
    source: p.source,
    title: isStr(p.title) && cleanLine(p.title).trim() ? cleanLine(p.title) : p.source,
    file: isStr(p.file) && FILE_NAME.test(p.file) ? p.file : `${p.id}.html`,
    createdAt: isStr(p.createdAt) ? p.createdAt : now,
    updatedAt: isStr(p.updatedAt) ? p.updatedAt : now,
  } as Proposal
  if (isStr(p.notes)) proposal.notes = cleanText(p.notes)
  if (p.sizes !== undefined) {
    const sizes = (Array.isArray(p.sizes) ? p.sizes : []).filter((s): s is Obj => isObj(s) && isFin(s.w) && isFin(s.h) && isStr(s.frame) && s.w > 0 && s.h > 0)
    if (sizes.length) proposal.sizes = sizes.map((s) => ({ w: s.w as number, h: s.h as number, frame: s.frame as string }))
    else delete proposal.sizes
  }
  return proposal
}

function repairPick(p: unknown, now: string): PickGroup | null {
  if (!isObj(p) || !isStr(p.id) || !p.id || !isStr(p.title)) return null
  const options = (Array.isArray(p.options) ? p.options : [])
    .filter((o): o is Obj => isObj(o) && isStr(o.id) && Array.isArray(o.frames) && o.frames.some(isStr))
    .map((o, i) => {
      const out: PickOption = { id: o.id as string, label: isStr(o.label) ? cleanLine(o.label).slice(0, 8) : String.fromCharCode(65 + i), frames: (o.frames as unknown[]).filter(isStr) }
      if (isStr(o.title) && cleanLine(o.title).trim()) out.title = cleanLine(o.title).trim()
      if (o.verdict === "yes" || o.verdict === "no") out.verdict = o.verdict
      if (isStr(o.words) && cleanText(o.words).trim()) out.words = cleanText(o.words).slice(0, 20_000)
      return out
    })
  if (!options.length) return null
  // one choice at most: a merge of two people's clicks keeps the first
  let yes = false
  for (const o of options)
    if (o.verdict === "yes") {
      if (yes) delete o.verdict
      yes = true
    }
  const created = isStr(p.createdAt) ? p.createdAt : now
  const pick = { ...p, id: p.id, title: cleanLine(p.title) || "Untitled", options, createdAt: created, updatedAt: isStr(p.updatedAt) ? p.updatedAt : created } as PickGroup
  if (isStr(p.question)) pick.question = cleanText(p.question)
  else delete pick.question
  if (!isObj(p.choice) || !isStr(p.choice.at)) delete pick.choice
  if (p.via !== undefined && !VIAS.has(p.via as string)) delete pick.via
  if (isObj(p.agentDone) && isStr(p.agentDone.text)) pick.agentDone = { ...(p.agentDone as unknown as NonNullable<PickGroup["agentDone"]>), text: cleanText(p.agentDone.text) }
  return pick
}

function repairWork(v: unknown, now: string, proposals: Set<string>): BoardDoc["work"] {
  if (!isObj(v)) return undefined
  const out: NonNullable<BoardDoc["work"]> = {}
  for (const [k, e] of Object.entries(v)) {
    if (!isObj(e) || (e.state !== "progress" && e.state !== "waiting" && e.state !== "approved") || k.length > 200) continue
    if (k.startsWith("proposal:") && !proposals.has(k.slice(9))) continue // deleted meanwhile
    out[k] = { state: e.state, at: isStr(e.at) ? e.at : now, ...(isStr(e.by) ? { by: cleanLine(e.by) } : {}) }
  }
  return Object.keys(out).length ? out : undefined
}

function repairList<T extends { id: string }>(raw: unknown, fix: (v: unknown, now: string) => T | null, kind: string, dropped: string[], now: string): T[] {
  const out: T[] = []
  const seen = new Set<string>()
  let bad = 0
  for (const item of Array.isArray(raw) ? raw : []) {
    const v = fix(item, now)
    if (!v || seen.has(v.id)) {
      bad++
      continue
    }
    seen.add(v.id)
    out.push(v)
  }
  if (bad) dropped.push(`${bad} invalid ${kind}`)
  return out
}

const LIVE_KEY = /^[A-Za-z0-9_.:~-]{1,160}$/

function repairNames(v: unknown): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, x] of Object.entries(isObj(v) ? v : {})) if (LIVE_KEY.test(k) && isStr(x) && LIVE_KEY.test(x)) out[k] = x
  return out
}

/** board.live: the live components page's shared variant choices (additive, live). */
export function repairLive(v: unknown): LiveBoardState | undefined {
  if (!isObj(v)) return undefined
  const frames: LiveBoardState["frames"] = {}
  for (const [slot, raw] of Object.entries(isObj(v.frames) ? v.frames : {})) {
    if (!LIVE_KEY.test(slot) || !isObj(raw)) continue
    const c: LiveFrameChoice = {}
    if (isStr(raw.story) && LIVE_KEY.test(raw.story)) c.story = raw.story
    const alts = repairNames(raw.alts)
    if (Object.keys(alts).length) c.alts = alts
    if (isObj(raw.args)) {
      const args: Record<string, LiveArgValue> = {}
      for (const [k, x] of Object.entries(raw.args)) {
        if (!/^[A-Za-z0-9_$-]{1,80}$/.test(k)) continue
        if (x === null || typeof x === "boolean" || isFin(x)) args[k] = x as LiveArgValue
        else if (isStr(x)) args[k] = x.slice(0, 2000)
      }
      if (Object.keys(args).length) c.args = args
    }
    if (Object.keys(c).length) frames[slot] = c
  }
  const alts = repairNames(v.alts)
  if (!Object.keys(alts).length && !Object.keys(frames).length) return undefined
  return { alts, frames }
}

/** Missing fields are filled from EMPTY_BOARD (older or hand-written files); invalid items are dropped
 *  and named in `dropped`. */
export function repairBoard(raw: unknown): { board: BoardDoc; dropped: string[] } {
  const b = isObj(raw) ? raw : {}
  const dropped: string[] = []
  const now = new Date().toISOString()
  const positions: BoardDoc["positions"] = {}
  let badPos = 0
  for (const [k, v] of Object.entries(isObj(b.positions) ? b.positions : {})) {
    if (isObj(v) && isFin(v.x) && isFin(v.y)) positions[k] = { x: v.x, y: v.y }
    else badPos++
  }
  if (badPos) dropped.push(`${badPos} invalid positions`)
  const cameras: NonNullable<BoardDoc["cameras"]> = {}
  for (const [k, v] of Object.entries(isObj(b.cameras) ? b.cameras : {})) {
    if (isObj(v) && isFin(v.x) && isFin(v.y) && isFin(v.zoom) && v.zoom > 0) cameras[k] = { x: v.x, y: v.y, zoom: v.zoom }
  }
  const tokenSets = repairList(b.tokenSets, repairTokenSet, "token sets", dropped, now)
  const proposals = repairList(b.proposals, repairProposal, "proposals", dropped, now)
  const work = repairWork(b.work, now, new Set(proposals.map((p) => p.id)))
  const picks = repairList(b.picks, repairPick, "groups of options", dropped, now)
  const active = isStr(b.activeTokenSet) && tokenSets.some((t) => t.id === b.activeTokenSet) ? b.activeTokenSet : null
  return {
    board: {
      version: 1,
      positions,
      notes: repairList(b.notes, repairNote, "notes", dropped, now),
      comments: repairList(b.comments, repairThread, "comment threads", dropped, now),
      tokenSets,
      activeTokenSet: active,
      proposals,
      cameras,
      live: repairLive(b.live),
      ...(picks.length ? { picks } : {}),
      ...(work ? { work } : {}),
    },
    dropped,
  }
}

export function normalizeBoard(raw: unknown): BoardDoc {
  return repairBoard(raw).board
}

/** A whole board document from PUT /api/board: shape errors are 400, bad items are repaired / dropped. */
export function validateBoard(raw: unknown): BoardDoc {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new HttpError(400, "board must be a JSON object")
  const b = raw as Record<string, unknown>
  if (b.version !== 1) throw new HttpError(400, "board.version must be 1")
  if (!isObj(b.positions)) throw new HttpError(400, "board.positions must be an object")
  for (const k of ["notes", "comments", "tokenSets", "proposals"]) {
    if (!Array.isArray(b[k])) throw new HttpError(400, `board.${k} must be an array`)
  }
  if (b.activeTokenSet !== null && b.activeTokenSet !== undefined && typeof b.activeTokenSet !== "string") {
    throw new HttpError(400, "board.activeTokenSet must be a string or null")
  }
  if (b.cameras !== undefined && !isObj(b.cameras)) throw new HttpError(400, "board.cameras must be an object")
  const { board, dropped } = repairBoard(b)
  if (dropped.length) console.warn(`[serve] PUT board: dropped ${dropped.join(", ")}`)
  return board
}

// ── read (cached) / write ────────────────────────────────────────────────────

/** Revision of board.json: a hash of the file text ("0" while there is no file). A hand edit, a merge or
 *  another board tab all change it, so a stale client gets 409 instead of overwriting their work. */
export function boardRev(text: string | null): string {
  return text === null ? "0" : createHash("sha1").update(text).digest("hex").slice(0, 16)
}

interface CachedBoard {
  /** stat signature the entry was read under ("missing" = no file) */
  key: string
  board: BoardDoc
  rev: string
}

const cache = new Map<string, CachedBoard>()
/** boardFile → the last revision announced to the open boards (or written by this server). */
const announced = new Map<string, string>()

async function statKey(file: string): Promise<string> {
  try {
    const st = await fs.stat(file)
    return `${st.ino}:${st.size}:${st.mtimeMs}`
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return "missing"
    throw new HttpError(500, `cannot read board.json: ${errorText(err)}`)
  }
}

/**
 * The current board doc and its revision. Cached by the file's stat signature, so the polls of every
 * open board cost one stat. The returned doc is shared: callers must not mutate it (mutateBoard clones).
 */
export async function readBoardFile(config: ResolvedConfig): Promise<{ board: BoardDoc; rev: string }> {
  const file = config.boardFile
  const key = await statKey(file)
  const hit = cache.get(file)
  if (hit && hit.key === key) return hit
  let text: string | null = null
  try {
    text = await fs.readFile(file, "utf8")
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw new HttpError(500, `cannot read board.json: ${errorText(err)}`)
  }
  let entry: CachedBoard
  if (text === null) entry = { key: "missing", board: structuredClone(EMPTY_BOARD), rev: boardRev(null) }
  else {
    let raw: unknown
    try {
      raw = JSON.parse(text)
    } catch (err) {
      throw new HttpError(500, `board.json is not valid JSON (${file}): ${errorText(err)}`)
    }
    const { board, dropped } = repairBoard(raw)
    if (dropped.length) console.warn(`[serve] board.json: ignored ${dropped.join(", ")} (fix or remove them in ${file})`)
    entry = { key, board, rev: boardRev(text) }
  }
  cache.set(file, entry)
  if (!announced.has(file)) announced.set(file, entry.rev)
  return entry
}

export async function readBoard(config: ResolvedConfig): Promise<BoardDoc> {
  return (await readBoardFile(config)).board
}

/** Writes board.json atomically, refreshes the cache and records the revision as announced. Returns the rev. */
export async function writeBoardText(config: ResolvedConfig, text: string, board?: BoardDoc): Promise<string> {
  const rev = boardRev(text)
  await writeFileAtomic(config.boardFile, text)
  announced.set(config.boardFile, rev)
  const doc = board ?? repairBoard(JSON.parse(text)).board
  cache.set(config.boardFile, { key: await statKey(config.boardFile), board: doc, rev })
  return rev
}

/**
 * For the file watcher: board.json changed on disk — returns its revision when that revision was not
 * announced yet (a git pull, a hand edit, another process), null for the server's own writes.
 */
export async function boardChangedOnDisk(config: ResolvedConfig): Promise<string | null> {
  const { rev } = await readBoardFile(config)
  if (announced.get(config.boardFile) === rev) return null
  announced.set(config.boardFile, rev)
  return rev
}

const queues = new Map<string, Promise<unknown>>()

/** Board writes run one at a time per board file (the revision check and the write must not interleave). */
export function withBoardLock<T>(config: ResolvedConfig, fn: () => Promise<T>): Promise<T> {
  const prev = queues.get(config.boardFile) ?? Promise.resolve()
  const run = prev.then(fn, fn)
  queues.set(
    config.boardFile,
    run.catch(() => {}),
  )
  return run
}

// ── mutations ────────────────────────────────────────────────────────────────

export interface MutationMeta {
  /** the writer's connection id (X-Loupe-Client), echoed as `by` */
  by: string | null
  hub?: CollabHub | null
}

export interface MutationOutcome<T> {
  board: BoardDoc
  rev: string
  /** what the recipe returned (the created thread, note, set …) */
  result: T
  /** false when the recipe changed nothing (no write, no broadcast) */
  changed: boolean
}

/**
 * Apply `recipe` to the current board.json and save it. A recipe that throws aborts (nothing written).
 * The recipe gets a deep copy; whatever it returns is handed back as `result` (look items up again in
 * `board` for their repaired form). A recipe that changes nothing writes nothing.
 */
export async function mutateBoard<T>(config: ResolvedConfig, recipe: (draft: BoardDoc) => T, meta: MutationMeta): Promise<MutationOutcome<T>> {
  return withBoardLock(config, async () => {
    const cur = await readBoardFile(config)
    const draft = structuredClone(cur.board)
    const result = recipe(draft)
    const { board, dropped } = repairBoard(draft)
    if (dropped.length) console.warn(`[serve] board mutation: dropped ${dropped.join(", ")}`)
    const text = stringifyBoard(board)
    if (text === stringifyBoard(cur.board)) return { board: cur.board, rev: cur.rev, result, changed: false }
    await snapshotBeforeWrite(config, cur, board)
    const rev = await writeBoardText(config, text, board)
    meta.hub?.broadcast({ t: "board", rev, by: meta.by, src: "mutation" })
    return { board, rev, result, changed: true }
  })
}

// ── whole-document writes from a board (PUT /api/board) ─────────────────────

export interface WriterInfo {
  /** where the request came from (stamped on new messages and new / re-worded notes) */
  net: NetworkVia
  /** this Mac, no proxy: may write the agent's fields */
  trusted: boolean
  agentName: string
}

/**
 * A board PUT carries whole items; the server decides the fields a client cannot be trusted with:
 *  - `via` on every new comment message and on a note whose text is new or changed;
 *  - from a shared network: no agent flag or agent name on new messages / notes, and the agent's
 *    status fields (agentAck, agentDone, the agent flag) stay as board.json has them — so a visitor can
 *    neither speak as the agent nor make a request look acknowledged or done.
 * Mutates and returns `next`.
 */
export function stampWrites(next: BoardDoc, cur: BoardDoc, w: WriterInfo): BoardDoc {
  const agentLower = w.agentName.toLowerCase()
  const guestName = (name: string) => (name.toLowerCase() === agentLower ? `${name} (guest)` : name)
  const curThreads = new Map(cur.comments.map((t) => [t.id, t]))
  for (const t of next.comments) {
    const old = curThreads.get(t.id)
    const oldMsgs = new Map((old?.messages ?? []).map((m) => [m.id, m]))
    for (const m of t.messages) {
      const prev = oldMsgs.get(m.id)
      if (!prev) {
        m.via = w.net
        if (!w.trusted) {
          delete m.agent
          m.author = guestName(m.author)
        }
      } else {
        if (prev.via) m.via = prev.via
        else delete m.via
        if (!w.trusted) {
          if (prev.agent === undefined) delete m.agent
          else m.agent = prev.agent
          m.author = prev.author
        }
      }
    }
    if (!w.trusted) {
      if (old?.agentAck) t.agentAck = old.agentAck
      else delete t.agentAck
    }
  }
  const curPicks = new Map((cur.picks ?? []).map((p) => [p.id, p]))
  for (const p of next.picks ?? []) {
    const old = curPicks.get(p.id)
    if (p.choice?.at !== old?.choice?.at) p.via = w.net
    else if (old?.via) p.via = old.via
    else delete p.via
    if (!w.trusted) {
      if (old?.agentAck) p.agentAck = old.agentAck
      else delete p.agentAck
      if (old?.agentDone) p.agentDone = old.agentDone
      else delete p.agentDone
    }
  }
  const curNotes = new Map(cur.notes.map((n) => [n.id, n]))
  for (const n of next.notes) {
    const old = curNotes.get(n.id)
    if (!old || old.text !== n.text) n.via = w.net
    else if (old.via) n.via = old.via
    else delete n.via
    if (w.trusted) continue
    if (!old) {
      delete n.agent
      delete n.agentAck
      delete n.agentDone
      if (n.author) n.author = guestName(n.author)
      continue
    }
    for (const k of ["agent", "agentAck", "agentDone", "author"] as const) {
      if (old[k] === undefined) delete n[k]
      else (n as unknown as Record<string, unknown>)[k] = old[k]
    }
  }
  return next
}

/** Number of items (notes, threads, messages, token sets, proposals): a write that drops many of them
 *  gets a snapshot even inside the snapshot interval. */
function itemCount(b: BoardDoc): number {
  return b.notes.length + b.comments.reduce((n, t) => n + 1 + t.messages.length, 0) + b.tokenSets.length + b.proposals.length + (b.picks?.length ?? 0)
}

// ── history: snapshots of board.json before it is overwritten ───────────────
// Open access means anyone on a shared network can change or empty the board. Before a write the
// previous file is copied to <outDir>/board-history/ (at most one a minute, always when the write
// drops items); the newest HISTORY_KEEP stay. `design-board board history` / `design-board board restore` use them.

const HISTORY_DIR = "board-history"
const HISTORY_KEEP = 200
const HISTORY_EVERY_MS = 60_000
const lastSnapshot = new Map<string, number>()

export function historyDir(config: ResolvedConfig): string {
  return join(config.outDir, HISTORY_DIR)
}

/** Copy the current board.json aside before `next` replaces it (best effort: never blocks a save). */
export async function snapshotBeforeWrite(config: ResolvedConfig, cur: { board: BoardDoc; rev: string }, next: BoardDoc, force = false): Promise<void> {
  if (cur.rev === boardRev(null)) return
  const now = Date.now()
  const dropsItems = itemCount(next) < itemCount(cur.board)
  if (!force && !dropsItems && now - (lastSnapshot.get(config.boardFile) ?? 0) < HISTORY_EVERY_MS) return
  try {
    const text = await fs.readFile(config.boardFile, "utf8")
    const dir = historyDir(config)
    await fs.mkdir(dir, { recursive: true })
    const stamp = new Date(now).toISOString().replace(/[:.]/g, "-")
    await fs.writeFile(join(dir, `board-${stamp}-${cur.rev}.json`), text)
    lastSnapshot.set(config.boardFile, now)
    const names = (await fs.readdir(dir)).filter((n) => /^board-.*\.json$/.test(n)).sort()
    for (const n of names.slice(0, Math.max(0, names.length - HISTORY_KEEP))) await fs.rm(join(dir, n), { force: true })
  } catch (err) {
    console.warn(`[serve] board history snapshot failed: ${errorText(err)}`)
  }
}

const SNAPSHOT_NAME = /^board-[A-Za-z0-9_-]{1,80}\.json$/

export interface BoardSnapshotInfo {
  name: string
  at: string
  rev: string
  bytes: number
  notes: number
  threads: number
  sets: number
  proposals: number
}

/** The snapshots in <outDir>/board-history, newest first. */
export async function listSnapshots(config: ResolvedConfig): Promise<BoardSnapshotInfo[]> {
  const dir = historyDir(config)
  const names = (await fs.readdir(dir).catch(() => [] as string[])).filter((n) => SNAPSHOT_NAME.test(n)).sort().reverse()
  const out: BoardSnapshotInfo[] = []
  for (const name of names) {
    try {
      const text = await fs.readFile(join(dir, name), "utf8")
      const st = await fs.stat(join(dir, name))
      const { board } = repairBoard(JSON.parse(text))
      out.push({
        name,
        at: st.mtime.toISOString(),
        rev: /-([0-9a-f]{16})\.json$/.exec(name)?.[1] ?? "",
        bytes: st.size,
        notes: board.notes.length,
        threads: board.comments.length,
        sets: board.tokenSets.length,
        proposals: board.proposals.length,
      })
    } catch {
      // unreadable snapshot: not listed
    }
  }
  return out
}

/** Put snapshot `name` back as board.json (the current file is snapshotted first, whatever its age). */
export async function restoreSnapshot(config: ResolvedConfig, name: string, meta: MutationMeta): Promise<string> {
  if (!SNAPSHOT_NAME.test(name)) throw new HttpError(400, "not a snapshot name (see design-board board history)")
  let raw: unknown
  try {
    raw = JSON.parse(await fs.readFile(join(historyDir(config), name), "utf8"))
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") throw new HttpError(404, `no snapshot ${name}`)
    throw new HttpError(500, `cannot read snapshot ${name}: ${errorText(err)}`)
  }
  const { board } = repairBoard(raw)
  return withBoardLock(config, async () => {
    const cur = await readBoardFile(config)
    const text = stringifyBoard(board)
    if (boardRev(text) === cur.rev) return cur.rev
    await snapshotBeforeWrite(config, cur, board, true)
    const rev = await writeBoardText(config, text, board)
    meta.hub?.broadcast({ t: "board", rev, by: meta.by, src: "mutation" })
    return rev
  })
}
