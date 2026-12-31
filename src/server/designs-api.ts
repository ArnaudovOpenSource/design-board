/**
 * Routes for designing on the board, under /__loupe/api/: versions of a screen and what changed between
 * them. Called by createLoupeHandler before the collaboration routes; false = not one of these.
 */
import type { IncomingMessage, ServerResponse } from "node:http"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { acquireCaptureLock, readManifest, writeManifest } from "../capture/index"
import { newId, parseRef } from "../shared/ids"
import { chosenOf, judge, say as sayAbout } from "../shared/picks"
import { cleanLine, cleanText } from "../shared/text"
import type { BoardDoc, FrameMeta, Manifest, NewDrawingRequest, NewPickRequest, PickGroup, PickOption, Proposal, ResolvedConfig } from "../shared/types"
import { setWork, workAfterChoice } from "../shared/work"
import { addReference, draw, dropFrames, removeExtras } from "../draw/index"
import { dropGone, earlier, ownFrames, replaceFrames, settleHand } from "../draw/versions"
import { dayTime } from "../shared/versions"
import { allFrames, changesBetween, dropVersion, makeCurrent, mutateExtras, readExtras } from "../versions/index"
import type { CollabRouteContext } from "./agent-api"
import { FRAME_ID, mutateBoard, readBoardFile } from "./board-store"
import { cleanName } from "./hub"
import { HttpError, guardWrite, readJsonBody, readJsonCached, sendJson, serverOrigin } from "./http"
import { proposalFile, proposalInfo, withProposalLock, writeProposalFile } from "./proposal-store"
import { selectionOf, selectionPicture } from "./selection"

/** The manifest with every frame of the board in it: the last capture and the frames kept besides it. */
export async function boardManifest(config: ResolvedConfig): Promise<Manifest | null> {
  const m = await readJsonCached<Manifest>(join(config.outDir, "manifest.json"), "manifest.json")
  return m ? { ...m, frames: allFrames(m, readExtras(config.outDir)) } : null
}

function frameId(v: string | null, what: string): string {
  if (!v || !FRAME_ID.test(v)) throw new HttpError(400, `${what} must be a frame id`)
  return v
}

/** Comparing two long pages decodes both pictures: one at a time. */
let comparing: Promise<unknown> = Promise.resolve()

async function changes(url: URL, config: ResolvedConfig): Promise<unknown> {
  const m = await boardManifest(config)
  const find = (id: string): FrameMeta => {
    const f = m?.frames.find((x) => x.id === id)
    if (!f) throw new HttpError(404, `unknown frame: ${id}`)
    return f
  }
  const from = find(frameId(url.searchParams.get("from"), "from"))
  const to = find(frameId(url.searchParams.get("to"), "to"))
  const job = comparing.then(() => changesBetween(config.outDir, from, to))
  comparing = job.catch(() => {})
  return job
}

async function useVersion(id: string, ctx: CollabRouteContext, author: unknown): Promise<{ frame: FrameMeta; replaced: string }> {
  const { config } = ctx
  const asked = readExtras(config.outDir).frames.find((f) => f.id === id)
  if (asked?.origin?.kind === "version" && asked.origin.proposal) return useDrawingVersion(asked, asked.origin.proposal, ctx, cleanName(author) ?? (ctx.cli ? ctx.agent.name : undefined))
  let release: () => void
  try {
    release = await acquireCaptureLock(config.outDir, () => {}, { wait: false })
  } catch (err) {
    throw new HttpError(409, err instanceof Error ? err.message : String(err))
  }
  try {
    const version = readExtras(config.outDir).frames.find((f) => f.id === id)
    if (version?.origin?.kind !== "version") throw new HttpError(404, `no such version: ${id}`)
    const of = version.origin.of
    const manifest = await readManifest(config.outDir)
    const current = manifest?.frames.find((f) => f.id === of)
    if (!manifest || !current) throw new HttpError(404, `the screen of this version is not on the board any more: ${of}`)
    const frame = await makeCurrent(config.outDir, version, current)
    manifest.frames = manifest.frames.map((f) => (f.id === of ? frame : f))
    await writeManifest(config.outDir, manifest)
    // a proposal drawn over the version keeps its source: that picture is the current one now
    await mutateBoard(
      config,
      (d) => {
        for (const p of d.proposals) if (p.source === id) p.source = of
      },
      { by: null, hub: ctx.hub },
    )
    return { frame, replaced: current.capturedAt }
  } finally {
    release()
  }
}

// ── groups of options ────────────────────────────────────────────────────────

const MAX_OPTIONS = 12
const MAX_PICKS = 500

/** The frames of an option as the board stores them: they must be on it. */
async function optionFrames(raw: unknown, config: ResolvedConfig): Promise<string[]> {
  if (!Array.isArray(raw) || !raw.length || raw.length > 8 || raw.some((x) => typeof x !== "string")) throw new HttpError(400, "every option needs frames: frame ids or proposal:<id>")
  const m = await boardManifest(config)
  const { board } = await readBoardFile(config)
  const width = new Map<string, number>()
  for (const ref of raw as string[]) {
    const p = parseRef(ref)
    const frame = p.proposal ? board.proposals.find((x) => x.id === p.proposal)?.source : ref
    const meta = m?.frames.find((f) => f.id === frame)
    if (!meta) throw new HttpError(404, p.proposal ? `no such proposal: ${p.proposal}` : `unknown frame: ${ref}`)
    width.set(ref, meta.width)
  }
  return [...new Set(raw as string[])].sort((a, b) => width.get(b)! - width.get(a)!)
}

async function createPick(req: IncomingMessage, ctx: CollabRouteContext): Promise<{ pick: PickGroup; rev: string }> {
  guardWrite(req, "json")
  const body = await readJsonBody<NewPickRequest>(req)
  const title = typeof body?.title === "string" ? cleanLine(body.title).trim().slice(0, 200) : ""
  if (!title) throw new HttpError(400, "title is required")
  if (!Array.isArray(body.options) || body.options.length < 2 || body.options.length > MAX_OPTIONS) throw new HttpError(400, `a choice needs 2 to ${MAX_OPTIONS} options`)
  const options: PickOption[] = []
  for (const [i, o] of body.options.entries()) {
    const t = typeof o?.title === "string" ? cleanLine(o.title).trim().slice(0, 200) : ""
    const frames = await optionFrames(o?.frames, ctx.config)
    const twin = options.find((x) => x.frames.join() === frames.join())
    if (twin) throw new HttpError(400, `options ${twin.label} and ${String.fromCharCode(65 + i)} are the same design`)
    options.push({ id: newId("o"), label: String.fromCharCode(65 + i), frames, ...(t ? { title: t } : {}) })
  }
  const now = new Date().toISOString()
  const question = typeof body.question === "string" ? cleanText(body.question).trim().slice(0, 2000) : ""
  const pick: PickGroup = {
    id: newId("k"),
    title,
    options,
    createdAt: now,
    updatedAt: now,
    author: cleanName(body.author) ?? (ctx.cli ? ctx.agent.name : "Unknown"),
    ...(question ? { question } : {}),
    ...(typeof body.screen === "string" && FRAME_ID.test(body.screen) ? { screen: body.screen } : {}),
  }
  const out = await mutateBoard(
    ctx.config,
    (d) => {
      if ((d.picks?.length ?? 0) >= MAX_PICKS) throw new HttpError(429, "too many groups of options on this board")
      d.picks = [...(d.picks ?? []), pick]
      if (pick.screen) setWork(d, pick.screen, "waiting", pick.author)
    },
    { by: ctx.by, hub: ctx.hub },
  )
  return { pick: out.board.picks!.find((p) => p.id === pick.id)!, rev: out.rev }
}

/** Change one group under the board lock. */
async function changePick(id: string, ctx: CollabRouteContext, recipe: (p: PickGroup, d: BoardDoc) => void): Promise<{ pick: PickGroup; rev: string }> {
  const out = await mutateBoard(
    ctx.config,
    (d) => {
      const p = d.picks?.find((x) => x.id === id)
      if (!p) throw new HttpError(404, `no such group of options: ${id}`)
      recipe(p, d)
    },
    { by: ctx.by, hub: ctx.hub },
  )
  return { pick: out.board.picks!.find((p) => p.id === id)!, rev: out.rev }
}

async function picksRoute(parts: string[], method: string, req: IncomingMessage, res: ServerResponse, ctx: CollabRouteContext): Promise<boolean> {
  if (parts.length === 1) {
    if (method === "GET") sendJson(res, 200, { picks: (await readBoardFile(ctx.config)).board.picks ?? [] })
    else if (method === "POST") sendJson(res, 201, await createPick(req, ctx))
    else throw new HttpError(405, "use GET or POST")
    return true
  }
  const id = parts[1]
  if (parts.length === 2 && method === "DELETE") {
    guardWrite(req, "none")
    const out = await mutateBoard(ctx.config, (d) => void (d.picks = (d.picks ?? []).filter((p) => p.id !== id)), { by: ctx.by, hub: ctx.hub })
    if (!out.changed) throw new HttpError(404, `no such group of options: ${id}`)
    sendJson(res, 200, { ok: true, rev: out.rev })
    return true
  }
  if (parts.length !== 3 || method !== "POST") throw new HttpError(404, `unknown API route: ${parts.join("/")}`)
  guardWrite(req, "json")
  const body = (await readJsonBody<{ option?: unknown; verdict?: unknown; words?: unknown; text?: unknown; author?: unknown }>(req)) ?? {}
  const at = new Date().toISOString()
  if (parts[2] === "choose") {
    // the choice is a person's: the agent asks, it does not answer itself
    if (ctx.cli) throw new HttpError(403, "a choice is made on the board, by the person")
    const by = cleanName(body.author) ?? "Unknown"
    sendJson(
      res,
      200,
      await changePick(id, ctx, (p, d) => {
        const o = p.options.find((x) => x.id === body.option || x.label === body.option)
        if (!o) throw new HttpError(404, `no such option: ${String(body.option)}`)
        if (body.verdict === "yes" || body.verdict === "no" || body.verdict === null) {
          const had = chosenOf(p)
          judge(p, o.id, body.verdict, by, at)
          if (body.verdict === "yes" || (had && !chosenOf(p))) workAfterChoice(d, p.screen, body.verdict, by)
        }
        if (typeof body.words === "string") sayAbout(p, o.id, cleanText(body.words).slice(0, 20_000), by, at)
        if (ctx.net) p.via = ctx.net
      }),
    )
    return true
  }
  if (parts[2] === "ack" || parts[2] === "done") {
    if (!ctx.trusted) throw new HttpError(403, "only the agent on the Mac running the board can answer a choice")
    const text = typeof body.text === "string" ? cleanText(body.text).trim().slice(0, 20_000) : ""
    sendJson(
      res,
      200,
      await changePick(id, ctx, (p) => {
        if (!p.choice) throw new HttpError(409, "nothing is chosen yet")
        const mark = { version: p.choice.at, at, by: cleanName(body.author) ?? ctx.agent.name }
        if (parts[2] === "ack") p.agentAck = mark
        else p.agentDone = { ...mark, ...(text ? { text } : {}) }
      }),
    )
    return true
  }
  throw new HttpError(404, `unknown API route: ${parts.join("/")}`)
}

// ── drawings ─────────────────────────────────────────────────────────────────

const text = (v: unknown, max: number) => (typeof v === "string" ? cleanLine(v).trim().slice(0, max) : "")

function onlyHere(ctx: CollabRouteContext, what: string): void {
  // it opens addresses and runs a browser: never for somebody on a shared network
  if (!ctx.trusted) throw new HttpError(403, `only the Mac running the board can ${what}`)
}

/** Each run opens a browser of its own: one at a time. */
let making: Promise<unknown> = Promise.resolve()
function inTurn<T>(job: () => Promise<T>): Promise<T> {
  const run = making.then(job)
  making = run.catch(() => {})
  return run
}

const plain = (err: unknown): never => {
  if (err instanceof HttpError) throw err
  throw new HttpError(422, err instanceof Error ? err.message.split("\n")[0] : String(err))
}

function drawInput(b: NewDrawingRequest, title: string, widths?: number[]) {
  if (typeof b?.html !== "string" || !b.html.trim()) throw new HttpError(400, "html is required")
  const brand = b.brand && typeof b.brand.css === "string" ? { name: text(b.brand.name, 80) || "brand", css: b.brand.css } : undefined
  if (brand && !/--[\w-]+\s*:/.test(brand.css)) throw new HttpError(400, "the brand file has no custom properties (--name: value)")
  return { title, html: b.html, ...(typeof b.css === "string" && b.css.trim() ? { css: b.css } : {}), ...(brand ? { brand } : {}), widths: b.widths ?? widths }
}

/** Frames and versions of drawings nothing on the board refers to any more. */
export async function dropUnusedDrafts(config: ResolvedConfig): Promise<void> {
  await dropGone(config, (await readBoardFile(config)).board.proposals)
}

/** The board entry of a drawing after its frames changed. The person may have renamed it meanwhile: only what changed is written. */
async function putDrawing(ctx: CollabRouteContext, p: Proposal, html: string): Promise<{ proposal: Proposal; rev: string }> {
  const etag = await writeProposalFile(ctx.config, p.id, html)
  const out = await mutateBoard(
    ctx.config,
    (d) => {
      const at = d.proposals.findIndex((x) => x.id === p.id)
      if (at >= 0) d.proposals[at] = p
      else {
        d.proposals.push(p)
        // what is drawn is being worked on, until somebody says otherwise
        setWork(d, `proposal:${p.id}`, "progress", p.author)
      }
    },
    { by: ctx.by, hub: ctx.hub },
  )
  ctx.hub?.broadcast({ t: "proposal", id: p.id, etag, by: ctx.by })
  return { proposal: out.board.proposals.find((x) => x.id === p.id)!, rev: out.rev }
}

const drawingOf = async (ctx: CollabRouteContext, id: string): Promise<Proposal> => {
  const p = (await readBoardFile(ctx.config)).board.proposals.find((x) => x.id === id)
  if (!p) throw new HttpError(404, `no such drawing: ${id}`)
  return p
}

const documentOf = (ctx: CollabRouteContext, id: string) => readFile(proposalFile(ctx.config, id), "utf8")

/** Pictures and measurements of a drawing as it stands, with the changes made by hand (in turn with other drawings). */
async function settled(ctx: CollabRouteContext, p: Proposal): Promise<{ proposal: Proposal; kept: FrameMeta[] }> {
  const html = await documentOf(ctx, p.id)
  const r = await settleHand(ctx.config, p, html)
  if (!r) return { proposal: p, kept: [] }
  const out = await mutateBoard(
    ctx.config,
    (d) => {
      const x = d.proposals.find((q) => q.id === p.id)
      if (x) Object.assign(x, { sizes: r.sizes, source: r.sizes[0].frame })
    },
    { by: ctx.by, hub: ctx.hub },
  )
  return { proposal: out.board.proposals.find((x) => x.id === p.id) ?? { ...p, sizes: r.sizes }, kept: r.kept }
}

const lastChange = (p: Proposal) => `${p.updatedBy ?? "Somebody"} changed it last, ${dayTime(p.updatedAt)}`

async function drawingsRoute(parts: string[], method: string, req: IncomingMessage, res: ServerResponse, ctx: CollabRouteContext): Promise<boolean> {
  onlyHere(ctx, "draw a frame")
  guardWrite(req, "json")
  const b = (await readJsonBody<NewDrawingRequest>(req)) ?? ({} as NewDrawingRequest)
  const by = cleanName(b.author) ?? (ctx.cli ? ctx.agent.name : undefined)
  const asked = parts[1] ? await drawingOf(ctx, parts[1]) : undefined

  if (parts.length === 3 && parts[2] === "copy" && method === "POST") {
    const made = await inTurn(async () => {
      const old = await drawingOf(ctx, asked!.id)
      const { updatedBy: _by, ...rest } = old
      const id = newId("p")
      const now = new Date().toISOString()
      const sizes = old.sizes && (await ownFrames(ctx.config, old, id))
      return putDrawing(ctx, { ...rest, id, file: `${id}.html`, title: text(b.title, 200) || `${old.title}, copy`, createdAt: now, updatedAt: now, ...(sizes ? { sizes, source: sizes[0].frame } : {}), ...(by ? { author: by } : {}) }, await documentOf(ctx, old.id))
    }).catch(plain)
    sendJson(res, 201, { ...made, warnings: [] })
    return true
  }
  if (parts.length === 3 && parts[2] === "settle" && method === "POST") {
    if (!asked!.sizes) throw new HttpError(409, "this one is a fork of a captured screen: compare it with its source on the board")
    sendJson(res, 200, await inTurn(async () => settled(ctx, await drawingOf(ctx, asked!.id))).catch(plain))
    return true
  }
  if (parts.length === 1 && method === "POST") {
    const title = text(b.title, 200) || "Untitled"
    const id = newId("p")
    const input = drawInput(b, title)
    const d = await inTurn(() => draw(ctx.config, input, id)).catch(plain)
    await mutateExtras(ctx.config.outDir, (x) => void (x.frames = [...x.frames, ...d.frames]))
    const now = new Date().toISOString()
    const notes = typeof b.notes === "string" ? cleanText(b.notes).trim().slice(0, 5000) : ""
    const p: Proposal = { id, source: d.sizes[0].frame, title, file: `${id}.html`, createdAt: now, updatedAt: now, sizes: d.sizes, ...(notes ? { notes } : {}), ...(by ? { author: by, updatedBy: by } : {}), ...(b.brand ? { brand: text(b.brand.name, 80) || "brand" } : {}) }
    sendJson(res, 201, { ...(await putDrawing(ctx, p, d.html)), warnings: d.warnings })
    return true
  }
  if (parts.length === 2 && method === "PUT") {
    if (!asked!.sizes) throw new HttpError(409, "this one is a fork of a captured screen: change it with \"design-board proposal put\"")
    const id = asked!.id
    const input = drawInput(b, text(b.title, 200) || asked!.title, asked!.sizes.map((s) => s.w))
    const go = "Read it first (design-board draw get " + id + "), or draw over it with --force: the one that stands there stays as a version"
    const done = await inTurn(async () => {
      const old = await drawingOf(ctx, id)
      if (!b.force) {
        if (old.updatedBy && old.updatedBy !== by) throw new HttpError(409, `${lastChange(old)}. ${go}`)
        // two agents of one name: this one was drawn for a drawing that has changed while it waited
        if (old.updatedAt !== asked!.updatedAt) throw new HttpError(409, `It was changed while this one waited for its turn: ${lastChange(old)}. ${go}`)
      }
      const start = await proposalInfo(ctx.config, id)
      const d = await draw(ctx.config, input, id)
      return withProposalLock(ctx.config, id, async () => {
        const now = await drawingOf(ctx, id).catch(() => null)
        const same = now && (await proposalInfo(ctx.config, id))?.etag === start?.etag
        if (!now || (!same && !b.force)) {
          await dropFrames(ctx.config, d.frames)
          if (!now) throw new HttpError(404, `no such drawing any more: ${id}`)
          throw new HttpError(409, `It was changed by hand while this one was being drawn. ${go}`)
        }
        // his changes by hand get pictures of their own before something else takes their place
        const { proposal, kept: byHand } = await settled(ctx, now)
        const r = await replaceFrames(ctx.config, proposal, d, "drawing")
        const at = new Date().toISOString()
        const p: Proposal = { ...proposal, ...(text(b.title, 200) ? { title: input.title } : {}), source: r.sizes[0].frame, sizes: r.sizes, updatedAt: at, ...(by ? { updatedBy: by } : {}), ...(b.brand ? { brand: text(b.brand.name, 80) || "brand" } : {}) }
        return { ...(await putDrawing(ctx, p, r.html)), warnings: d.warnings, kept: [...r.kept, ...byHand].map((f) => f.id) }
      })
    }).catch(plain)
    await dropUnusedDrafts(ctx.config)
    sendJson(res, 200, done)
    return true
  }
  throw new HttpError(405, "use POST to draw, PUT to draw anew")
}

/** Make an earlier state of a drawing the current one again, all widths at once; the one it replaces is kept. */
async function useDrawingVersion(version: FrameMeta, proposal: string, ctx: CollabRouteContext, by: string | undefined): Promise<{ frame: FrameMeta; replaced: string }> {
  return inTurn(() =>
    withProposalLock(ctx.config, proposal, async () => {
      const old = await drawingOf(ctx, proposal)
      const { proposal: p } = await settled(ctx, old)
      const before = readExtras(ctx.config.outDir).frames.find((f) => f.id === p.sizes![0].frame)
      const r = await replaceFrames(ctx.config, p, await earlier(ctx.config, version), "restore")
      await putDrawing(ctx, { ...p, sizes: r.sizes, source: r.sizes[0].frame, updatedAt: new Date().toISOString(), ...(by ? { updatedBy: by } : {}) }, r.html)
      const frame = readExtras(ctx.config.outDir).frames.find((f) => f.id === r.sizes[0].frame)!
      return { frame, replaced: before?.capturedAt ?? old.updatedAt }
    }),
  ).catch(plain)
}

// ── references ───────────────────────────────────────────────────────────────

async function referencesRoute(parts: string[], method: string, req: IncomingMessage, res: ServerResponse, ctx: CollabRouteContext): Promise<boolean> {
  if (method === "GET" && parts.length === 1) {
    sendJson(res, 200, { frames: readExtras(ctx.config.outDir).frames.filter((f) => f.origin?.kind === "reference") })
    return true
  }
  onlyHere(ctx, "freeze a page")
  const screen = async (v: unknown): Promise<string | undefined> => {
    if (typeof v !== "string" || !v) return undefined
    const m = await boardManifest(ctx.config)
    const t = m?.targets.find((x) => x.id === v) ?? m?.targets.find((x) => x.id === m.frames.find((f) => f.id === v.replace(/^frame:/, ""))?.target)
    if (!t) throw new HttpError(404, `no such screen: ${v}`)
    return t.id
  }
  if (method === "POST" && parts.length === 1) {
    guardWrite(req, "json")
    const b = await readJsonBody<{ url?: unknown; widths?: number[]; title?: unknown; beside?: unknown }>(req)
    if (typeof b?.url !== "string" || !b.url.trim()) throw new HttpError(400, "the address of a page is required")
    const beside = await screen(b.beside)
    const url = b.url.trim()
    sendJson(res, 201, await inTurn(() => addReference(ctx.config, { url, widths: b.widths, title: text(b.title, 200) || undefined, beside })).catch(plain))
    return true
  }
  const group = parts[1]
  const mine = (f: FrameMeta) => f.origin?.kind === "reference" && f.origin.group === group
  if (parts.length !== 2 || !readExtras(ctx.config.outDir).frames.some(mine)) throw new HttpError(404, `no such page on the board: ${group}`)
  if (method === "DELETE") {
    guardWrite(req, "none")
    sendJson(res, 200, { ok: true, removed: await removeExtras(ctx.config.outDir, mine) })
    return true
  }
  if (method === "PATCH") {
    guardWrite(req, "json")
    const beside = await screen((await readJsonBody<{ beside?: unknown }>(req))?.beside)
    await mutateExtras(ctx.config.outDir, (x) => {
      for (const f of x.frames)
        if (mine(f) && f.origin?.kind === "reference") {
          if (beside) f.origin.beside = beside
          else delete f.origin.beside
        }
    })
    sendJson(res, 200, { ok: true })
    return true
  }
  throw new HttpError(405, "use POST, PATCH or DELETE")
}

// ── state of work ────────────────────────────────────────────────────────────

async function workRoute(method: string, req: IncomingMessage, res: ServerResponse, ctx: CollabRouteContext): Promise<boolean> {
  if (method === "GET") {
    sendJson(res, 200, { work: (await readBoardFile(ctx.config)).board.work ?? {} })
    return true
  }
  if (method !== "POST") throw new HttpError(405, "use GET or POST")
  guardWrite(req, "json")
  const b = await readJsonBody<{ screen?: unknown; state?: unknown; author?: unknown }>(req)
  const screen = String(b?.screen ?? "")
  const state = b?.state
  if (state !== "todo" && state !== "progress" && state !== "waiting" && state !== "approved") throw new HttpError(400, "state is todo, progress, waiting or approved")
  if (ctx.cli && state === "approved") throw new HttpError(403, "a screen is approved by the person, on the board")
  const m = await boardManifest(ctx.config)
  const out = await mutateBoard(
    ctx.config,
    (d) => {
      const known = screen.startsWith("proposal:") ? d.proposals.some((p) => `proposal:${p.id}` === screen) : m?.targets.some((t) => t.id === screen)
      if (!known) throw new HttpError(404, `no such screen: ${screen}`)
      setWork(d, screen, state, cleanName(b?.author) ?? (ctx.cli ? ctx.agent.name : undefined))
    },
    { by: ctx.by, hub: ctx.hub },
  )
  sendJson(res, 200, { work: out.board.work ?? {}, rev: out.rev })
  return true
}

export async function handleDesignsRoute(route: string, method: string, req: IncomingMessage, res: ServerResponse, ctx: CollabRouteContext): Promise<boolean> {
  const parts = route.split("/")
  const url = new URL(req.url ?? "/", "http://loupe.local")

  if (route === "changes") {
    if (method !== "GET") throw new HttpError(405, "use GET")
    sendJson(res, 200, await changes(url, ctx.config))
    return true
  }

  if (route === "selection") {
    if (method !== "GET") throw new HttpError(405, "use GET")
    if (!ctx.trusted) throw new HttpError(403, "only the agent on the Mac running the board can read the selection")
    const n = url.searchParams.get("picture")
    if (n !== null) {
      const png = await selectionPicture(ctx.config, ctx.hub, Number(n) || 0, serverOrigin(req))
      if (!png) throw new HttpError(404, "nothing with a picture is selected")
      res.writeHead(200, { "Content-Type": "image/png", "Content-Length": png.length, "Cache-Control": "no-store" }).end(png)
      return true
    }
    sendJson(res, 200, await selectionOf(ctx.config, ctx.hub, await boardManifest(ctx.config), (await readBoardFile(ctx.config)).board, serverOrigin(req)))
    return true
  }

  if (parts[0] === "drawings") return drawingsRoute(parts, method, req, res, ctx)
  if (parts[0] === "references") return referencesRoute(parts, method, req, res, ctx)
  if (route === "work") return workRoute(method, req, res, ctx)
  if (parts[0] === "picks") return picksRoute(parts, method, req, res, ctx)

  if (parts[0] === "versions") {
    const id = frameId(parts[1] ?? null, "version")
    if (parts.length === 3 && parts[2] === "current") {
      if (method !== "POST") throw new HttpError(405, "use POST")
      guardWrite(req, "json")
      if (!ctx.trusted) throw new HttpError(403, "only the Mac running the board can make a version current")
      sendJson(res, 200, await useVersion(id, ctx, (await readJsonBody<{ author?: unknown }>(req))?.author))
      return true
    }
    if (parts.length === 2 && method === "DELETE") {
      guardWrite(req, "none")
      if (!ctx.trusted) throw new HttpError(403, "only the Mac running the board can delete a version")
      if (!(await dropVersion(ctx.config.outDir, id))) throw new HttpError(404, `no such version: ${id}`)
      sendJson(res, 200, { ok: true })
      return true
    }
    throw new HttpError(404, `unknown API route: ${route}`)
  }

  return false
}
