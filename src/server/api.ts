// helpers moved to http.ts, the board document to
// board-store.ts, proposals to proposal-store.ts + agent-api.ts; the host check is off behind a password;
// board writes are broadcast; the collaboration routes are delegated to agent-api.ts.
/**
 * The Design Board HTTP handler shared by `design-board serve` (src/server/index.ts) and the Vite dev plugin
 * (src/server/vite-plugin.ts). It answers everything under /__loupe/ and returns false for any other
 * URL so the caller can serve the board app. Sign-in happens before it (collab.gate).
 *
 *   GET    /__loupe/api/state              → StateResponse (+ collab: CollabServerInfo)
 *   GET    /__loupe/data/<path>             → static file from outDir
 *   GET    /__loupe/proposals/<file>        → static file from proposalsDir (strong content ETag)
 *   GET    /__loupe/api/board               → BoardResponse (ETag / If-None-Match → 304)
 *   PUT    /__loupe/api/board               ← BoardDoc, If-Match → { ok: true, rev } | 409 — broadcasts `board`
 *   POST   /__loupe/api/render              ← RenderRequest       → image/png
 *   GET    /__loupe/api/export/tokens?set=<id>&format=css|json|dtcg → text
 *   …/session, inbox, comments, notes, token-sets, proposals       → agent-api.ts (docs/COLLAB.md §7)
 */
import type { IncomingMessage, ServerResponse } from "node:http"
import { existsSync } from "node:fs"
import { basename, extname, isAbsolute, join, relative, resolve, sep } from "node:path"
import type { BoardResponse, LiveServerInfo, Manifest, RenderRequest, ResolvedConfig, StateResponse, TokensFile } from "../shared/types"
import { API_URL, DATA_URL, DEFAULT_AGENT, PROPOSALS_URL } from "../shared/types"
import { handleCollabRoute } from "./agent-api"
import { FRAME_ID, PROPOSAL_ID, boardRev, historyDir, listSnapshots, readBoard, readBoardFile, restoreSnapshot, snapshotBeforeWrite, stampWrites, stringifyBoard, validateBoard, withBoardLock, writeBoardText } from "./board-store"
import type { CollabRuntime } from "./collab"
import { handleDesignsRoute } from "./designs-api"
import { exportTokens } from "./export"
import { HttpError, clientKey, errorText, guardWrite, hostAllowed, isTrusted, networkOf, readJsonBody, readJsonFile, safeJoin, sendError, sendJson, serveFile, serverOrigin, writerId } from "./http"
import { proposalInfo } from "./proposal-store"
import { readExtras } from "../versions/extras"
import { renderFrame } from "./render-service"

// moved modules, re-exported for callers of the old surface
export { LIMITS, MIME, HttpError, sendJson, sendError, readBody, safeJoin, serveFile, writeFileAtomic, hostAllowed, type ServeOptions } from "./http"
export { stringifyBoard, repairBoard, normalizeBoard, boardRev } from "./board-store"
export { sanitizeProposalHtml } from "./proposal-store"

/** A board document is small (usually a few KB); 20 MB bodies only tie the server up. */
const BOARD_PUT_LIMIT = 5 * 1024 * 1024

/** Renders per client on a shared network: each one can take a browser page for up to 45 s. */
const RENDERS_PER_MINUTE = 60
const renderTimes = new Map<string, number[]>()
function rateLimitRenders(key: string): void {
  const now = Date.now()
  const list = (renderTimes.get(key) ?? []).filter((t) => now - t < 60_000)
  if (list.length >= RENDERS_PER_MINUTE) throw new HttpError(429, "too many renders in the last minute — try again shortly")
  list.push(now)
  renderTimes.set(key, list)
  if (renderTimes.size > 500) for (const [k, v] of renderTimes) if (!v.some((t) => now - t < 60_000)) renderTimes.delete(k)
}

export type LoupeRequestHandler = (req: IncomingMessage, res: ServerResponse) => Promise<boolean>

export interface LoupeHandlerOptions {
  /** the collaboration runtime (sign-in, push channel, agent); absent = a single-user server without push */
  collab?: () => CollabRuntime | null
  /** live components (config.live) — StateResponse.live; absent = no workbench */
  live?: () => LiveServerInfo | null
}

function cacheFor(relPath: string): string {
  const ext = extname(relPath).toLowerCase()
  if (ext === ".html" || ext === ".htm" || ext === ".json") return "no-cache"
  // content-addressed (sha1 file names): never change
  if (relPath.startsWith("assets/")) return "public, max-age=31536000, immutable"
  // thumbnails, originals, renders: same name across re-captures → revalidate (ETag)
  return "no-cache"
}


/**
 * Creates the /__loupe/* handler. `getConfig` is called per request (the dev plugin loads the config
 * lazily; the server passes a constant).
 */
export function createLoupeHandler(getConfig: () => Promise<ResolvedConfig>, opts: LoupeHandlerOptions = {}): LoupeRequestHandler {
  return async (req, res) => {
    const rawUrl = req.url ?? "/"
    if (!rawUrl.startsWith("/__loupe/")) return false
    const url = new URL(rawUrl, "http://loupe.local")
    const path = url.pathname
    const method = (req.method ?? "GET").toUpperCase()
    const collab = opts.collab?.() ?? null
    try {
      // DNS rebinding: without a password only this machine's names are served; with one, a rebinding
      // host has no session cookie and meets the login wall (Tailscale / tunnel hosts just work)
      if (!collab?.auth.enabled && !hostAllowed(req)) throw new HttpError(403, `host not allowed: ${req.headers.host ?? ""} (set LOUPE_ALLOWED_HOSTS to add one)`)
      const config = await getConfig()

      if (path.startsWith(DATA_URL) || path.startsWith(PROPOSALS_URL)) {
        if (method !== "GET" && method !== "HEAD") throw new HttpError(405, `${method} not allowed here`)
        const isData = path.startsWith(DATA_URL)
        const root = isData ? config.outDir : config.proposalsDir
        const rel = path.slice((isData ? DATA_URL : PROPOSALS_URL).length)
        const file = safeJoin(root, rel)
        if (!file) throw new HttpError(404, "not found")
        const relNorm = relative(resolve(root), file).split(sep).join("/")
        // a proposal document carries the same strong content ETag as GET /api/proposals/<id>
        let etag: string | undefined
        if (!isData && /^[^/]+\.html$/.test(relNorm) && PROPOSAL_ID.test(relNorm.slice(0, -5))) etag = (await proposalInfo(config, relNorm.slice(0, -5)))?.etag
        const ok = await serveFile(req, res, file, { cache: isData ? cacheFor(relNorm) : "no-cache", frameCsp: true, etag })
        if (!ok) throw new HttpError(404, `not found: ${rel}`)
        return true
      }

      if (!path.startsWith(API_URL)) throw new HttpError(404, "not found")
      const route = path.slice(API_URL.length).replace(/\/+$/, "")

      // GET state
      if (route === "state") {
        if (method !== "GET") throw new HttpError(405, "use GET")
        const [manifest, tokens, audit, components, board] = await Promise.all([
          readJsonFile<Manifest>(join(config.outDir, "manifest.json"), "manifest.json"),
          readJsonFile<TokensFile>(join(config.outDir, "tokens.json"), "tokens.json"),
          readJsonFile<StateResponse["audit"]>(join(config.outDir, "audit.json"), "audit.json"),
          readJsonFile<StateResponse["components"]>(join(config.outDir, "components.json"), "components.json"),
          readBoardFile(config),
        ])
        // the absolute path names the owner's account and folders: only this Mac sees it
        const projectRoot = isTrusted(req) ? config.projectRoot : basename(config.projectRoot)
        const body: StateResponse = {
          project: { name: config.name, baseURL: config.baseURL, projectRoot },
          manifest,
          tokens,
          audit,
          components,
          board: board.board,
          boardRev: board.rev,
          extras: readExtras(config.outDir),
        }
        if (collab) body.collab = collab.info()
        const live = opts.live?.()
        if (live) body.live = live
        sendJson(res, 200, body)
        return true
      }

      // board history: snapshots kept before board.json was overwritten; restore from this Mac only
      if (route === "board/history") {
        if (method !== "GET") throw new HttpError(405, "use GET")
        sendJson(res, 200, { dir: isTrusted(req) ? historyDir(config) : "board-history", snapshots: await listSnapshots(config) })
        return true
      }
      if (route === "board/restore") {
        if (method !== "POST") throw new HttpError(405, "use POST")
        guardWrite(req, "json")
        if (!isTrusted(req)) throw new HttpError(403, "only this Mac can restore the board")
        const body = await readJsonBody<{ name?: unknown }>(req, 4096)
        if (!body || typeof body.name !== "string") throw new HttpError(400, "send { name: <snapshot file name> }")
        const rev = await restoreSnapshot(config, body.name, { by: writerId(req), hub: collab?.hub ?? null })
        console.log(`[serve] board.json restored from ${body.name}`)
        sendJson(res, 200, { ok: true, rev, restored: body.name })
        return true
      }

      // GET board (polled by open boards) / PUT board (If-Match: <rev> → 409 with the current doc)
      if (route === "board") {
        if (method === "GET" || method === "HEAD") {
          const cur = await readBoardFile(config)
          const tag = `"${cur.rev}"`
          if (req.headers["if-none-match"] === tag) {
            res.writeHead(304, { ETag: tag, "Cache-Control": "no-store" })
            res.end()
            return true
          }
          res.setHeader("ETag", tag)
          const body: BoardResponse = { board: cur.board, rev: cur.rev }
          sendJson(res, 200, body)
          return true
        }
        if (method !== "PUT") throw new HttpError(405, "use GET or PUT")
        guardWrite(req, "json")
        const trusted = isTrusted(req)
        const ifMatch = req.headers["if-match"]
        const want = typeof ifMatch === "string" ? ifMatch.replace(/^W\//, "").replace(/"/g, "").trim() : ""
        // a whole-document write from a shared network must say which version it replaces: a blind PUT
        // (no If-Match, or "*") would silently overwrite everybody's work
        if (!trusted && (!want || want === "*")) throw new HttpError(428, "send If-Match with the board revision you are replacing")
        const board = validateBoard(await readJsonBody<unknown>(req, BOARD_PUT_LIMIT))
        const agentName = collab?.agent.name ?? DEFAULT_AGENT.name
        await withBoardLock(config, async () => {
          const cur = await readBoardFile(config)
          if (want && want !== "*" && want !== cur.rev) {
            sendJson(res, 409, { error: "board.json changed since this board loaded it", board: cur.board, rev: cur.rev })
            return
          }
          stampWrites(board, cur.board, { net: networkOf(req), trusted, agentName })
          // a proposal deleted meanwhile (its file is gone) is not brought back by a stale board's merge
          const known = new Set(cur.board.proposals.map((p) => p.id))
          const back = board.proposals.filter((p) => !known.has(p.id) && !existsSync(join(config.proposalsDir, p.file)))
          if (back.length) {
            console.warn(`[serve] PUT board: dropped ${back.length} proposal entr${back.length === 1 ? "y" : "ies"} without a file (${back.map((p) => p.id).join(", ")})`)
            const drop = new Set(back.map((p) => p.id))
            board.proposals = board.proposals.filter((p) => !drop.has(p.id))
          }
          const text = stringifyBoard(board)
          if (boardRev(text) === cur.rev) {
            // nothing changed (an echo of the file as it is): no write, no broadcast
            sendJson(res, 200, { ok: true, rev: cur.rev })
            return
          }
          await snapshotBeforeWrite(config, cur, board)
          const rev = await writeBoardText(config, text, board)
          sendJson(res, 200, { ok: true, rev })
          collab?.hub.broadcast({ t: "board", rev, by: writerId(req), src: "put" })
        })
        return true
      }

      // collaboration routes: session, inbox, comments, notes, token sets, proposals
      const via = collab ? collab.via(req) : "open"
      const trusted = isTrusted(req)
      const ctx = {
        config,
        hub: collab?.hub ?? null,
        agent: collab?.agent ?? { ...DEFAULT_AGENT },
        via,
        by: writerId(req),
        auth: !!collab?.auth.enabled,
        // a browser always sends Origin on writes; the CLI runs on this Mac and signs in with the password
        // header (or not at all). Without Origin from a shared network it is just someone's script.
        cli: trusted && (via === "password" || (via === "open" && req.headers.origin === undefined)),
        trusted,
        net: networkOf(req),
      }
      if (await handleDesignsRoute(route, method, req, res, ctx)) return true
      if (await handleCollabRoute(route, method, req, res, ctx)) return true

      // POST render (token-set re-render → PNG)
      if (route === "render") {
        if (method !== "POST") throw new HttpError(405, "use POST")
        guardWrite(req, "json")
        const body = await readJsonBody<RenderRequest>(req)
        if (!body || typeof body !== "object") throw new HttpError(400, "render request must be an object")
        if (!!body.frame === !!body.proposal) throw new HttpError(400, "pass exactly one of frame / proposal")
        if (body.frame && (typeof body.frame !== "string" || !FRAME_ID.test(body.frame))) throw new HttpError(400, "invalid frame id")
        if (body.proposal && (typeof body.proposal !== "string" || !PROPOSAL_ID.test(body.proposal))) throw new HttpError(400, "invalid proposal id")
        if (body.css !== undefined && typeof body.css !== "string") throw new HttpError(400, "css must be a string")
        if (body.width !== undefined && (typeof body.width !== "number" || !(body.width > 0) || body.width > 8192)) throw new HttpError(400, "width must be 1..8192")
        if (!isTrusted(req)) rateLimitRenders(clientKey(req))
        let gone = false
        res.once("close", () => {
          if (!res.writableFinished) gone = true
        })
        const png = await renderFrame(config, body, serverOrigin(req), { gone: () => gone })
        res.writeHead(200, { "Content-Type": "image/png", "Content-Length": png.length, "Cache-Control": "no-cache" })
        res.end(png)
        return true
      }

      // GET export/tokens
      if (route === "export/tokens") {
        if (method !== "GET") throw new HttpError(405, "use GET")
        const format = (url.searchParams.get("format") ?? "css") as "css" | "json" | "dtcg"
        if (!["css", "json", "dtcg"].includes(format)) throw new HttpError(400, "format must be css, json or dtcg")
        const setParam = url.searchParams.get("set")
        const setId = setParam && setParam !== "captured" && setParam !== "null" ? setParam : null
        const tokens = await readJsonFile<TokensFile>(join(config.outDir, "tokens.json"), "tokens.json")
        if (!tokens) throw new HttpError(404, "no tokens.json yet — run design-board capture")
        const board = await readBoard(config)
        if (setId && !board.tokenSets.some((s) => s.id === setId)) throw new HttpError(404, `unknown token set: ${setId}`)
        const selectors = Object.fromEntries(Object.entries(config.themes).map(([id, t]) => [id, t.selector]))
        const text = exportTokens(tokens, board, setId, format, selectors)
        const type = format === "css" ? "text/css; charset=utf-8" : "application/json; charset=utf-8"
        const headers: Record<string, string | number> = { "Content-Type": type, "Content-Length": Buffer.byteLength(text), "Cache-Control": "no-store" }
        if (url.searchParams.has("download")) {
          const name = `${(setId ?? "tokens").replace(/[^A-Za-z0-9_-]/g, "-")}.${format === "css" ? "css" : format === "dtcg" ? "tokens.json" : "json"}`
          headers["Content-Disposition"] = `attachment; filename="${name}"`
        }
        res.writeHead(200, headers)
        res.end(text)
        return true
      }

      throw new HttpError(404, `unknown API route: ${route || "/"}`)
    } catch (err) {
      // HttpError, and the render service's RenderError (400/404/413), carry their own status
      const own = err instanceof Error ? (err as Error & { status?: unknown }).status : undefined
      const status = err instanceof HttpError ? err.status : typeof own === "number" && own >= 400 && own < 600 ? own : 500
      if (status >= 500) console.error(`[serve] ${method} ${path}: ${errorText(err)}`)
      if (!res.headersSent) {
        if (err instanceof HttpError && err.body) sendJson(res, status, { ...err.body, error: errorText(err) })
        else sendError(res, status, errorText(err))
      } else res.end()
      return true
    }
  }
}

/** Absolute path check used by callers that accept user paths. */
export function isInside(root: string, file: string): boolean {
  const base = resolve(root)
  const abs = isAbsolute(file) ? resolve(file) : resolve(base, file)
  return abs === base || abs.startsWith(base + sep)
}
