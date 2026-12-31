/**
 * Collaboration routes under /__loupe/api/ (docs/COLLAB.md §1, §6, §7): session, inbox, comments,
 * notes, token sets, and every proposal route (fork + register, listing, ETag reads, If-Match writes,
 * metadata, delete). Called by createLoupeHandler after auth; returns false for routes it does not own.
 *
 * Every board write here goes through mutateBoard (read → apply → repair → atomic write → new rev →
 * broadcast `board`); proposal file writes broadcast `proposal`. Open boards pick both up through
 * their normal 409 / three-way-merge path, so nobody's edits are lost.
 */
import { promises as fs } from "node:fs"
import type { IncomingMessage, ServerResponse } from "node:http"
import { join } from "node:path"
import { newId, nodeId } from "../shared/ids"
import { inboxOf, mentions } from "../shared/inbox"
import { applyTokenChanges, uniqueSetName } from "../shared/token-sets"
import type {
  AuthorFields,
  BoardDoc,
  Census,
  CensusRow,
  CommentAnchor,
  CommentMessage,
  CommentThread,
  FrameMeta,
  InboxRequest,
  InboxResponse,
  Manifest,
  NetworkVia,
  NewMessageRequest,
  NewNoteRequest,
  NewProposalRequest,
  NewThreadRequest,
  NewTokenSetRequest,
  Note,
  NoteColor,
  PatchTokenSetRequest,
  Proposal,
  ProposalConflict,
  ProposalCreated,
  ResolvedConfig,
  SessionInfo,
  TokenChange,
  TokenSet,
  TokensFile,
} from "../shared/types"
import { ORIGIN_PAGE } from "../shared/board-pages"
import { allFrames, readExtras } from "../versions/extras"
import type { AuthVia } from "./auth"
import { FRAME_ID, NOTE_COLORS, PROPOSAL_ID, mutateBoard, readBoardFile, repairAnchor } from "./board-store"
import { cleanLine, cleanText } from "../shared/text"
import { cleanColor, cleanName, type CollabHub } from "./hub"
import { HttpError, LIMITS, guardWrite, readBody, readJsonBody, readJsonCached, safeJoin, sendJson, serveFile, statFile } from "./http"
import { dropUnusedDrafts } from "./designs-api"
import { deleteProposalFile, trashProposalFile, isFrameDocument, listProposalFiles, proposalFile, proposalInfo, sanitizeProposalHtml, withProposalLock, writeProposalFile } from "./proposal-store"

export interface CollabRouteContext {
  config: ResolvedConfig
  hub: CollabHub | null
  agent: { name: string; color: string }
  /** how this request authenticated ("password" = the CLI / agent) */
  via: AuthVia
  /** X-Loupe-Client of the request */
  by: string | null
  /** a password protects this server (SessionInfo.auth) */
  auth?: boolean
  /** a non-browser client on this Mac (the CLI): the password header, or no Origin from this Mac. Its
   *  writes default to the agent's name when they name no author. */
  cli?: boolean
  /** the request comes from this Mac, not through a proxy (http.ts isTrusted): only such requests may
   *  write as the agent or acknowledge / finish requests */
  trusted?: boolean
  /** the network the request came in on, stamped on new messages and notes */
  net?: NetworkVia
}

// ── limits ───────────────────────────────────────────────────────────────────

const TEXT_MAX = 20_000
const MAX_THREADS = 5_000
const MAX_MESSAGES = 1_000
const MAX_NOTES = 5_000
const MAX_TOKEN_SETS = 200
const MAX_CHANGES = 5_000
const MAX_PROPOSALS = 500
const ITEM_ID = /^[A-Za-z0-9_.-]{1,120}$/
const TOKEN_NAME = /^--[A-Za-z0-9_-]{1,160}$/
/** a token value never breaks out of its declaration block (it is pasted into override CSS) */
const UNSAFE_VALUE = /[{}<>\u0000-\u0008\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]|\/\*|\*\//

const proposalPosts: number[] = []
/** At most 30 forks a minute: each one copies a whole frame into the committed proposals folder. */
function rateLimitProposals(): void {
  const now = Date.now()
  while (proposalPosts.length && now - proposalPosts[0] > 60_000) proposalPosts.shift()
  if (proposalPosts.length >= 30) throw new HttpError(429, "too many proposals created in the last minute")
  proposalPosts.push(now)
}

// ── small helpers ────────────────────────────────────────────────────────────

const iso = () => new Date().toISOString()
const round = (v: number) => Math.round(v * 10) / 10
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v)
const fin = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v)

/** Text people read on other screens and in the owner's terminal: control and bidi characters go
 *  (shared/text.ts). Single-line fields (titles, names) lose newlines too. */
function requireText(v: unknown, field: string, max = TEXT_MAX): string {
  if (typeof v !== "string" || !cleanText(v).trim()) throw new HttpError(400, `${field} is required`)
  if (v.length > max) throw new HttpError(413, `${field} is too long (max ${max} characters)`)
  return cleanText(v).trim()
}

function optText(v: unknown, field: string, max: number, line = false): string | undefined {
  if (v === undefined || v === null) return undefined
  if (typeof v !== "string") throw new HttpError(400, `${field} must be a string`)
  if (v.length > max) throw new HttpError(413, `${field} is too long (max ${max} characters)`)
  return (line ? cleanLine(v) : cleanText(v)).trim() || undefined
}

/** Acknowledging or finishing a request is the agent's, and the agent runs on this Mac. */
function requireTrusted(ctx: CollabRouteContext, what: string): void {
  if (ctx.trusted === false) throw new HttpError(403, `only the agent on the Mac running the board can ${what}`)
}

const viaField = (ctx: CollabRouteContext): { via?: NetworkVia } => (ctx.net ? { via: ctx.net } : {})

function optCoord(v: unknown, field: string): number | undefined {
  if (v === undefined || v === null) return undefined
  if (!fin(v) || Math.abs(v) > 1e7) throw new HttpError(400, `${field} must be a number`)
  return v
}

async function jsonBody<T>(req: IncomingMessage): Promise<T> {
  guardWrite(req, "json")
  const body = await readJsonBody<unknown>(req, 2 * 1024 * 1024)
  if (body !== null && !isObj(body)) throw new HttpError(400, "the body must be a JSON object")
  return (body ?? {}) as T
}

/** "c-…", "thread:c-…", "note:n-…" → the bare id. */
function itemId(raw: string, kind: string): string {
  let id: string
  try {
    id = decodeURIComponent(raw)
  } catch {
    throw new HttpError(400, `invalid ${kind} id`)
  }
  id = id.replace(/^(?:thread|note|set):/, "")
  if (!ITEM_ID.test(id)) throw new HttpError(400, `invalid ${kind} id`)
  return id
}

interface Who {
  author: string
  agent: boolean
  authorColor?: string
}

/** The body's author, else the agent's name for agent writes (agent: true, or a CLI request). */
function whoOf(body: AuthorFields, ctx: CollabRouteContext): Who {
  let explicit = cleanName(body.author)
  // only this Mac speaks as the agent: from a shared network, agent: true is ignored and a name equal
  // to the agent's is marked as a guest's (isAgentMessage would otherwise count it as the agent's)
  const mayBeAgent = ctx.trusted !== false
  if (!mayBeAgent && explicit && explicit.toLowerCase() === ctx.agent.name.toLowerCase()) explicit = `${explicit} (guest)`
  const agent = mayBeAgent && (body.agent === true || (body.agent !== false && !explicit && !!ctx.cli))
  const author = explicit ?? (agent || ctx.cli ? ctx.agent.name : "Unknown")
  const color = cleanColor(body.authorColor)
  return color ? { author, agent, authorColor: color } : { author, agent }
}

const agentPerson = (name: string) => `agent:${name}`

type AgentItem = { kind: "thread" | "note"; id: string }

/** Ack: the agent's peers (its `inbox --watch`) show what it works on, and where. */
function agentStarts(ctx: CollabRouteContext, name: string, item: AgentItem, page: string): void {
  ctx.hub?.setPresenceFor(agentPerson(name), page ? { editing: item, page } : { editing: item })
}

/** Reply / done / resolve: it stops — only when it was on this item (an ack elsewhere stays). */
function agentStops(ctx: CollabRouteContext, name: string, item: AgentItem): void {
  if (!ctx.hub) return
  const person = agentPerson(name)
  const on = ctx.hub.peers().some((p) => p.personId === person && p.state.editing?.kind === item.kind && p.state.editing.id === item.id)
  if (on) ctx.hub.setPresenceFor(person, { editing: null })
}

/** with the frames kept besides the last capture (versions): they take comments and forks like any frame */
async function manifestOf(config: ResolvedConfig): Promise<Manifest | null> {
  const m = await readJsonCached<Manifest>(join(config.outDir, "manifest.json"), "manifest.json")
  return m ? { ...m, frames: allFrames(m, readExtras(config.outDir)) } : null
}

async function frameOf(config: ResolvedConfig, id: string): Promise<{ frame: FrameMeta; manifest: Manifest }> {
  if (!FRAME_ID.test(id)) throw new HttpError(400, `invalid frame id: ${id}`)
  const manifest = await manifestOf(config)
  const frame = manifest?.frames.find((f) => f.id === id)
  if (!manifest || !frame) throw new HttpError(404, `unknown frame: ${id}`)
  return { frame, manifest }
}

const targetPage = (manifest: Manifest, frame: FrameMeta) =>
  frame.origin ? (ORIGIN_PAGE[frame.origin.kind] ?? null) : (manifest.targets.find((t) => t.id === frame.target)?.page ?? null)

async function censusRow(config: ResolvedConfig, frame: FrameMeta, el: string): Promise<CensusRow | null> {
  const rel = frame.census ?? `census/${frame.id}.json`
  const file = safeJoin(config.outDir, rel)
  if (!file) return null
  try {
    const census = await readJsonCached<Census>(file, rel)
    return census?.rows.find((r) => r.id === el) ?? null
  } catch {
    return null
  }
}

/** "button · Button · “Save”" */
function describeRow(row: CensusRow): string {
  const text = row.tx?.replace(/\s+/g, " ").trim()
  return [row.tag, row.cmp, text ? `“${text.length > 40 ? text.slice(0, 39) + "…" : text}”` : null].filter(Boolean).join(" · ")
}

function threadOf(board: BoardDoc, id: string): CommentThread {
  const t = board.comments.find((c) => c.id === id)
  if (!t) throw new HttpError(404, `no such comment thread: ${id}`)
  return t
}

function noteOf(board: BoardDoc, id: string): Note {
  const n = board.notes.find((x) => x.id === id)
  if (!n) throw new HttpError(404, `no such note: ${id}`)
  return n
}

/** A note's drawn position: a user-moved one in board.positions wins over its own x/y. */
function notePos(board: BoardDoc, n: Note): { x: number; y: number } {
  return board.positions[nodeId.note(n.id)] ?? { x: n.x, y: n.y }
}

// ── session / inbox ──────────────────────────────────────────────────────────

async function inbox(ctx: CollabRouteContext): Promise<InboxResponse> {
  const { board, rev } = await readBoardFile(ctx.config)
  const requests = inboxOf(board, ctx.agent.name)
  const threads = requests.filter((r) => r.thread?.anchor.kind === "frame")
  if (threads.length) {
    const manifest = await manifestOf(ctx.config)
    const frames = new Map((manifest?.frames ?? []).map((f) => [f.id, f]))
    for (const r of threads) {
      const a = r.thread!.anchor
      if (a.kind !== "frame") continue
      const f = frames.get(a.frame)
      if (!f) continue
      const frame: NonNullable<InboxRequest["frame"]> = { id: f.id, title: f.title, url: f.url }
      if (a.el) {
        frame.el = a.el
        const row = await censusRow(ctx.config, f, a.el)
        if (row) frame.element = describeRow(row)
      }
      r.frame = frame
    }
  }
  return { agent: ctx.agent.name, rev, requests }
}

// ── comments ─────────────────────────────────────────────────────────────────

async function newThread(body: NewThreadRequest, ctx: CollabRouteContext): Promise<{ thread: CommentThread; rev: string }> {
  const text = requireText(body.text, "text")
  const who = whoOf(body, ctx)
  let page = optText(body.page, "page", 200)
  let anchor: CommentAnchor
  if (body.anchor !== undefined) {
    const a = repairAnchor(body.anchor)
    if (!a) throw new HttpError(400, "anchor must be { kind: \"canvas\", x, y } or { kind: \"frame\", node, frame, x, y, el? }")
    if (a.kind === "frame") {
      const { frame, manifest } = await frameOf(ctx.config, a.frame)
      page ??= targetPage(manifest, frame) ?? undefined
    }
    anchor = { ...a, x: round(a.x), y: round(a.y) }
  } else if (typeof body.frame === "string") {
    const { frame, manifest } = await frameOf(ctx.config, body.frame)
    const el = body.el === undefined || body.el === null ? undefined : typeof body.el === "string" && /^[A-Za-z0-9_-]{1,40}$/.test(body.el) ? body.el : null
    if (el === null) throw new HttpError(400, "el must be a data-loupe-id")
    let x = optCoord(body.x, "x")
    let y = optCoord(body.y, "y")
    if (x === undefined || y === undefined) {
      const row = el ? await censusRow(ctx.config, frame, el) : null
      if (row) {
        // 8 px inside the element's box (less for tiny elements)
        const [rx, ry, rw, rh] = row.r
        x = rx + Math.min(8, rw / 2)
        y = ry + Math.min(8, rh / 2)
      } else {
        x = 24
        y = 24
      }
    }
    page ??= targetPage(manifest, frame) ?? undefined
    anchor = { kind: "frame", node: nodeId.frame(frame.id), frame: frame.id, x: round(x), y: round(y), ...(el ? { el } : {}) }
  } else {
    const x = optCoord(body.x, "x")
    const y = optCoord(body.y, "y")
    if (x === undefined || y === undefined || !page) throw new HttpError(400, "pass anchor, frame (+ el / x / y), or page + x + y for a canvas comment")
    anchor = { kind: "canvas", x: round(x), y: round(y) }
  }
  if (!page) throw new HttpError(400, "page is required (the frame's page is unknown)")
  const now = iso()
  const message: CommentMessage = { id: newId("m-"), author: who.author, text, createdAt: now, ...(who.authorColor ? { authorColor: who.authorColor } : {}), ...(who.agent ? { agent: true } : {}), ...viaField(ctx) }
  const thread: CommentThread = { id: newId("c-"), page, anchor, resolved: false, messages: [message], createdAt: now }
  if (!who.agent && mentions(text, ctx.agent.name)) thread.assignee = ctx.agent.name
  const out = await mutateBoard(
    ctx.config,
    (d) => {
      if (d.comments.length >= MAX_THREADS) throw new HttpError(429, `the board already holds ${MAX_THREADS} comment threads`)
      d.comments.push(thread)
    },
    { by: ctx.by, hub: ctx.hub },
  )
  return { thread: threadOf(out.board, thread.id), rev: out.rev }
}

async function threadAction(id: string, action: string, body: Record<string, unknown>, ctx: CollabRouteContext): Promise<{ status: number; body: unknown }> {
  if (action === "messages") {
    const req = body as unknown as NewMessageRequest
    const text = requireText(req.text, "text")
    const who = whoOf(req, ctx)
    const message: CommentMessage = { id: newId("m-"), author: who.author, text, createdAt: iso(), ...(who.authorColor ? { authorColor: who.authorColor } : {}), ...(who.agent ? { agent: true } : {}), ...viaField(ctx) }
    const out = await mutateBoard(
      ctx.config,
      (d) => {
        const t = threadOf(d, id)
        if (t.messages.length >= MAX_MESSAGES) throw new HttpError(429, `this thread already holds ${MAX_MESSAGES} messages`)
        t.messages.push(message)
        // a later mention assigns again, even after an explicit unassign
        if (!who.agent && mentions(text, ctx.agent.name)) t.assignee = ctx.agent.name
      },
      { by: ctx.by, hub: ctx.hub },
    )
    if (who.agent) agentStops(ctx, who.author, { kind: "thread", id })
    return { status: 201, body: { thread: threadOf(out.board, id), message, rev: out.rev } }
  }
  if (action === "resolve") {
    if (body.resolved !== undefined && typeof body.resolved !== "boolean") throw new HttpError(400, "resolved must be a boolean")
    const resolved = body.resolved !== false
    const out = await mutateBoard(
      ctx.config,
      (d) => {
        threadOf(d, id).resolved = resolved
      },
      { by: ctx.by, hub: ctx.hub },
    )
    // a resolved thread is no longer worked on, whoever resolved it
    if (resolved) for (const name of new Set([ctx.agent.name, cleanName((body as AuthorFields).author) ?? ctx.agent.name])) agentStops(ctx, name, { kind: "thread", id })
    return { status: 200, body: { thread: threadOf(out.board, id), rev: out.rev } }
  }
  if (action === "ack") {
    requireTrusted(ctx, "acknowledge a request")
    if (body.message !== undefined && (typeof body.message !== "string" || !ITEM_ID.test(body.message))) throw new HttpError(400, "message must be a message id")
    // an ack is always the agent's: its name, or the CLI's --as
    const by = cleanName((body as AuthorFields).author) ?? ctx.agent.name
    let page = ""
    const out = await mutateBoard(
      ctx.config,
      (d) => {
        const t = threadOf(d, id)
        page = t.page
        let mid = body.message as string | undefined
        if (mid) {
          if (!t.messages.some((m) => m.id === mid)) throw new HttpError(400, `no message ${mid} in thread ${id}`)
        } else {
          // the last human message: the request being picked up
          for (let i = t.messages.length - 1; i >= 0; i--) {
            const m = t.messages[i]
            if (!(m.agent === true || (m.agent === undefined && m.author === ctx.agent.name))) {
              mid = m.id
              break
            }
          }
          mid ??= t.messages[t.messages.length - 1].id
        }
        t.agentAck = { message: mid, at: iso(), by }
      },
      { by: ctx.by, hub: ctx.hub },
    )
    agentStarts(ctx, by, { kind: "thread", id }, page)
    return { status: 200, body: { thread: threadOf(out.board, id), rev: out.rev } }
  }
  if (action === "assign") {
    if (!("assignee" in body)) throw new HttpError(400, "assignee is required (a name, or null to unassign)")
    const assignee = body.assignee === null ? null : cleanName(body.assignee)
    if (body.assignee !== null && !assignee) throw new HttpError(400, "assignee must be a name or null")
    const out = await mutateBoard(
      ctx.config,
      (d) => {
        threadOf(d, id).assignee = assignee
      },
      { by: ctx.by, hub: ctx.hub },
    )
    return { status: 200, body: { thread: threadOf(out.board, id), rev: out.rev } }
  }
  throw new HttpError(404, `unknown comment action: ${action}`)
}

// ── notes ────────────────────────────────────────────────────────────────────

async function newNote(body: NewNoteRequest, ctx: CollabRouteContext): Promise<{ note: Note; rev: string }> {
  const page = requireText(body.page, "page", 200)
  const text = requireText(body.text, "text")
  const who = whoOf(body, ctx)
  if (body.color !== undefined && !(typeof body.color === "string" && NOTE_COLORS.has(body.color))) throw new HttpError(400, `color must be one of ${[...NOTE_COLORS].join(", ")}`)
  const color: NoteColor = body.color ?? "yellow"
  const w = optCoord(body.w, "w")
  const h = optCoord(body.h, "h")
  const x = optCoord(body.x, "x")
  const y = optCoord(body.y, "y")
  const near = body.near === undefined || body.near === null ? undefined : itemId(String(body.near), "near")
  const now = iso()
  const id = newId("n-")
  const out = await mutateBoard(
    ctx.config,
    (d) => {
      if (d.notes.length >= MAX_NOTES) throw new HttpError(429, `the board already holds ${MAX_NOTES} notes`)
      let pos: { x: number; y: number }
      if (x !== undefined && y !== undefined) pos = { x, y }
      else if (near) {
        const n = d.notes.find((m) => m.id === near)
        const t = d.comments.find((c) => c.id === near)
        if (n) {
          const p = notePos(d, n)
          pos = { x: p.x + n.w + 40, y: p.y }
        } else if (t && t.anchor.kind === "canvas") pos = { x: t.anchor.x + 40, y: t.anchor.y }
        else if (t) throw new HttpError(400, `thread ${near} is pinned to a frame — pass x/y for the note`)
        else throw new HttpError(404, `nothing to place the note near: ${near}`)
      } else {
        // below the lowest note on that page
        let lowest: { x: number; bottom: number } | null = null
        for (const n of d.notes) {
          if (n.page !== page) continue
          const p = notePos(d, n)
          if (!lowest || p.y + n.h > lowest.bottom) lowest = { x: p.x, bottom: p.y + n.h }
        }
        pos = lowest ? { x: lowest.x, y: lowest.bottom + 40 } : { x: 0, y: 0 }
      }
      const note: Note = {
        id,
        page,
        x: round(pos.x),
        y: round(pos.y),
        w: w && w > 0 ? round(w) : 280,
        h: h && h > 0 ? round(h) : 180,
        text,
        color,
        author: who.author,
        ...(who.authorColor ? { authorColor: who.authorColor } : {}),
        ...(who.agent ? { agent: true } : {}),
        ...viaField(ctx),
        createdAt: now,
        updatedAt: now,
      }
      if (!who.agent && mentions(text, ctx.agent.name)) note.assignee = ctx.agent.name
      d.notes.push(note)
    },
    { by: ctx.by, hub: ctx.hub },
  )
  return { note: noteOf(out.board, id), rev: out.rev }
}

async function noteAction(id: string, action: string, body: Record<string, unknown>, ctx: CollabRouteContext): Promise<{ note: Note; rev: string }> {
  if (action === "ack" || action === "done") requireTrusted(ctx, action === "ack" ? "acknowledge a note" : "mark a note done")
  const author = cleanName((body as AuthorFields).author) ?? ctx.agent.name
  if (action === "ack") {
    let page = ""
    const out = await mutateBoard(
      ctx.config,
      (d) => {
        const n = noteOf(d, id)
        page = n.page
        n.agentAck = { version: n.updatedAt, at: iso(), by: author }
      },
      { by: ctx.by, hub: ctx.hub },
    )
    agentStarts(ctx, author, { kind: "note", id }, page)
    return { note: noteOf(out.board, id), rev: out.rev }
  }
  if (action === "done") {
    const text = optText(body.text, "text", 4_000)
    const out = await mutateBoard(
      ctx.config,
      (d) => {
        const n = noteOf(d, id)
        n.agentDone = { version: n.updatedAt, at: iso(), by: author, ...(text ? { text } : {}) }
      },
      { by: ctx.by, hub: ctx.hub },
    )
    agentStops(ctx, author, { kind: "note", id })
    return { note: noteOf(out.board, id), rev: out.rev }
  }
  throw new HttpError(404, `unknown note action: ${action}`)
}

// ── token sets ───────────────────────────────────────────────────────────────

function setOf(board: BoardDoc, id: string): TokenSet {
  const s = board.tokenSets.find((t) => t.id === id)
  if (!s) throw new HttpError(404, `no such token set: ${id}`)
  return s
}

async function newTokenSet(body: NewTokenSetRequest, ctx: CollabRouteContext): Promise<{ set: TokenSet; rev: string }> {
  const name = optText(body.name, "name", 120, true) ?? "Untitled set"
  const description = optText(body.description, "description", 2_000)
  const from = body.from === undefined || body.from === null ? null : itemId(String(body.from), "token set")
  const id = newId("ts-")
  const now = iso()
  const out = await mutateBoard(
    ctx.config,
    (d) => {
      if (d.tokenSets.length >= MAX_TOKEN_SETS) throw new HttpError(429, `the board already holds ${MAX_TOKEN_SETS} token sets`)
      const src = from ? setOf(d, from) : null
      const set: TokenSet = { id, name: uniqueSetName(d.tokenSets, name), overrides: src ? structuredClone(src.overrides ?? {}) : {}, createdAt: now, updatedAt: now }
      if (src?.added && Object.keys(src.added).length) set.added = structuredClone(src.added)
      const desc = description ?? src?.description
      if (desc) set.description = desc
      d.tokenSets.push(set)
    },
    { by: ctx.by, hub: ctx.hub },
  )
  return { set: setOf(out.board, id), rev: out.rev }
}

async function patchTokenSet(id: string, body: PatchTokenSetRequest, ctx: CollabRouteContext): Promise<{ set: TokenSet; rev: string }> {
  const name = body.name === undefined ? undefined : optText(body.name, "name", 120, true)
  if (body.name !== undefined && !name) throw new HttpError(400, "name must not be empty")
  if (body.description !== undefined && body.description !== null && typeof body.description !== "string") throw new HttpError(400, "description must be a string or null")
  if (typeof body.description === "string" && body.description.length > 2_000) throw new HttpError(413, "description is too long")
  let changes: TokenChange[] = []
  let tokens: TokensFile | null = null
  let themes: string[] = []
  if (body.changes !== undefined) {
    if (!Array.isArray(body.changes)) throw new HttpError(400, "changes must be an array of { theme, name, value }")
    if (body.changes.length > MAX_CHANGES) throw new HttpError(413, `at most ${MAX_CHANGES} changes at once`)
    const manifest = await manifestOf(ctx.config)
    tokens = await readJsonCached<TokensFile>(join(ctx.config.outDir, "tokens.json"), "tokens.json")
    themes = Object.keys(manifest?.themes ?? {}).length ? Object.keys(manifest!.themes) : (tokens?.themes ?? [])
    changes = body.changes.map((c, i) => {
      if (!isObj(c)) throw new HttpError(400, `changes[${i}] must be { theme, name, value }`)
      const theme = typeof c.theme === "string" ? c.theme : ""
      if (theme !== "*" && (!theme || (themes.length && !themes.includes(theme)))) throw new HttpError(400, `changes[${i}]: unknown theme "${theme}"${themes.length ? ` (themes: ${themes.join(", ")}, or "*")` : ""}`)
      const raw = typeof c.name === "string" ? c.name.trim() : ""
      const tokenName = raw.startsWith("--") ? raw : `--${raw}`
      if (!TOKEN_NAME.test(tokenName)) throw new HttpError(400, `changes[${i}]: invalid token name "${raw}"`)
      if (c.value !== null && typeof c.value !== "string") throw new HttpError(400, `changes[${i}]: value must be a string, or null to remove the override`)
      if (typeof c.value === "string") {
        if (c.value.length > 2_000) throw new HttpError(413, `changes[${i}]: value is too long`)
        if (UNSAFE_VALUE.test(c.value)) throw new HttpError(400, `changes[${i}]: a token value cannot contain { } < > or comments`)
        if (!c.value.trim()) throw new HttpError(400, `changes[${i}]: empty value (pass null to remove the override)`)
      }
      return { theme, name: tokenName, value: typeof c.value === "string" ? c.value.replace(/\s+/g, " ").trim() : null }
    })
  }
  const out = await mutateBoard(
    ctx.config,
    (d) => {
      const set = setOf(d, id)
      let changed = changes.length ? applyTokenChanges(set, tokens, changes, themes) : false
      if (name !== undefined && name !== set.name) {
        set.name = uniqueSetName(d.tokenSets, name, set.id)
        changed = true
      }
      if (body.description !== undefined) {
        const desc = typeof body.description === "string" ? body.description.trim() : ""
        if (desc && desc !== set.description) {
          set.description = desc
          changed = true
        } else if (!desc && set.description !== undefined) {
          delete set.description
          changed = true
        }
      }
      if (changed) set.updatedAt = iso()
    },
    { by: ctx.by, hub: ctx.hub },
  )
  return { set: setOf(out.board, id), rev: out.rev }
}

// ── proposals ────────────────────────────────────────────────────────────────

/** Who saved each proposal last through this server (for the 409 "Mira saved … while you were editing"). */
const lastSaver = new Map<string, { client: string | null; author: string | null }>()

/** If-Match → the bare etags it accepts ("*" = any existing version); null when the header is absent. */
function ifMatchOf(req: IncomingMessage): string[] | null {
  const raw = req.headers["if-match"]
  const v = Array.isArray(raw) ? raw.join(",") : raw
  if (v === undefined || !v.trim()) return null
  return v
    .split(",")
    .map((s) => s.trim().replace(/^W\//, "").replace(/"/g, "").trim())
    .filter(Boolean)
}

function proposalIdOf(raw: string): string {
  let id: string
  try {
    id = decodeURIComponent(raw).replace(/\.html$/, "")
  } catch {
    throw new HttpError(400, "invalid proposal id")
  }
  if (!PROPOSAL_ID.test(id)) throw new HttpError(400, "invalid proposal id")
  return id
}

function saverName(ctx: CollabRouteContext, id: string, board: BoardDoc): string | undefined {
  const s = lastSaver.get(id)
  if (s?.author) return s.author
  if (s?.client && ctx.hub) {
    const peer = ctx.hub.peers().find((p) => p.id === s.client)
    if (peer) return peer.name
  }
  return board.proposals.find((p) => p.id === id)?.updatedBy
}

async function createProposal(req: IncomingMessage, ctx: CollabRouteContext): Promise<ProposalCreated> {
  const body = await jsonBody<NewProposalRequest>(req)
  const source = body.source
  if (typeof source !== "string" || !FRAME_ID.test(source)) throw new HttpError(400, "source must be a frame id")
  const { frame } = await frameOf(ctx.config, source)
  const title = optText(body.title, "title", 200, true) ?? `${frame.title} (proposal)`
  const notes = optText(body.notes, "notes", 5_000)
  const author = cleanName(body.author) ?? (ctx.cli ? ctx.agent.name : undefined)
  let html: string
  if (body.html !== undefined) {
    if (typeof body.html !== "string" || !body.html) throw new HttpError(400, "html must be a Design Board frame document")
    if (body.html.length > LIMITS.html) throw new HttpError(413, "html is too large")
    if (!isFrameDocument(body.html)) throw new HttpError(400, "not a Design Board frame document (no <html data-loupe-frame>)")
    html = body.html
  } else {
    const from = safeJoin(ctx.config.outDir, frame.html)
    if (!from || !(await statFile(from))) throw new HttpError(404, `frame file missing: ${frame.html}`)
    html = await fs.readFile(from, "utf8")
  }
  const existing = await fs.readdir(ctx.config.proposalsDir).catch(() => [] as string[])
  if (existing.filter((n) => n.endsWith(".html")).length >= MAX_PROPOSALS) throw new HttpError(429, `the proposals folder already holds ${MAX_PROPOSALS} documents`)
  rateLimitProposals()
  const id = newId("p")
  const now = iso()
  const proposal: Proposal = { id, source, title, file: `${id}.html`, createdAt: now, updatedAt: now, ...(notes ? { notes } : {}), ...(author ? { author, updatedBy: author } : {}) }
  const etag = await writeProposalFile(ctx.config, id, sanitizeProposalHtml(html))
  lastSaver.set(id, { client: ctx.by, author: author ?? null })
  let out
  try {
    out = await mutateBoard(
      ctx.config,
      (d) => {
        d.proposals = [...d.proposals.filter((p) => p.id !== id), proposal]
      },
      { by: ctx.by, hub: ctx.hub },
    )
  } catch (err) {
    // never leave an orphan file behind a failed registration
    await deleteProposalFile(ctx.config, id).catch(() => {})
    throw err
  }
  ctx.hub?.broadcast({ t: "proposal", id, etag, by: ctx.by })
  return { proposal: out.board.proposals.find((p) => p.id === id) ?? proposal, rev: out.rev, etag }
}

async function saveProposal(req: IncomingMessage, res: ServerResponse, id: string, url: URL, ctx: CollabRouteContext): Promise<void> {
  guardWrite(req, "html")
  const html = (await readBody(req, LIMITS.html)).toString("utf8")
  if (html.length === 0) throw new HttpError(400, "empty proposal document")
  if (!isFrameDocument(html)) throw new HttpError(400, "not a Design Board frame document (no <html data-loupe-frame>)")
  const want = ifMatchOf(req)
  const clean = sanitizeProposalHtml(html)
  const author = cleanName(url.searchParams.get("author")) ?? (ctx.cli ? ctx.agent.name : null)
  const etag = await withProposalLock(ctx.config, id, async () => {
    if (want) {
      const cur = await proposalInfo(ctx.config, id)
      if (!cur) throw new HttpError(404, "no such proposal")
      if (!want.includes("*") && !want.includes(cur.etag)) {
        const { board } = await readBoardFile(ctx.config)
        const entry = board.proposals.find((p) => p.id === id)
        const conflict: ProposalConflict = { error: "the proposal was saved by someone else since you loaded it", etag: cur.etag }
        const by = saverName(ctx, id, board)
        if (by) conflict.by = by
        // the board entry's updatedAt lags a save made from the board (its touch comes after the
        // file write), so the file's own mtime is the better "when" when it is newer
        const when = [entry?.updatedAt, cur.mtime].filter((t): t is string => !!t && Number.isFinite(Date.parse(t))).sort((a, b) => Date.parse(b) - Date.parse(a))[0]
        if (when) conflict.updatedAt = when
        throw new HttpError(409, conflict.error, conflict as unknown as Record<string, unknown>)
      }
    }
    return writeProposalFile(ctx.config, id, clean)
  })
  lastSaver.set(id, { client: ctx.by, author })
  ctx.hub?.broadcast({ t: "proposal", id, etag, by: ctx.by })
  let rev: string | undefined
  if (url.searchParams.get("touch") === "1") {
    const now = iso()
    const out = await mutateBoard(
      ctx.config,
      (d) => {
        const p = d.proposals.find((x) => x.id === id)
        if (!p) return
        p.updatedAt = now
        if (author) p.updatedBy = author
      },
      { by: ctx.by, hub: ctx.hub },
    )
    rev = out.rev
  }
  sendJson(res, 200, rev ? { ok: true, etag, rev } : { ok: true, etag }, { ETag: `"${etag}"` })
}

async function patchProposal(req: IncomingMessage, id: string, ctx: CollabRouteContext): Promise<{ proposal: Proposal; rev: string }> {
  const body = await jsonBody<{ title?: unknown; notes?: unknown; author?: unknown }>(req)
  const title = body.title === undefined ? undefined : optText(body.title, "title", 200, true)
  if (body.title !== undefined && !title) throw new HttpError(400, "title must not be empty")
  if (body.notes !== undefined && body.notes !== null && typeof body.notes !== "string") throw new HttpError(400, "notes must be a string or null")
  const notes = typeof body.notes === "string" ? optText(body.notes, "notes", 5_000) : undefined
  const author = cleanName(body.author) ?? (ctx.cli ? ctx.agent.name : null)
  const out = await mutateBoard(
    ctx.config,
    (d) => {
      const p = d.proposals.find((x) => x.id === id)
      if (!p) throw new HttpError(404, `no such proposal: ${id}`)
      let changed = false
      if (title !== undefined && title !== p.title) {
        p.title = title
        changed = true
      }
      if (body.notes !== undefined) {
        if (notes && notes !== p.notes) {
          p.notes = notes
          changed = true
        } else if (!notes && p.notes !== undefined) {
          delete p.notes
          changed = true
        }
      }
      if (changed) {
        p.updatedAt = iso()
        if (author) p.updatedBy = author
      }
    },
    { by: ctx.by, hub: ctx.hub },
  )
  const proposal = out.board.proposals.find((p) => p.id === id)
  if (!proposal) throw new HttpError(404, `no such proposal: ${id}`)
  return { proposal, rev: out.rev }
}

// ── router ───────────────────────────────────────────────────────────────────

const allow = (method: string, ...ok: string[]) => {
  if (!ok.includes(method)) throw new HttpError(405, `use ${ok.join(" or ")}`)
}

export async function handleCollabRoute(route: string, method: string, req: IncomingMessage, res: ServerResponse, ctx: CollabRouteContext): Promise<boolean> {
  const parts = route.split("/")
  const head = parts[0]

  if (route === "session") {
    allow(method, "GET")
    const body: SessionInfo = { auth: !!ctx.auth, via: ctx.via, agent: ctx.agent }
    sendJson(res, 200, body)
    return true
  }

  if (route === "inbox") {
    allow(method, "GET")
    sendJson(res, 200, await inbox(ctx))
    return true
  }

  if (head === "comments") {
    if (parts.length === 1) {
      allow(method, "POST")
      sendJson(res, 201, await newThread(await jsonBody<NewThreadRequest>(req), ctx))
      return true
    }
    if (parts.length === 3) {
      allow(method, "POST")
      const id = itemId(parts[1], "comment thread")
      const out = await threadAction(id, parts[2], await jsonBody<Record<string, unknown>>(req), ctx)
      sendJson(res, out.status, out.body)
      return true
    }
    throw new HttpError(404, `unknown API route: ${route}`)
  }

  if (head === "notes") {
    if (parts.length === 1) {
      allow(method, "POST")
      sendJson(res, 201, await newNote(await jsonBody<NewNoteRequest>(req), ctx))
      return true
    }
    if (parts.length === 3) {
      allow(method, "POST")
      const id = itemId(parts[1], "note")
      sendJson(res, 200, await noteAction(id, parts[2], await jsonBody<Record<string, unknown>>(req), ctx))
      return true
    }
    throw new HttpError(404, `unknown API route: ${route}`)
  }

  if (head === "token-sets") {
    if (parts.length === 1) {
      allow(method, "POST")
      sendJson(res, 201, await newTokenSet(await jsonBody<NewTokenSetRequest>(req), ctx))
      return true
    }
    if (parts.length === 2) {
      allow(method, "PATCH")
      const id = itemId(parts[1], "token set")
      sendJson(res, 200, await patchTokenSet(id, await jsonBody<PatchTokenSetRequest>(req), ctx))
      return true
    }
    throw new HttpError(404, `unknown API route: ${route}`)
  }

  if (head === "proposals") {
    if (parts.length === 1) {
      allow(method, "GET", "POST")
      if (method === "GET") sendJson(res, 200, { proposals: await listProposalFiles(ctx.config) })
      else sendJson(res, 201, await createProposal(req, ctx))
      return true
    }
    if (parts.length !== 2) throw new HttpError(404, `unknown API route: ${route}`)
    const id = proposalIdOf(parts[1])
    const url = new URL(req.url ?? "/", "http://loupe.local")
    if (method === "GET" || method === "HEAD") {
      const info = await proposalInfo(ctx.config, id)
      if (!info || !(await serveFile(req, res, proposalFile(ctx.config, id), { cache: "no-cache", frameCsp: true, etag: info.etag }))) throw new HttpError(404, "no such proposal")
      return true
    }
    if (method === "PUT") {
      await saveProposal(req, res, id, url, ctx)
      return true
    }
    if (method === "PATCH") {
      sendJson(res, 200, await patchProposal(req, id, ctx))
      return true
    }
    if (method === "DELETE") {
      guardWrite(req, "none")
      // the board entry goes in the same step as the file (under both locks): a delete that only
      // removed the file let a concurrent touch of the entry (an autosave, `design-board proposal update`) win
      // the client's merge and bring back an entry without a file
      const node = nodeId.proposal(id)
      const out = await withProposalLock(ctx.config, id, async () => {
        const m = await mutateBoard(
          ctx.config,
          (d) => {
            d.proposals = d.proposals.filter((p) => p.id !== id)
            delete d.positions[node]
          },
          { by: ctx.by, hub: ctx.hub },
        )
        await trashProposalFile(ctx.config, id)
        return m
      })
      await dropUnusedDrafts(ctx.config).catch(() => {})
      lastSaver.delete(id)
      ctx.hub?.broadcast({ t: "proposal", id, etag: null, by: ctx.by })
      sendJson(res, 200, { ok: true, rev: out.rev })
      return true
    }
    throw new HttpError(405, "use GET, PUT, PATCH or DELETE")
  }

  return false
}
