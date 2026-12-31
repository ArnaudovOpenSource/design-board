/**
 * The collaboration runtime of one server (docs/COLLAB.md §1, §3): sign-in (auth.ts), the push
 * channel (hub.ts), the file watcher (watch.ts), the agent's identity and the per-process instance id.
 * Shared by `design-board serve` (index.ts: every route is gated) and the Vite dev plugin (only /__loupe/*
 * and the WebSocket are gated, and only when LOUPE_PASSWORD is set).
 */
import { randomBytes } from "node:crypto"
import type { IncomingMessage, ServerResponse } from "node:http"
import { join } from "node:path"
import type { Duplex } from "node:stream"
import type { CollabServerInfo, ResolvedConfig } from "../shared/types"
import { DEFAULT_AGENT, LOGIN_URL, WS_URL } from "../shared/types"
import { createAuth, type Auth, type AuthVia } from "./auth"
import { readBoardFile } from "./board-store"
import { createHub, cleanColor, cleanName, type CollabHub, type HubTiming } from "./hub"
import { hostAllowed, originAllowed } from "./http"
import { watchSources } from "./watch"

export interface CollabOptions {
  /** null/empty = open access (the Host allowlist and Origin checks still apply) */
  password?: string | null
  /** the listening port (cookie name) */
  port: number
  /** "all": every route needs a session (design-board serve); "loupe": only /__loupe/* (the Vite dev server) */
  scope: "all" | "loupe"
  /** watch board.json, proposals and the data root for outside changes (default true) */
  watch?: boolean
  /** shorter hub timings (tests) */
  timing?: Partial<HubTiming>
}

export interface CollabRuntime {
  readonly auth: Auth
  readonly hub: CollabHub
  readonly agent: { name: string; color: string }
  readonly instance: string
  /** StateResponse.collab */
  info(): CollabServerInfo
  /** Answers the sign-in routes and refuses a request without a session. true = the request was answered. */
  gate(req: IncomingMessage, res: ServerResponse): Promise<boolean>
  /** How a request that passed the gate authenticated ("open" without a password). */
  via(req: IncomingMessage): AuthVia
  /** An HTTP upgrade for WS_URL: the same checks as a request, then the hub. */
  upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void
  close(): Promise<void>
}

/** The agent participant: LOUPE_AGENT_NAME / LOUPE_AGENT_COLOR, else Claude in its colour. */
export function agentIdentity(env: NodeJS.ProcessEnv = process.env): { name: string; color: string } {
  const raw = cleanName(env.LOUPE_AGENT_NAME)
  const name = raw && /^[\p{L}\p{N}_][\p{L}\p{N}_ .-]{0,39}$/u.test(raw) ? raw : DEFAULT_AGENT.name
  return { name, color: cleanColor(env.LOUPE_AGENT_COLOR) ?? DEFAULT_AGENT.color }
}

/** The session key file: LOUPE_SESSION_KEY_FILE, else <outDir>/.sessions/serve-session.key (never served). */
export function sessionKeyFile(config: ResolvedConfig, env: NodeJS.ProcessEnv = process.env): string {
  return env.LOUPE_SESSION_KEY_FILE?.trim() || join(config.outDir, ".sessions", "serve-session.key")
}

function refuse(socket: Duplex, status: number, reason: string, body: Record<string, unknown>, extra = ""): void {
  const text = JSON.stringify(body)
  if (socket.writable) socket.write(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Type: application/json; charset=utf-8\r\nCache-Control: no-store\r\n${extra}Content-Length: ${Buffer.byteLength(text)}\r\n\r\n${text}`)
  socket.destroy()
}

export function createCollab(config: ResolvedConfig, opts: CollabOptions): CollabRuntime {
  const agent = agentIdentity()
  const instance = randomBytes(8).toString("hex")
  const auth = createAuth({ password: opts.password, port: opts.port, keyFile: sessionKeyFile(config), project: config.name, agent })
  const hub = createHub({ getRev: async () => (await readBoardFile(config)).rev, agent, instance, timing: opts.timing })
  const vias = new WeakMap<IncomingMessage, AuthVia>()

  const stopWatching =
    opts.watch === false
      ? () => {}
      : watchSources(config, (e) => {
          if (e.kind === "data") hub.broadcast({ t: "data", what: e.what })
          else if (e.kind === "board") {
            const rev = e.rev
            if (rev) hub.broadcast({ t: "board", rev, by: null })
            else void readBoardFile(config).then((b) => hub.broadcast({ t: "board", rev: b.rev, by: null }), () => {})
          } else hub.broadcast({ t: "proposal", id: e.id, etag: e.etag ?? null, by: null })
        })

  return {
    auth,
    hub,
    agent,
    instance,

    info: () => ({ auth: auth.enabled, ws: WS_URL, agent, instance }),

    async gate(req, res) {
      if (await auth.handle(req, res)) return true
      if (opts.scope === "loupe" && !(req.url ?? "").startsWith("/__loupe/")) return false
      const r = await auth.check(req)
      if (!r.ok) {
        auth.deny(req, res, r)
        return true
      }
      vias.set(req, r.via ?? "open")
      return false
    },

    via: (req) => vias.get(req) ?? (auth.enabled ? "cookie" : "open"),

    upgrade(req, socket, head) {
      socket.on("error", () => socket.destroy())
      const path = (req.url ?? "").split("?")[0]
      if (path !== WS_URL) return refuse(socket, 404, "Not Found", { error: "not found" })
      void (async () => {
        // DNS rebinding without a password; with one, a rebinding host has no cookie
        if (!auth.enabled && !hostAllowed(req)) return refuse(socket, 403, "Forbidden", { error: "host not allowed" })
        // cross-site WebSocket hijacking: a browser always sends Origin
        if (!originAllowed(req)) return refuse(socket, 403, "Forbidden", { error: "cross-origin WebSocket refused" })
        const r = await auth.check(req)
        if (!r.ok) {
          if (r.status === 429) return refuse(socket, 429, "Too Many Requests", { error: r.error ?? "too many attempts", retryAfter: r.retryAfter ?? 1 }, `Retry-After: ${r.retryAfter ?? 1}\r\n`)
          return refuse(socket, 401, "Unauthorized", { error: r.error ?? "sign in required", login: LOGIN_URL })
        }
        // a client without Origin is not a browser: it signs in with the password header
        if (auth.enabled && req.headers.origin === undefined && r.via !== "password" && r.via !== "internal") {
          return refuse(socket, 401, "Unauthorized", { error: "send X-Loupe-Password", login: LOGIN_URL })
        }
        hub.handleUpgrade(req, socket, head)
      })().catch(() => socket.destroy())
    },

    async close() {
      stopWatching()
      await hub.close()
    },
  }
}
