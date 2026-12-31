/**
 * Client for the Design Board server API (see the HTTP API block in src/shared/types.ts) plus URL helpers for
 * the data root. Every request throws ApiError with the server's `{ error }` message on failure.
 *
 * Collab (docs/COLLAB.md): every request carries X-Loupe-Client (this tab's connection id, once the
 * push channel set it) so the server's broadcasts name the writer; a 401 that names the login page
 * (the session ended) sends the tab there, keeping the deep link.
 */
import type { BoardDoc, BoardResponse, Census, CensusRow, FrameMeta, InstanceRecord, NewProposalRequest, Proposal, ProposalFileInfo, RenderRequest, StateResponse } from "../../shared/types"
import { API_URL, DATA_URL, LOGOUT_URL, PROPOSALS_URL } from "../../shared/types"

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** parsed JSON error body (a 409 on PUT /api/board carries the current board + rev) */
    readonly body?: unknown,
  ) {
    super(message)
    this.name = "ApiError"
  }
}

async function failure(res: Response): Promise<ApiError> {
  let message = `${res.status} ${res.statusText}`
  let parsed: unknown
  try {
    const text = await res.text()
    try {
      parsed = JSON.parse(text)
      const body = parsed as { error?: string }
      if (body?.error) message = body.error
    } catch {
      if (text) message = text.slice(0, 300)
    }
  } catch {
    // keep the status text
  }
  return new ApiError(res.status, message, parsed)
}

// ── collab: writer id + session end ─────────────────────────────────────────

let clientIdHeader: string | null = null

/** This tab's connection id (welcome.you), sent as X-Loupe-Client on every request. */
export function setClientId(id: string | null): void {
  clientIdHeader = id
}

function withClient(headers?: HeadersInit): Headers {
  const h = new Headers(headers)
  if (clientIdHeader) h.set("X-Loupe-Client", clientIdHeader)
  return h
}

let redirecting = false

/** A 401 whose body names the login page: the session ended (expired, password changed) → sign in again. */
function toLoginIfSignedOut(err: ApiError): void {
  const login = (err.body as { login?: unknown } | undefined)?.login
  if (err.status !== 401 || typeof login !== "string" || !login.startsWith("/") || typeof location === "undefined" || redirecting) return
  redirecting = true
  location.assign(`${login}?next=${encodeURIComponent(location.pathname + location.search + location.hash)}`)
}

async function failed(res: Response): Promise<ApiError> {
  const err = await failure(res)
  toLoginIfSignedOut(err)
  return err
}

async function request(path: string, init?: RequestInit): Promise<Response> {
  let res: Response
  try {
    res = await fetch(API_URL + path, { ...init, headers: withClient(init?.headers) })
  } catch (err) {
    throw new ApiError(0, `network error: ${err instanceof Error ? err.message : String(err)}`)
  }
  if (!res.ok) throw await failed(res)
  return res
}

/** "W/\"abc\"" / "\"abc\"" → "abc" (ETags are bare in JSON and the store, quoted in headers). */
export function bareEtag(v: string | null | undefined): string | null {
  if (!v) return null
  const t = v.replace(/^W\//, "").replace(/"/g, "").trim()
  return t || null
}

const JSON_HEADERS = { "Content-Type": "application/json" }

// ── API calls ────────────────────────────────────────────────────────────────

/** GET /api/state — everything the board needs to boot. */
export async function getState(): Promise<StateResponse> {
  const res = await request("state", { cache: "no-store" })
  return (await res.json()) as StateResponse
}

/** Board bodies above this many BYTES cannot use fetch keepalive (the browser's quota is 64 KiB of
 *  UTF-8 for all keepalive requests in flight; Bulgarian text is 2 bytes a character). */
export const KEEPALIVE_LIMIT = 60 * 1024

/** UTF-8 size of a request body. */
export function byteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength
}

/** GET /api/board — the board doc and its revision. `since` = the rev the caller has: null when unchanged. */
export async function getBoard(since?: string | null, signal?: AbortSignal): Promise<BoardResponse | null> {
  let res: Response
  try {
    res = await fetch(API_URL + "board", { cache: "no-store", headers: withClient(since ? { "If-None-Match": `"${since}"` } : undefined), signal })
  } catch (err) {
    throw new ApiError(0, `network error: ${err instanceof Error ? err.message : String(err)}`)
  }
  if (res.status === 304) return null
  if (!res.ok) throw await failed(res)
  return (await res.json()) as BoardResponse
}

/**
 * PUT /api/board. `rev` = the revision this doc is based on (If-Match): a 409 ApiError carries the
 * current { board, rev } in `body`. Returns the new revision. `keepalive` (only for the unload flush)
 * is used when the body fits the browser's keepalive quota; returns false then when it did not fit.
 */
export async function putBoard(board: BoardDoc | string, opts: { keepalive?: boolean; signal?: AbortSignal; rev?: string | null } = {}): Promise<string | null> {
  const body = typeof board === "string" ? board : JSON.stringify(board)
  const headers: Record<string, string> = { ...JSON_HEADERS }
  if (opts.rev) headers["If-Match"] = `"${opts.rev}"`
  const keepalive = !!opts.keepalive && byteLength(body) <= KEEPALIVE_LIMIT
  const res = await request("board", { method: "PUT", headers, body, keepalive, signal: opts.signal })
  try {
    const out = (await res.json()) as { rev?: string }
    return typeof out.rev === "string" ? out.rev : null
  } catch {
    return null
  }
}

export interface PostProposalResult {
  proposal: Proposal
  /** board.json revision after the server registered it (null from servers that do not register) */
  rev: string | null
  etag: string | null
}

/** POST /api/proposals — forks a frame into proposalsDir. Collab servers also register it in board.json
 *  (ProposalCreated); older ones answer with the bare Proposal. The caller still adds it to its board
 *  doc (idempotent by id). */
export async function postProposal(source: string, title?: string, extra: Omit<NewProposalRequest, "source" | "title"> = {}): Promise<PostProposalResult> {
  const res = await request("proposals", { method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ source, title, ...extra }) })
  const body = (await res.json()) as Partial<{ proposal: Proposal; rev: string; etag: string }> & Partial<Proposal>
  if (body.proposal && typeof body.proposal.id === "string") return { proposal: body.proposal, rev: body.rev ?? null, etag: body.etag ?? null }
  return { proposal: body as Proposal, rev: null, etag: null }
}

/** PUT /api/proposals/<id> — the edited HTML document. `etag` = the file version this edit is based on
 *  (If-Match): a stale one throws ApiError 409 whose body is a ProposalConflict. `touch` also stamps
 *  updatedAt/updatedBy in board.json server-side. Returns the new etag (null from older servers). */
export async function putProposal(id: string, html: string, opts: { etag?: string | null; touch?: boolean } = {}): Promise<string | null> {
  const headers: Record<string, string> = { "Content-Type": "text/html; charset=utf-8" }
  if (opts.etag) headers["If-Match"] = `"${opts.etag}"`
  const res = await request(`proposals/${encodeURIComponent(id)}${opts.touch ? "?touch=1" : ""}`, { method: "PUT", headers, body: html })
  try {
    const out = (await res.json()) as { etag?: unknown }
    return typeof out.etag === "string" ? out.etag : bareEtag(res.headers.get("ETag"))
  } catch {
    return bareEtag(res.headers.get("ETag"))
  }
}

/** HEAD /api/proposals/<id> — the current etag (bare) of a proposal file, null when the server sends none. */
export async function proposalEtag(id: string): Promise<string | null> {
  const res = await request(`proposals/${encodeURIComponent(id)}`, { method: "HEAD", cache: "no-store" })
  return bareEtag(res.headers.get("ETag"))
}

/** GET /api/proposals — every proposal file's etag (collab servers); null from servers without the route. */
export async function listProposalFiles(): Promise<ProposalFileInfo[] | null> {
  let res: Response
  try {
    res = await fetch(API_URL + "proposals", { cache: "no-store", headers: withClient() })
  } catch {
    return null
  }
  if (res.status === 401) throw await failed(res)
  if (!res.ok) return null
  try {
    const body = (await res.json()) as { proposals?: unknown }
    return Array.isArray(body.proposals) ? (body.proposals as ProposalFileInfo[]).filter((p) => p && typeof p.id === "string" && typeof p.etag === "string") : null
  } catch {
    return null
  }
}

/** POST /__loupe/logout — ends this browser's session on a board with a password (the cookie is cleared). */
export async function logout(): Promise<void> {
  await fetch(LOGOUT_URL, { method: "POST", headers: withClient({ "Content-Type": "application/json" }), body: "{}" })
}

/** DELETE /api/proposals/<id>. */
export async function deleteProposalFile(id: string): Promise<void> {
  await request(`proposals/${encodeURIComponent(id)}`, { method: "DELETE" })
}

/** POST /api/render — a PNG of a frame/proposal with extra CSS (token overrides). */
export async function postRender(req: RenderRequest, signal?: AbortSignal): Promise<Blob> {
  const res = await request("render", { method: "POST", headers: JSON_HEADERS, body: JSON.stringify(req), signal })
  return await res.blob()
}

export type TokenExportFormat = "css" | "json" | "dtcg"

/** URL of GET /api/export/tokens (set null = the captured tokens). `download` adds an attachment header. */
export function tokensExportUrl(set: string | null, format: TokenExportFormat, download = false): string {
  const q = new URLSearchParams({ format })
  if (set) q.set("set", set)
  if (download) q.set("download", "1")
  return `${API_URL}export/tokens?${q}`
}

export async function exportTokensText(set: string | null, format: TokenExportFormat): Promise<string> {
  const res = await fetch(tokensExportUrl(set, format), { cache: "no-store", headers: withClient() })
  if (!res.ok) throw await failed(res)
  return await res.text()
}

/** Any other route of the board's API. */
export async function apiGet<T>(path: string): Promise<T> {
  return (await (await request(path, { cache: "no-store" })).json()) as T
}
export async function apiSend<T>(method: "POST" | "PATCH" | "DELETE", path: string, body?: unknown): Promise<T> {
  const res = await request(path, body === undefined ? { method } : { method, headers: JSON_HEADERS, body: JSON.stringify(body) })
  return (await res.json()) as T
}

/** The same calls as one object, for callers that prefer `api.x()`. */
export const api = {
  getState,
  getBoard,
  putBoard,
  postProposal,
  putProposal,
  proposalEtag,
  deleteProposalFile,
  postRender,
  tokensExportUrl,
  exportTokensText,
}

// ── URLs ─────────────────────────────────────────────────────────────────────

function encodePath(p: string): string {
  return p
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/")
}

/** URL of a file in the data root. Absolute URLs (/…, http:, data:, blob:) pass through unchanged. */
export function dataUrl(path: string): string {
  if (/^(?:[a-z]+:|\/)/i.test(path)) return path
  return DATA_URL + encodePath(path)
}

/** URL of a frozen frame document. `stamp` (its capture time) reloads it when the picture was replaced. */
export function frameUrl(frameId: string, stamp?: string): string {
  return `${DATA_URL}frames/${encodeURIComponent(frameId)}.html${stamp ? `?c=${encodeURIComponent(stamp)}` : ""}`
}

/** a file of a frame, reloaded when the frame was captured again */
export const stampedUrl = (path: string, stamp: string) => `${dataUrl(path)}?c=${encodeURIComponent(stamp)}`

/** URL of a proposal document; `version` busts the cache after a save. */
export function proposalUrl(file: string, version?: number): string {
  return PROPOSALS_URL + encodePath(file) + (version ? `?v=${version}` : "")
}

export function thumbUrl(frame: Pick<FrameMeta, "thumb" | "thumbSmall">, small: boolean): string {
  return dataUrl(small ? frame.thumbSmall : frame.thumb)
}

// ── lazily fetched per-frame data (cached) ───────────────────────────────────

/**
 * The one census cache of the app (frame-data.ts reads it too): LRU-ordered, bounded to CENSUS_MAX
 * frames — except entries used in the last 15 s, so a page that needs many frames at once never
 * evicts what it is about to lay out.
 */
interface CensusEntry {
  p: Promise<Census | null>
  census?: Census
  rows?: Map<string, CensusRow>
  used: number
}
const CENSUS_MAX = 64
const CENSUS_KEEP_MS = 15_000
const censusCache = new Map<string, CensusEntry>()
const instancesCache = new Map<string, Promise<InstanceRecord[] | null>>()

async function getJson<T>(url: string): Promise<T | null> {
  try {
    const res = await fetch(url)
    if (!res.ok) return null
    return (await res.json()) as T
  } catch {
    return null
  }
}

function touchCensus(frameId: string, e: CensusEntry): void {
  e.used = Date.now()
  censusCache.delete(frameId)
  censusCache.set(frameId, e)
}

function evictCensus(): void {
  if (censusCache.size <= CENSUS_MAX) return
  const now = Date.now()
  for (const [k, e] of censusCache) {
    if (censusCache.size <= CENSUS_MAX || now - e.used < CENSUS_KEEP_MS) break // the rest is newer
    if (e.census) censusCache.delete(k)
  }
}

/** census/<frame>.json (computed styles of visible elements); null when missing. */
export function fetchCensus(frameId: string): Promise<Census | null> {
  const hit = censusCache.get(frameId)
  if (hit) {
    touchCensus(frameId, hit)
    return hit.p
  }
  const e: CensusEntry = { p: Promise.resolve(null), used: Date.now() }
  e.p = getJson<Census>(`${DATA_URL}census/${encodeURIComponent(frameId)}.json`).then((v) => {
    if (!v || !Array.isArray(v.rows)) {
      if (censusCache.get(frameId) === e) censusCache.delete(frameId)
      return null
    }
    e.census = v
    evictCensus()
    return v
  })
  censusCache.set(frameId, e)
  return e.p
}

/** Rows of a cached census by element id (undefined until fetchCensus resolved). */
export function cachedCensusRows(frameId: string): Map<string, CensusRow> | undefined {
  const e = censusCache.get(frameId)
  if (!e?.census) return undefined
  if (!e.rows) e.rows = new Map(e.census.rows.map((r) => [r.id, r]))
  if (Date.now() - e.used > 1000) touchCensus(frameId, e)
  return e.rows
}

/** instances/<frame>.json; null when missing. */
export function fetchInstances(frameId: string): Promise<InstanceRecord[] | null> {
  let p = instancesCache.get(frameId)
  if (!p) {
    p = getJson<InstanceRecord[]>(`${DATA_URL}instances/${encodeURIComponent(frameId)}.json`)
    instancesCache.set(frameId, p)
    void p.then((v) => {
      if (!v) instancesCache.delete(frameId)
    })
  }
  return p
}

/** Frame-local rect of an element (data-loupe-id) from the census; null when unknown. */
export async function elementRect(frameId: string, el: string): Promise<{ x: number; y: number; w: number; h: number } | null> {
  await fetchCensus(frameId)
  const row = cachedCensusRows(frameId)?.get(el)
  if (!row) return null
  const [x, y, w, h] = row.r
  return { x, y, w, h }
}

/** Forget cached census/instances (after a re-capture). */
export function clearFrameDataCache(): void {
  censusCache.clear()
  instancesCache.clear()
}
