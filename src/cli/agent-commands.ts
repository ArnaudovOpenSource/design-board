/**
 * Agent commands: the CLI side of the agent as a participant (docs/COLLAB.md §7). They talk to a
 * running `design-board serve` over HTTP (+ the WebSocket for `inbox --watch`), never to files, and need no
 * config. Common flags: --server <url> (alias --url; LOUPE_SERVER / LOUPE_URL, default
 * http://127.0.0.1:4400), --password <pw> (LOUPE_PASSWORD → X-Loupe-Password), --as <name>, --json.
 * Data on stdout, logs on stderr. Exit codes: 0 ok, 1 usage/other, 2 unauthorized, 3 unreachable,
 * 4 conflict, 5 not found.
 *
 * The agent loop (Claude Code): `design-board inbox --watch` under the Monitor tool prints one JSON line per
 * new request → `design-board comment ack <id>` (the board shows "Claude is working on it") → do the work
 * (`design-board frame html`, `design-board proposal create --html`, `design-board tokens set` …) → `design-board comment reply
 * <id> "Done — …"` (closes the request). While the watch runs the board shows Claude online.
 */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join, resolve as resolvePath } from "node:path"
import type WebSocket from "ws"
import { hashString } from "../shared/ids"
import { noteAgentStatus, threadAgentStatus } from "../shared/inbox"
import { tokenSetChangeCount } from "../shared/token-sets"
import {
  COLLAB_PROTOCOL,
  DEFAULT_AGENT,
  type BoardResponse,
  type CommentMessage,
  type CommentThread,
  type FrameMeta,
  type InboxRequest,
  type InboxResponse,
  type Manifest,
  type NewNoteRequest,
  type NewProposalRequest,
  type NewThreadRequest,
  type Note,
  type NoteColor,
  type PatchTokenSetRequest,
  type Proposal,
  type ProposalConflict,
  type ProposalCreated,
  type ServerMsg,
  type SessionInfo,
  type TokenChange,
  type TokenEntry,
  type TokenSet,
  type TokensFile,
} from "../shared/types"
import { safeForTerminal } from "../shared/text"
import { ClientError, bareEtag, createClient, resolveServer, type LoupeClient } from "./client"

export const AGENT_COMMANDS = ["inbox", "comment", "note", "proposal", "tokens", "frame", "board"] as const
type AgentCommand = (typeof AGENT_COMMANDS)[number]

/** Shown under the main `design-board help`. */
export const AGENT_HELP = `Agent commands (talk to a running board; --server URL, --password / LOUPE_PASSWORD, --json)
  inbox        Open requests for the agent (@Claude)      --watch: one JSON line per new request
  comment      add | reply | resolve | ack | assign
  note         add
  proposal     create | update | get
  tokens       list | create | set   (plain "design-board tokens" still rebuilds tokens.json)
  frame        html <frameId>
  board        get | history | restore
  "design-board <command> --help" shows the flags of each.`

const TOKEN_SUBCOMMANDS = new Set(["list", "create", "set"])

/** `after` = the arguments after the command name; a subcommand comes first (`design-board tokens list --json`).
 *  `design-board tokens` without list|create|set is the old rebuild command, not an agent command. */
export function isAgentInvocation(cmd: string, after: readonly string[]): boolean {
  if (!(AGENT_COMMANDS as readonly string[]).includes(cmd)) return false
  if (cmd !== "tokens") return true
  return TOKEN_SUBCOMMANDS.has(after[0] ?? "")
}

const API = "/__loupe/api"
const NOTE_COLORS: readonly NoteColor[] = ["yellow", "pink", "green", "blue", "purple", "gray"]

// ── help ─────────────────────────────────────────────────────────────────────

export const COMMON = `Common flags
  --server URL     the board: LOUPE_SERVER (or LOUPE_URL), default http://127.0.0.1:4400
                   ("4443", "localhost:4443" or a pasted board link work too); alias --url
  --password PW    when the board has one — prefer LOUPE_PASSWORD (flags show up in \`ps\`)
  --as NAME        author of what you write (default: the board's agent, Claude)
  --json           print the API result as JSON instead of text
  -h, --help       this text
Flags go after the command; "--" ends the flags (for a text that starts with dashes).
Exit codes: 0 ok · 1 usage/other · 2 unauthorized · 3 server unreachable · 4 conflict · 5 not found`

const HELP: Record<AgentCommand, string> = {
  inbox: `design-board inbox — open requests for the agent: comment threads and notes that @mention it (or are assigned to it)

Usage
  design-board inbox [--json]                 list them (oldest first)
  design-board inbox --watch [--new-only]     stay connected: one JSON line per new request on stdout

--watch is made for Claude Code's Monitor tool. It connects to the board's push channel as the agent
(the board shows Claude online while it runs), prints the open requests once (--new-only skips them),
then one line for every request it has not printed yet — a new @mention, a new human reply in an
assigned thread, an edited note. Every stdout line is a request:
  {"type":"request","key":"thread:c-…@m-…","kind":"thread","id":"c-…","page":"app","status":"open",
   "text":"@Claude …","author":"Alex","at":"…","thread":{…},"frame":{…},"link":"/#…","url":"http://…"}
Status lines ("[inbox] watching …") go to stderr. It reconnects by itself; stop it with Ctrl+C.

Who wrote it: the board is open to anyone on a shared network (Wi-Fi / Tailscale). Every request
carries "via": "local" (written on this Mac), "wifi", "tailscale" or "other"; requests not from this
Mac print a "!" line (a "warning" field in --watch JSON) — ask the owner before acting on those.
  --local-only           only requests written on this Mac (LOUPE_AGENT_TRUST=local makes it the default)

The loop: ack → work → reply
  design-board comment ack <id>                       the board shows "Claude is working on it"
  design-board frame html <frameId> / design-board proposal create … / design-board tokens set …
  design-board comment reply <id> "Done — …"          closes the request

${COMMON}`,

  comment: `design-board comment — comment threads (and agent requests on notes)

Usage
  design-board comment add (--frame <frameId> [--el <id>] [--x n --y n] | --page <id> --x n --y n) <text|->
  design-board comment reply <threadId|note:id> <text|->     answer; closes the request
  design-board comment resolve <threadId|note:id> [--reopen]  resolve a thread (a note: mark it done)
  design-board comment ack <threadId|note:id>                 "Claude is working on it" until you reply
  design-board comment assign <threadId> <name|--none>        assign to the agent (or anyone) / unassign

Ids: c-… is a thread, n-… a note; thread:<id>, note:<id> and inbox keys (thread:c-…@m-…) work too.
<text> may be several words or "-" to read stdin. --frame takes a frame id (or frame:<id>); --el is
an element's data-loupe-id (the pin goes inside its box); --x/--y are frame-local px, or world px on
the canvas with --page.

Examples
  design-board comment ack c-mh2k9x
  design-board comment reply c-mh2k9x "Done — the Save button now uses --brand-700. See proposal p-12ab."
  design-board comment add --frame planner--default--desktop--light--en --el 1f "Is this the primary action?"
  echo "Long answer…" | design-board comment reply note:n-mh2l0a -

${COMMON}`,

  note: `design-board note — sticky notes

Usage
  design-board note add --page <id> [--x n --y n | --near <noteId|threadId>] [--color yellow] <text|->

Without --x/--y or --near the note goes below the lowest note on that page. Colours: ${NOTE_COLORS.join(", ")}.
Answering a note someone wrote for you: design-board comment reply note:<id> "…".

Example
  design-board note add --page foundations --color green "Proposed: a calmer green scale — see token set ts-…"

${COMMON}`,

  proposal: `design-board proposal — editable forks of frames (shown next to their source on the Proposals page)

Usage
  design-board proposal create --source <frameId> [--title t] [--notes t] [--html <file|->]
  design-board proposal get <id> [--out file]          the HTML (stdout or --out); --json: { proposal, etag, html }
  design-board proposal update <id> --html <file|-> [--title t] [--notes t] [--etag e] [--force]

update only overwrites the version you read: get / create / update remember each proposal's version
(etag) on this machine and update sends it as If-Match. When someone saved the proposal in between,
update exits 4 (conflict) — get it again, re-apply your change, update again. --etag uses a version
you saved yourself; --force overwrites whatever is there.

Example
  design-board frame html planner--default--desktop--light--en --out /tmp/planner.html
  # … edit /tmp/planner.html …
  design-board proposal create --source planner--default--desktop--light--en --title "Planner — calmer cards" --html /tmp/planner.html

${COMMON}`,

  tokens: `design-board tokens list|create|set — token sets (per-theme overrides of the captured tokens)

Usage
  design-board tokens list [--set <id|name>]           the sets, or one set's values
  design-board tokens list --captured [--grep text]    the captured tokens (name, values per theme, usage)
  design-board tokens create <name> [--from <setId>] [--description d]
  design-board tokens set <setId> <token> (<value>|--unset) (--theme <id>... | --all-themes)

<token> works with or without its leading dashes (brand-700 = --brand-700). --theme is
repeatable (or comma-separated); --all-themes applies to every theme — light and dark rarely want the
same value. A value equal to the captured one removes the override; a token that is not captured is
added to the set. Which set a person sees is their own choice (the token-set picker in the toolbar).
Plain "design-board tokens" (no subcommand) still rebuilds tokens.json from the captures (needs --config).

Examples
  design-board tokens create "Calm greens" --description "Softer greens for the planner"
  design-board tokens set ts-mh2k9x brand-700 "#2f6b4f" --theme light
  design-board tokens set "Calm greens" brand-700 --unset --all-themes

${COMMON}`,

  frame: `design-board frame html — a captured frame's frozen HTML (script-free; styles and assets are board URLs)

Usage
  design-board frame html <frameId> [--out file]      --json: { frame, html }

Frame ids look like target--state--viewport--theme--locale (inbox requests carry frame.id).

${COMMON}`,

  board: `design-board board get — the shared board document (notes, threads, token sets, proposals, positions)
design-board board history — snapshots kept before board.json was overwritten (<outDir>/board-history)
design-board board restore <number|file> — put a snapshot back (from this Mac only; the current one is kept too)

Usage
  design-board board get [--json]                     a summary, or the whole { board, rev }

${COMMON}`,
}

// ── argument parsing ─────────────────────────────────────────────────────────

export class UsageError extends Error {}

export interface FlagSpec {
  values?: string[]
  bools?: string[]
  /** value flags that may repeat (collected in `many`) */
  repeat?: string[]
}

const GLOBAL_VALUES = ["server", "url", "password", "as"]
const GLOBAL_BOOLS = ["json", "help"]

const SPECS: Record<AgentCommand, FlagSpec> = {
  inbox: { bools: ["watch", "new-only", "local-only"] },
  comment: { values: ["frame", "el", "x", "y", "page"], bools: ["reopen", "none"] },
  note: { values: ["page", "x", "y", "w", "h", "near", "color"] },
  proposal: { values: ["source", "title", "notes", "html", "out", "etag"], bools: ["force"] },
  tokens: { values: ["set", "from", "description", "theme", "grep"], bools: ["unset", "all-themes", "captured"], repeat: ["theme"] },
  frame: { values: ["out"] },
  board: {},
}

export interface Args {
  pos: string[]
  flags: Map<string, string | true>
  many: Map<string, string[]>
  /** flags the command does not know (kept for `tokens set --my-x`, refused elsewhere) */
  unknown: string[]
}

export function parseArgs(argv: readonly string[], spec: FlagSpec): Args {
  const values = new Set([...GLOBAL_VALUES, ...(spec.values ?? [])])
  const bools = new Set([...GLOBAL_BOOLS, ...(spec.bools ?? [])])
  const repeat = new Set(spec.repeat ?? [])
  const out: Args = { pos: [], flags: new Map(), many: new Map(), unknown: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === "--") {
      out.pos.push(...argv.slice(i + 1))
      break
    }
    if (a === "-h") {
      out.flags.set("help", true)
      continue
    }
    if (a.startsWith("--") && a.length > 2) {
      const eq = a.indexOf("=")
      const name = eq > 0 ? a.slice(2, eq) : a.slice(2)
      let value: string | true
      if (values.has(name)) {
        if (eq > 0) value = a.slice(eq + 1)
        else {
          const next = argv[i + 1]
          if (next === undefined || (next.startsWith("--") && next.length > 2)) throw new UsageError(`--${name} needs a value`)
          value = next
          i++
        }
      } else if (bools.has(name)) {
        if (eq > 0) throw new UsageError(`--${name} takes no value`)
        value = true
      } else {
        out.unknown.push(a)
        continue
      }
      if (repeat.has(name) && typeof value === "string") out.many.set(name, [...(out.many.get(name) ?? []), value])
      out.flags.set(name, value)
      continue
    }
    out.pos.push(a)
  }
  return out
}

export const str = (a: Args, name: string): string | undefined => {
  const v = a.flags.get(name)
  return typeof v === "string" ? v : undefined
}

export function num(a: Args, name: string): number | undefined {
  const v = str(a, name)
  if (v === undefined) return undefined
  const n = Number(v)
  if (!Number.isFinite(n)) throw new UsageError(`--${name} must be a number (got "${v}")`)
  return n
}

// ── output helpers ───────────────────────────────────────────────────────────

// Everything printed passes through the terminal filter (shared/text.ts): text from the board — typed
// by anyone who can reach it — must not move the cursor, rewrite lines, plant links or set the
// clipboard on the owner's terminal. The server strips those characters too; this also covers older
// board.json data. JSON escapes what it keeps (C1, bidi marks), so it stays valid and parseable.
export const out = (line = "") => process.stdout.write(safeForTerminal(line) + "\n")
export const log = (line: string) => process.stderr.write(safeForTerminal(line) + "\n")
const jsonText = (v: unknown, space?: number) =>
  JSON.stringify(v, null, space).replace(/[\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`)
export const printJson = (v: unknown) => process.stdout.write(jsonText(v, 2) + "\n")

/** "just now", "4 min", "2 h", "3 d", else the date. */
function ago(iso: string | undefined, now = Date.now()): string {
  if (!iso) return ""
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return ""
  const s = Math.max(0, Math.round((now - t) / 1000))
  if (s < 45) return "just now"
  const m = Math.round(s / 60)
  if (m < 60) return `${m} min`
  const h = Math.round(m / 60)
  if (h < 36) return `${h} h`
  const d = Math.round(h / 24)
  if (d < 21) return `${d} d`
  return new Date(t).toISOString().slice(0, 10)
}

/** "just now" / "4 min ago" — for sentences. */
function agoPhrase(iso: string | undefined): string {
  const a = ago(iso)
  return !a || a === "just now" || /^\d{4}-/.test(a) ? a : `${a} ago`
}

function clip(s: string, max: number): string {
  const one = s.replace(/\s+/g, " ").trim()
  return one.length > max ? one.slice(0, Math.max(1, max - 1)) + "…" : one
}

function indent(text: string, pad = "  "): string {
  return text
    .split("\n")
    .map((l) => pad + l)
    .join("\n")
}

/** left … right on one line of `width` columns (left is clipped first). */
function spread(left: string, right: string, width: number): string {
  const room = width - right.length - 2
  const l = left.length > room ? left.slice(0, Math.max(8, room - 1)) + "…" : left
  return l + " ".repeat(Math.max(2, width - l.length - right.length)) + right
}

const termWidth = () => Math.max(60, Math.min(140, process.stdout.columns || 110))

// ── input helpers ────────────────────────────────────────────────────────────

export async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) throw new UsageError(`"-" reads stdin, but nothing is piped in`)
  const chunks: Buffer[] = []
  for await (const c of process.stdin) chunks.push(typeof c === "string" ? Buffer.from(c) : (c as Buffer))
  return Buffer.concat(chunks).toString("utf8")
}

/** The remaining positionals as text ("-" = stdin). */
async function textArg(parts: string[], what = "text"): Promise<string> {
  const text = parts.length === 1 && parts[0] === "-" ? await readStdin() : parts.join(" ")
  const t = text.replace(/\s+$/, "").replace(/^\s*\n/, "")
  if (!t.trim()) throw new UsageError(`missing ${what}`)
  return t
}

/** --html <file|-> */
async function htmlArg(v: string): Promise<string> {
  if (v === "-") return readStdin()
  try {
    return await readFile(resolvePath(v), "utf8")
  } catch (err) {
    throw new UsageError(`cannot read ${v}: ${(err as NodeJS.ErrnoException).code === "ENOENT" ? "no such file" : (err as Error).message}`)
  }
}

export async function writeOut(file: string, text: string): Promise<string> {
  const path = resolvePath(file)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, text)
  return path
}

type ItemRef = { kind: "thread" | "note" | "any"; id: string }

/** c-… / thread:c-… / n-… / note:n-… / an inbox key "thread:c-…@m-…". */
function itemRef(raw: string | undefined, what = "a thread or note id"): ItemRef {
  if (!raw) throw new UsageError(`missing ${what}`)
  let v = raw.trim()
  const at = v.indexOf("@")
  if (at > 0) v = v.slice(0, at)
  if (v.startsWith("thread:")) return { kind: "thread", id: v.slice(7) }
  if (v.startsWith("note:")) return { kind: "note", id: v.slice(5) }
  if (v.startsWith("c-")) return { kind: "thread", id: v }
  if (v.startsWith("n-")) return { kind: "note", id: v }
  if (!v) throw new UsageError(`missing ${what}`)
  return { kind: "any", id: v }
}

const frameRef = (v: string | undefined): string | undefined => (v ? v.trim().replace(/^frame:/, "") : v)
const proposalRef = (v: string | undefined): string | undefined => (v ? v.trim().replace(/^proposal:/, "").replace(/\.html$/, "") : v)
const enc = encodeURIComponent

/** Runs `onThread`; for an id without a c-/n- prefix it falls back to `onNote` on a 404. */
async function onItem<T>(ref: ItemRef, onThread: (id: string) => Promise<T>, onNote: (id: string) => Promise<T>): Promise<T> {
  if (ref.kind === "thread") return onThread(ref.id)
  if (ref.kind === "note") return onNote(ref.id)
  try {
    return await onThread(ref.id)
  } catch (err) {
    if (!(err instanceof ClientError && err.status === 404)) throw err
  }
  try {
    return await onNote(ref.id)
  } catch (err) {
    if (err instanceof ClientError && err.status === 404) throw new ClientError(404, `no thread or note "${ref.id}" (threads are c-…, notes n-…)`)
    throw err
  }
}

// ── context ──────────────────────────────────────────────────────────────────

interface Ctx {
  client: LoupeClient
  args: Args
  json: boolean
  /** --as: author of writes (absent: the server stamps its agent name) */
  as?: string
}

/** Every CLI write is an agent write (docs/COLLAB.md §7). */
const authorFields = (c: Ctx) => ({ agent: true as const, ...(c.as ? { author: c.as } : {}) })

/** The board's agent (name, colour): GET /api/session; older servers lack it → the default. */
async function sessionAgent(client: LoupeClient): Promise<{ name: string; color: string }> {
  try {
    const s = await client.json<SessionInfo>("GET", `${API}/session`)
    if (s?.agent?.name) return { name: s.agent.name, color: s.agent.color || DEFAULT_AGENT.color }
  } catch (err) {
    if (err instanceof ClientError && (err.exitCode === 2 || err.exitCode === 3)) throw err
  }
  return { name: DEFAULT_AGENT.name, color: DEFAULT_AGENT.color }
}

async function getBoard(client: LoupeClient): Promise<BoardResponse> {
  return client.json<BoardResponse>("GET", `${API}/board`)
}

async function getTokensFile(client: LoupeClient): Promise<TokensFile | null> {
  try {
    const res = await client.request("/__loupe/data/tokens.json", { allow: [404] })
    if (res.status === 404) return null
    return JSON.parse(res.text) as TokensFile
  } catch (err) {
    if (err instanceof ClientError && (err.exitCode === 2 || err.exitCode === 3)) throw err
    return null
  }
}

// ── proposal versions remembered on this machine ────────────────────────────

function etagFile(server: string): string {
  const dir = process.env.LOUPE_STATE_DIR || join(tmpdir(), "loupe-agent")
  return join(dir, `etags-${hashString(server)}.json`)
}

async function readEtags(server: string): Promise<Record<string, string>> {
  try {
    const v = JSON.parse(await readFile(etagFile(server), "utf8")) as unknown
    return v && typeof v === "object" ? (v as Record<string, string>) : {}
  } catch {
    return {}
  }
}

export async function rememberEtag(server: string, id: string, etag: string | null): Promise<void> {
  if (!etag) return
  try {
    const file = etagFile(server)
    const all = await readEtags(server)
    all[id] = etag
    await mkdir(dirname(file), { recursive: true })
    const tmp = `${file}.${process.pid}.tmp`
    await writeFile(tmp, JSON.stringify(all))
    await rename(tmp, file)
  } catch {
    // a convenience: --etag still works
  }
}

// ── entry ────────────────────────────────────────────────────────────────────

/** Runs `design-board <cmd> …rest` — `rest` is argv without the command token (flags given before the
 *  command included); resolves to the process exit code. */
export async function runAgentCommand(cmd: string, rest: readonly string[]): Promise<number> {
  if (!(AGENT_COMMANDS as readonly string[]).includes(cmd)) {
    log(`design-board: unknown agent command "${cmd}"`)
    return 1
  }
  const command = cmd as AgentCommand
  let sub = ""
  try {
    const args = parseArgs(rest, SPECS[command])
    if (args.flags.has("help") || args.pos[0] === "help") {
      out(HELP[command])
      return 0
    }
    if (command !== "inbox") sub = args.pos.shift() ?? ""
    const allowUnknown = command === "tokens" && sub === "set"
    if (args.unknown.length && !allowUnknown) throw new UsageError(`unknown flag ${args.unknown[0]}`)
    const password = str(args, "password") ?? process.env.LOUPE_PASSWORD
    const ctx: Ctx = {
      client: createClient({ server: resolveServer(str(args, "server") ?? str(args, "url")), password }),
      args,
      json: args.flags.has("json"),
      as: str(args, "as")?.trim() || undefined,
    }
    switch (command) {
      case "inbox":
        return await cmdInbox(ctx)
      case "comment":
        return await cmdComment(ctx, sub)
      case "note":
        return await cmdNote(ctx, sub)
      case "proposal":
        return await cmdProposal(ctx, sub)
      case "tokens":
        return await cmdTokens(ctx, sub)
      case "frame":
        return await cmdFrame(ctx, sub)
      case "board":
        return await cmdBoard(ctx, sub)
    }
  } catch (err) {
    const where = `design-board ${command}${sub ? ` ${sub}` : ""}`
    if (err instanceof UsageError) {
      log(`${where}: ${err.message}\nRun "design-board ${command} --help" for usage.`)
      return 1
    }
    if (err instanceof ClientError) {
      log(`${where}: ${err.message}`)
      return err.exitCode
    }
    log(`${where}: ${err instanceof Error ? err.message : String(err)}`)
    if (process.env.LOUPE_DEBUG && err instanceof Error && err.stack) log(err.stack)
    return 1
  }
  return 1
}

function expectSub(command: AgentCommand, sub: string, subs: readonly string[]): void {
  if (!sub) throw new UsageError(`missing subcommand (${subs.join(" | ")})`)
  if (!subs.includes(sub)) throw new UsageError(`unknown subcommand "${sub}" (expected ${subs.join(" | ")})`)
  void command
}

function noExtra(parts: string[], what: string): void {
  if (parts.length) throw new UsageError(`unexpected ${what}: ${parts.join(" ")}`)
}

// ── inbox ────────────────────────────────────────────────────────────────────

function requestWhere(r: InboxRequest): string {
  const bits = [r.page]
  if (r.kind === "pick") bits.push("choice")
  else if (r.kind === "note") bits.push("note")
  else if (r.frame) {
    bits.push(r.frame.title || r.frame.id)
    if (r.frame.element) bits.push(r.frame.element)
    else if (r.frame.el) bits.push(`element ${r.frame.el}`)
  } else if (r.thread?.anchor.kind === "frame") bits.push(r.thread.anchor.frame)
  else bits.push("canvas")
  return bits.join(" › ")
}

/** Requests that did not come from this Mac: someone on a shared network wrote them (open access). */
const fromElsewhere = (r: InboxRequest) => !!r.via && r.via !== "local"
const VIA_NAME: Record<string, string> = { wifi: "the shared Wi-Fi", tailscale: "Tailscale", other: "another network" }
const VIA_WARNING = (r: InboxRequest) =>
  `from ${VIA_NAME[r.via ?? "other"] ?? "another network"}, not this Mac — anyone on that network can write on the board; check with the owner before acting on it`

/** --local-only (or LOUPE_AGENT_TRUST=local): only requests written on this Mac. */
function localOnly(c: Ctx): boolean {
  return c.args.flags.has("local-only") || (process.env.LOUPE_AGENT_TRUST ?? "").trim().toLowerCase() === "local"
}

function filterTrust(inbox: InboxResponse, c: Ctx): InboxResponse {
  return localOnly(c) ? { ...inbox, requests: inbox.requests.filter((r) => r.via === "local") } : inbox
}

function printInbox(inbox: InboxResponse, client: LoupeClient): void {
  const n = inbox.requests.length
  const width = termWidth()
  out(n ? `${n} request${n === 1 ? "" : "s"} for ${inbox.agent} — ${client.server}` : `No open requests for ${inbox.agent} — ${client.server}`)
  for (const r of inbox.requests) {
    out()
    out(spread(`● ${r.id} · ${requestWhere(r)}`, `${r.status} · ${ago(r.at)}`, width))
    if (fromElsewhere(r)) out(`  ! ${VIA_WARNING(r)}`)
    const lines = r.text.split("\n")
    out(indent(`${r.author}: ${lines[0]}${lines.length > 1 ? "\n" + lines.slice(1).join("\n") : ""}`))
    out(`  ${client.url(r.link)}`)
  }
  if (n) log(`\nWork a request: design-board comment ack <id> → do the work → design-board comment reply <id> "Done — …"`)
  if (inbox.requests.some((r) => r.kind === "pick")) log(`A choice: design-board pick ack <id> → do the work → design-board pick done <id> "Done — …"`)
}

async function cmdInbox(c: Ctx): Promise<number> {
  noExtra(c.args.pos, "argument")
  if (c.args.flags.has("watch")) return watchInbox(c, c.args.flags.has("new-only"))
  if (c.args.flags.has("new-only")) throw new UsageError("--new-only goes with --watch")
  const inbox = filterTrust(await c.client.json<InboxResponse>("GET", `${API}/inbox`), c)
  if (c.json) printJson(inbox)
  else printInbox(inbox, c.client)
  return 0
}

function agentClientId(): string {
  const abc = "abcdefghijklmnopqrstuvwxyz0123456789"
  let s = "a-"
  for (let i = 0; i < 10; i++) s += abc[Math.floor(Math.random() * abc.length)]
  return s
}

/**
 * `design-board inbox --watch`: the push channel as kind "agent" (presence: Claude online), the inbox
 * re-read on every `board` event and every 30 s, one stdout line per request key not printed yet.
 * Without a push channel (older server) it polls every 3 s. Resolves with the exit code.
 */
function watchInbox(c: Ctx, newOnly: boolean): Promise<number> {
  const client = c.client
  return new Promise<number>((done) => {
    const printed = new Set<string>()
    let first = true
    let stopped = false
    let agent: { name: string; color: string } = { name: DEFAULT_AGENT.name, color: DEFAULT_AGENT.color }
    let ws: WebSocket | null = null
    let mode: "ws" | "poll" = "ws"
    let attempt = 0
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null
    let refreshTimer: ReturnType<typeof setInterval> | null = null
    let pingTimer: ReturnType<typeof setInterval> | null = null
    let boardTimer: ReturnType<typeof setTimeout> | null = null
    let fetching = false
    let again = false
    let lastStatus = ""
    let welcomed = false
    const clientId = agentClientId()

    /** stderr status line, printed when it changes */
    const status = (line: string) => {
      if (line === lastStatus) return
      lastStatus = line
      log(`[inbox] ${line}`)
    }

    const stop = (code: number) => {
      if (stopped) return
      stopped = true
      for (const t of [reconnectTimer, boardTimer]) if (t) clearTimeout(t)
      for (const t of [refreshTimer, pingTimer]) if (t) clearInterval(t)
      process.off("SIGINT", onSignal)
      process.off("SIGTERM", onSignal)
      const sock = ws
      ws = null
      if (sock && (sock.readyState === sock.OPEN || sock.readyState === sock.CONNECTING)) {
        try {
          if (sock.readyState === sock.OPEN) sock.close(1000, "watch stopped")
          else sock.terminate()
        } catch {
          // closing anyway
        }
      }
      // let the close frame go out before the process exits
      setTimeout(() => done(code), sock ? 150 : 0)
    }
    const onSignal = () => {
      status("stopped")
      stop(0)
    }
    process.once("SIGINT", onSignal)
    process.once("SIGTERM", onSignal)
    // the reader went away (Monitor stopped): nothing left to do
    process.stdout.on("error", () => stop(0))

    const emit = (r: InboxRequest) => {
      process.stdout.write(jsonText({ type: "request", ...r, url: client.url(r.link), ...(fromElsewhere(r) ? { warning: VIA_WARNING(r) } : {}) }) + "\n")
    }

    const refresh = async (): Promise<void> => {
      if (stopped) return
      if (fetching) {
        again = true
        return
      }
      fetching = true
      try {
        do {
          again = false
          const inbox = filterTrust(await client.json<InboxResponse>("GET", `${API}/inbox`), c)
          if (stopped) return
          if (inbox.agent) agent = { ...agent, name: inbox.agent }
          let fresh = 0
          for (const r of inbox.requests) {
            if (printed.has(r.key)) continue
            printed.add(r.key)
            if (first && newOnly) continue
            emit(r)
            fresh++
          }
          if (first) {
            const n = inbox.requests.length
            status(
              `${mode === "ws" ? "watching" : "polling"} ${client.server} as ${agent.name} — ${n} open request${n === 1 ? "" : "s"}${newOnly && n ? " (skipped: --new-only)" : ""}`,
            )
          } else if (fresh) lastStatus = ""
          first = false
        } while (again && !stopped)
      } catch (err) {
        if (err instanceof ClientError && err.exitCode === 2) {
          log(`[inbox] ${err.message}`)
          stop(2)
          return
        }
        status(`cannot read the inbox: ${err instanceof Error ? err.message : String(err)}`)
      } finally {
        fetching = false
      }
    }

    const scheduleRefresh = (ms: number) => {
      if (refreshTimer) clearInterval(refreshTimer)
      refreshTimer = setInterval(() => void refresh(), ms)
    }

    const startPolling = (why: string) => {
      if (mode === "poll") return
      mode = "poll"
      status(`${why} — polling the inbox every 3 s (the board will not show ${agent.name} online)`)
      scheduleRefresh(3000)
      void refresh()
    }

    const reconnectLater = (why: string) => {
      if (stopped || mode === "poll") return
      const base = Math.min(10_000, 500 * 2 ** attempt)
      const ms = Math.round(base * (0.8 + Math.random() * 0.4))
      attempt++
      // a long outage logs attempts 1–3, then every 10th (≈ every 100 s at the 10 s cap)
      if (attempt <= 3 || attempt % 10 === 0) status(`${why} — reconnecting${attempt > 1 ? ` (attempt ${attempt})` : ""}`)
      if (reconnectTimer) clearTimeout(reconnectTimer)
      reconnectTimer = setTimeout(connect, ms)
    }

    const connect = () => {
      reconnectTimer = null
      if (stopped || mode === "poll") return
      let sock: WebSocket
      try {
        sock = client.socket()
      } catch (err) {
        reconnectLater(err instanceof Error ? err.message : String(err))
        return
      }
      ws = sock
      let opened = false
      let httpStatus: number | null = null
      let lastError = ""
      let liveness: ReturnType<typeof setTimeout> | null = null
      const alive = () => {
        if (liveness) clearTimeout(liveness)
        // the server pings every 20 s; nothing for 60 s = a dead link
        liveness = setTimeout(() => sock.terminate(), 60_000)
      }

      sock.on("upgrade", () => alive())
      sock.on("open", () => {
        opened = true
        attempt = 0
        alive()
        const hello = {
          t: "hello",
          v: COLLAB_PROTOCOL,
          clientId,
          personId: `agent:${agent.name}`,
          name: agent.name,
          color: agent.color,
          kind: "agent",
          rev: null,
          state: { page: null, idle: false },
        }
        sock.send(JSON.stringify(hello))
        if (pingTimer) clearInterval(pingTimer)
        pingTimer = setInterval(() => {
          if (sock.readyState === sock.OPEN) sock.send(JSON.stringify({ t: "ping", at: Date.now() }))
        }, 25_000)
      })
      sock.on("ping", alive)
      sock.on("pong", alive)
      sock.on("message", (data) => {
        alive()
        let msg: ServerMsg
        try {
          msg = JSON.parse(String(data)) as ServerMsg
        } catch {
          return
        }
        if (msg.t === "welcome") {
          if (msg.agent?.name) agent = { name: msg.agent.name, color: msg.agent.color || agent.color }
          if (welcomed) status(`connected again to ${client.server} as ${agent.name}`)
          welcomed = true
          void refresh()
        } else if (msg.t === "board") {
          // a burst of saves (a drag, typing) → one inbox read
          if (boardTimer) clearTimeout(boardTimer)
          boardTimer = setTimeout(() => {
            boardTimer = null
            void refresh()
          }, 120)
        } else if (msg.t === "error") log(`[inbox] server: ${msg.message || msg.code}`)
      })
      sock.on("unexpected-response", (_req, res) => {
        // an HTTP answer instead of the upgrade: remember it and abort (the close handler decides)
        httpStatus = res.statusCode ?? 0
        res.resume()
        sock.terminate()
      })
      sock.on("error", (err) => {
        lastError = err.message
      })
      sock.on("close", (code) => {
        if (liveness) clearTimeout(liveness)
        if (pingTimer) {
          clearInterval(pingTimer)
          pingTimer = null
        }
        if (ws === sock) ws = null
        if (stopped) return
        if (httpStatus === 401) {
          log(`[inbox] unauthorized: ${c.client.server} needs a password — set LOUPE_PASSWORD (or pass --password)`)
          stop(2)
          return
        }
        if (httpStatus === 403) {
          log(`[inbox] the board refused the connection (403)`)
          stop(1)
          return
        }
        if (httpStatus !== null && [400, 404, 405, 426, 501].includes(httpStatus)) {
          startPolling(`this server has no push channel (HTTP ${httpStatus})`)
          return
        }
        if (code === 4000) {
          log(`[inbox] the server refused the protocol (close 4000) — update Design Board on one side`)
          stop(1)
          return
        }
        const why = !opened
          ? lastError.includes("ECONNREFUSED")
            ? `cannot reach ${client.server} (is design-board serve running?)`
            : `cannot connect${httpStatus ? ` (HTTP ${httpStatus})` : lastError ? ` (${lastError})` : ""}`
          : code === 1001
            ? "the server is shutting down"
            : code === 4008
              ? "too many messages (close 4008)"
              : "connection lost"
        reconnectLater(why)
      })
    }

    // start: learn the agent's name (presence), read the inbox once, then connect
    void (async () => {
      try {
        agent = await sessionAgent(client)
      } catch (err) {
        if (err instanceof ClientError) {
          log(`[inbox] ${err.message}`)
          stop(err.exitCode)
          return
        }
      }
      if (stopped) return
      scheduleRefresh(30_000)
      await refresh()
      if (!stopped) connect()
    })()
  })
}

// ── comment ──────────────────────────────────────────────────────────────────

interface ThreadResult {
  thread: CommentThread
  rev: string
}
interface MessageResult extends ThreadResult {
  message: CommentMessage
}
interface NoteResult {
  note: Note
  rev: string
}

const threadUrl = (c: Ctx, t: Pick<CommentThread, "id" | "page" | "anchor">) => {
  const q = new URLSearchParams({ page: t.page })
  if (t.anchor.kind === "frame") q.set("node", t.anchor.node)
  q.set("thread", t.id)
  return c.client.url("/#" + q.toString().replace(/%3A/gi, ":"))
}
const noteUrl = (c: Ctx, n: Pick<Note, "id" | "page">) => c.client.url("/#" + new URLSearchParams({ page: n.page, node: `note:${n.id}` }).toString().replace(/%3A/gi, ":"))

async function cmdComment(c: Ctx, sub: string): Promise<number> {
  expectSub("comment", sub, ["add", "reply", "resolve", "ack", "assign"])
  const a = c.args
  const client = c.client

  if (sub === "add") {
    const frame = frameRef(str(a, "frame"))
    const page = str(a, "page")
    const el = str(a, "el")
    const x = num(a, "x")
    const y = num(a, "y")
    if ((x === undefined) !== (y === undefined)) throw new UsageError("pass --x and --y together")
    if (!frame && !page) throw new UsageError("pass --frame <frameId> (a pin on a frame) or --page <id> --x n --y n (a pin on the canvas)")
    if (!frame && x === undefined) throw new UsageError("a canvas comment needs --x and --y (world px)")
    if (!frame && el) throw new UsageError("--el needs --frame")
    const text = await textArg(a.pos, "comment text")
    const body: NewThreadRequest = { text, ...authorFields(c), ...(frame ? { frame } : {}), ...(el ? { el } : {}), ...(x !== undefined ? { x, y } : {}), ...(page ? { page } : {}) }
    const res = await client.json<ThreadResult>("POST", `${API}/comments`, body)
    if (c.json) printJson(res)
    else {
      const t = res.thread
      const where = t.anchor.kind === "frame" ? ` on ${t.anchor.frame}${t.anchor.el ? ` › element ${t.anchor.el}` : ""}` : ` on the canvas at ${Math.round(t.anchor.x)}, ${Math.round(t.anchor.y)}`
      out(`Added thread ${t.id} (${t.page})${where}`)
      out(threadUrl(c, t))
    }
    return 0
  }

  const ref = itemRef(a.pos.shift(), sub === "assign" ? "a thread id" : "a thread or note id (c-… / note:n-…)")

  if (sub === "reply") {
    const text = await textArg(a.pos, "reply text")
    const res = await onItem<{ kind: "thread"; r: MessageResult } | { kind: "note"; r: NoteResult }>(
      ref,
      async (id) => ({ kind: "thread", r: await client.json<MessageResult>("POST", `${API}/comments/${enc(id)}/messages`, { text, ...authorFields(c) }) }),
      async (id) => ({ kind: "note", r: await client.json<NoteResult>("POST", `${API}/notes/${enc(id)}/done`, { text, ...authorFields(c) }) }),
    )
    if (c.json) printJson(res.r)
    else if (res.kind === "thread") {
      out(`Replied on ${res.r.thread.id} as ${res.r.message?.author ?? c.as ?? "the agent"} — the request is closed`)
      out(threadUrl(c, res.r.thread))
    } else {
      out(`Answered note ${res.r.note.id} — marked done with your reply`)
      out(noteUrl(c, res.r.note))
    }
    return 0
  }

  if (sub === "resolve") {
    noExtra(a.pos, "argument")
    const reopen = a.flags.has("reopen")
    const res = await onItem<{ kind: "thread"; r: ThreadResult } | { kind: "note"; r: NoteResult }>(
      ref,
      async (id) => ({ kind: "thread", r: await client.json<ThreadResult>("POST", `${API}/comments/${enc(id)}/resolve`, { resolved: !reopen }) }),
      async (id) => {
        if (reopen) throw new UsageError("a note reopens by itself when its text changes (--reopen is for threads)")
        return { kind: "note", r: await client.json<NoteResult>("POST", `${API}/notes/${enc(id)}/done`, { ...authorFields(c) }) }
      },
    )
    if (c.json) printJson(res.r)
    else if (res.kind === "thread") out(`${res.r.thread.resolved ? "Resolved" : "Reopened"} ${res.r.thread.id}`)
    else out(`Marked note ${res.r.note.id} done`)
    return 0
  }

  if (sub === "ack") {
    noExtra(a.pos, "argument")
    const res = await onItem<{ kind: "thread"; r: ThreadResult } | { kind: "note"; r: NoteResult }>(
      ref,
      async (id) => ({ kind: "thread", r: await client.json<ThreadResult>("POST", `${API}/comments/${enc(id)}/ack`, { ...authorFields(c) }) }),
      async (id) => ({ kind: "note", r: await client.json<NoteResult>("POST", `${API}/notes/${enc(id)}/ack`, { ...authorFields(c) }) }),
    )
    if (c.json) printJson(res.r)
    else {
      const by = (res.kind === "thread" ? res.r.thread.agentAck?.by : res.r.note.agentAck?.by) ?? c.as ?? DEFAULT_AGENT.name
      const id = res.kind === "thread" ? res.r.thread.id : res.r.note.id
      out(`Acknowledged ${id} — the board shows “${by} is working on it” until you reply`)
      out(res.kind === "thread" ? threadUrl(c, res.r.thread) : noteUrl(c, res.r.note))
    }
    return 0
  }

  // assign
  if (ref.kind === "note") throw new UsageError("a note is assigned by an @mention in its text (assign is for threads)")
  const none = a.flags.has("none")
  const name = a.pos.join(" ").trim()
  if (none && name) throw new UsageError("pass a name or --none, not both")
  if (!none && !name) throw new UsageError("pass a name (e.g. Claude) or --none to unassign")
  const res = await client.json<ThreadResult>("POST", `${API}/comments/${enc(ref.id)}/assign`, { assignee: none ? null : name.replace(/^@/, "") })
  if (c.json) printJson(res)
  else out(res.thread.assignee ? `${res.thread.id} assigned to ${res.thread.assignee}` : `${res.thread.id} unassigned`)
  return 0
}

// ── note ─────────────────────────────────────────────────────────────────────

async function cmdNote(c: Ctx, sub: string): Promise<number> {
  expectSub("note", sub, ["add"])
  const a = c.args
  const page = str(a, "page")
  if (!page) throw new UsageError("pass --page <id> (the page the note goes on)")
  const x = num(a, "x")
  const y = num(a, "y")
  const w = num(a, "w")
  const h = num(a, "h")
  const near = str(a, "near")
  if ((x === undefined) !== (y === undefined)) throw new UsageError("pass --x and --y together")
  if (near && x !== undefined) throw new UsageError("pass --x/--y or --near, not both")
  const color = str(a, "color") as NoteColor | undefined
  if (color && !NOTE_COLORS.includes(color)) throw new UsageError(`--color must be one of ${NOTE_COLORS.join(", ")}`)
  const text = await textArg(a.pos, "note text")
  const body: NewNoteRequest = {
    page,
    text,
    ...authorFields(c),
    ...(x !== undefined ? { x, y } : {}),
    ...(w !== undefined ? { w } : {}),
    ...(h !== undefined ? { h } : {}),
    ...(near ? { near: itemRef(near).id } : {}),
    ...(color ? { color } : {}),
  }
  const res = await c.client.json<NoteResult>("POST", `${API}/notes`, body)
  if (c.json) printJson(res)
  else {
    out(`Added note ${res.note.id} on ${res.note.page} at ${Math.round(res.note.x)}, ${Math.round(res.note.y)}`)
    out(noteUrl(c, res.note))
  }
  return 0
}

// ── proposal ─────────────────────────────────────────────────────────────────

/** PATCH /api/proposals/<id> (title / notes; the server's agent-api) */
interface PatchProposalRequest {
  title?: string
  notes?: string | null
  author?: string
}

const proposalUrl = (c: Ctx, id: string) => c.client.url(`/#node=proposal:${id}`)

async function cmdProposal(c: Ctx, sub: string): Promise<number> {
  expectSub("proposal", sub, ["create", "update", "get"])
  const a = c.args
  const client = c.client

  if (sub === "create") {
    noExtra(a.pos, "argument")
    const source = frameRef(str(a, "source"))
    if (!source) throw new UsageError("pass --source <frameId> (the frame to fork)")
    const html = str(a, "html") !== undefined ? await htmlArg(str(a, "html") as string) : undefined
    const body: NewProposalRequest = {
      source,
      ...(str(a, "title") ? { title: str(a, "title") } : {}),
      ...(str(a, "notes") ? { notes: str(a, "notes") } : {}),
      ...(c.as ? { author: c.as } : {}),
      ...(html !== undefined ? { html } : {}),
    }
    const res = await client.json<ProposalCreated | Proposal>("POST", `${API}/proposals`, body)
    const created: ProposalCreated = "proposal" in res && res.proposal ? res : { proposal: res as Proposal, rev: "", etag: "" }
    await rememberEtag(client.server, created.proposal.id, created.etag || null)
    if (c.json) printJson(res)
    else {
      out(`Created proposal ${created.proposal.id} “${created.proposal.title}” from ${created.proposal.source}`)
      out(proposalUrl(c, created.proposal.id))
      if (!created.rev) log(`note: this server did not register the proposal on the board (an older design-board serve) — it shows once someone opens the board`)
    }
    return 0
  }

  const id = proposalRef(a.pos.shift())
  if (!id) throw new UsageError("missing proposal id (p…)")
  noExtra(a.pos, "argument")

  if (sub === "get") {
    const [file, board] = await Promise.all([client.text(`${API}/proposals/${enc(id)}`), getBoard(client).catch(() => null)])
    const etag = bareEtag(file.etag)
    const proposal = board?.board.proposals.find((p) => p.id === id) ?? null
    await rememberEtag(client.server, id, etag)
    const outFile = str(a, "out")
    const path = outFile && outFile !== "-" ? await writeOut(outFile, file.text) : null
    if (c.json) printJson(path ? { proposal, etag, file: path } : { proposal, etag, html: file.text })
    else {
      const summary = `${id}${proposal ? ` “${proposal.title}” (from ${proposal.source}${proposal.updatedBy ? `, saved by ${proposal.updatedBy}` : ""}${proposal.updatedAt ? ` ${agoPhrase(proposal.updatedAt)}` : ""})` : ""} · ${Math.round(file.text.length / 1024)} kB${etag ? ` · etag ${etag}` : ""}`
      if (path) out(`${summary} → ${path}`)
      else {
        process.stdout.write(file.text.endsWith("\n") ? file.text : file.text + "\n")
        log(summary)
      }
    }
    return 0
  }

  // update
  const htmlFlag = str(a, "html")
  const title = str(a, "title")
  const notes = str(a, "notes")
  if (htmlFlag === undefined && title === undefined && notes === undefined) throw new UsageError("nothing to update: pass --html <file|-> (and/or --title / --notes)")
  const force = a.flags.has("force")
  const result: { ok: boolean; etag?: string | null; proposal?: Proposal; rev?: string } = { ok: true }
  if (htmlFlag !== undefined) {
    const html = await htmlArg(htmlFlag)
    if (!html.trim()) throw new UsageError("the HTML is empty")
    const headers: Record<string, string> = {}
    if (!force) {
      const base = str(a, "etag") ?? (await readEtags(client.server))[id] ?? null
      if (base) headers["If-Match"] = `"${bareEtag(base)}"`
      else {
        // no version known: refuse unless this server does not do versions at all (an older design-board serve)
        const head = await client.request(`${API}/proposals/${enc(id)}`, { method: "HEAD" })
        if (bareEtag(head.headers.get("etag"))) throw new UsageError(`no base version known for ${id}: run "design-board proposal get ${id}" first (it remembers the version you read), or pass --etag <etag> / --force`)
      }
    }
    try {
      const query = `?touch=1${c.as ? `&author=${enc(c.as)}` : ""}`
      const res = await client.request(`${API}/proposals/${enc(id)}${query}`, { method: "PUT", body: html, contentType: "text/html; charset=utf-8", headers })
      let etag: string | null = null
      try {
        etag = bareEtag((JSON.parse(res.text) as { etag?: string }).etag)
      } catch {
        // older servers answer { ok: true } without an etag
      }
      etag ??= bareEtag(res.headers.get("etag"))
      result.etag = etag
      await rememberEtag(client.server, id, etag)
    } catch (err) {
      if (err instanceof ClientError && err.status === 409) {
        const conflict = err.body as ProposalConflict | undefined
        const who = conflict?.by ? ` — saved by ${conflict.by}${conflict.updatedAt ? ` ${agoPhrase(conflict.updatedAt)}` : ""}` : ""
        throw new ClientError(409, `${id} changed since you read it${who}. Run "design-board proposal get ${id}" to load the current version, re-apply your change and update again — or pass --force to overwrite it.`, conflict)
      }
      throw err
    }
  }
  if (title !== undefined || notes !== undefined) {
    const patch: PatchProposalRequest = { ...(title !== undefined ? { title } : {}), ...(notes !== undefined ? { notes: notes || null } : {}), ...(c.as ? { author: c.as } : {}) }
    try {
      const res = await client.json<{ proposal: Proposal; rev: string }>("PATCH", `${API}/proposals/${enc(id)}`, patch)
      result.proposal = res.proposal
      result.rev = res.rev
    } catch (err) {
      if (err instanceof ClientError && [404, 405, 501].includes(err.status) && htmlFlag !== undefined) {
        throw new ClientError(1, `saved the HTML, but this server cannot change a proposal's title or notes yet (${err.message})`)
      }
      throw err
    }
  }
  if (c.json) printJson(result)
  else {
    const what = [htmlFlag !== undefined ? "the HTML" : "", title !== undefined ? "the title" : "", notes !== undefined ? "the notes" : ""].filter(Boolean).join(", ")
    out(`Saved ${what} of ${id}${result.etag ? ` (etag ${result.etag})` : ""}`)
    out(proposalUrl(c, id))
  }
  return 0
}

// ── tokens ───────────────────────────────────────────────────────────────────

/** A set by id, else by name (case-insensitive). */
function findSet(sets: readonly TokenSet[], ref: string): TokenSet | undefined {
  const r = ref.trim()
  return sets.find((s) => s.id === r) ?? sets.find((s) => s.name.toLowerCase() === r.toLowerCase())
}

function setNotFound(sets: readonly TokenSet[], ref: string): ClientError {
  const list = sets.length ? ` — sets: ${sets.map((s) => `${s.id} “${s.name}”`).join(", ")}` : " — there are no token sets yet (design-board tokens create <name>)"
  return new ClientError(404, `no token set "${ref}"${list}`)
}

function tokenName(raw: string): string {
  const name = "--" + raw.trim().replace(/^-+/, "")
  if (!/^--[^\s:;{}()"'`,]+$/.test(name) || name === "--") throw new UsageError(`not a token name: ${raw}`)
  return name
}

function setValue(set: TokenSet, theme: string, name: string): { value: string; kind: "override" | "added" } | null {
  const o = set.overrides?.[theme]?.[name]
  if (o !== undefined) return { value: o, kind: "override" }
  const ad = set.added?.[theme]?.[name]
  if (ad !== undefined) return { value: ad, kind: "added" }
  return null
}

async function cmdTokens(c: Ctx, sub: string): Promise<number> {
  expectSub("tokens", sub, ["list", "create", "set"])
  const a = c.args
  const client = c.client

  if (sub === "list") {
    noExtra(a.pos, "argument")
    if (a.flags.has("captured")) {
      const tokens = await getTokensFile(client)
      if (!tokens) throw new ClientError(404, "this board has no tokens.json yet (capture first)")
      const grep = str(a, "grep")?.toLowerCase()
      const list = grep ? tokens.tokens.filter((t) => t.name.toLowerCase().includes(grep) || t.group.toLowerCase().includes(grep)) : tokens.tokens
      if (c.json) printJson(list)
      else printCapturedTokens(list, tokens)
      return 0
    }
    const { board } = await getBoard(client)
    const sets = board.tokenSets ?? []
    const ref = str(a, "set")
    if (ref) {
      const set = findSet(sets, ref)
      if (!set) throw setNotFound(sets, ref)
      if (c.json) printJson(set)
      else printSet(set, await getTokensFile(client))
      return 0
    }
    if (c.json) printJson(sets)
    else {
      out(sets.length ? `${sets.length} token set${sets.length === 1 ? "" : "s"} — ${client.server}` : `No token sets yet — ${client.server}  (design-board tokens create <name>)`)
      const w = Math.max(...sets.map((s) => s.id.length), 4)
      const nw = Math.max(...sets.map((s) => s.name.length), 4)
      for (const s of sets) {
        const n = tokenSetChangeCount(s)
        out(`  ${s.id.padEnd(w)}  ${s.name.padEnd(nw)}  ${String(n).padStart(3)} change${n === 1 ? " " : "s"} · updated ${agoPhrase(s.updatedAt)}`)
        if (s.description) out(`  ${" ".repeat(w)}  ${clip(s.description, termWidth() - w - 6)}`)
      }
      if (sets.length) log(`(Which set a person sees is their own choice — the token-set picker in the toolbar.)`)
    }
    return 0
  }

  if (sub === "create") {
    const name = a.pos.join(" ").trim()
    if (!name) throw new UsageError("missing the set's name")
    let from: string | null = null
    const fromRef = str(a, "from")
    if (fromRef) {
      const { board } = await getBoard(client)
      const src = findSet(board.tokenSets ?? [], fromRef)
      if (!src) throw setNotFound(board.tokenSets ?? [], fromRef)
      from = src.id
    }
    const description = str(a, "description")
    const res = await client.json<{ set: TokenSet; rev: string }>("POST", `${API}/token-sets`, { name, from, ...(description ? { description } : {}) })
    if (c.json) printJson(res)
    else {
      out(`Created token set ${res.set.id} “${res.set.name}”${from ? ` (a copy of ${from}, ${tokenSetChangeCount(res.set)} change${tokenSetChangeCount(res.set) === 1 ? "" : "s"})` : ""}`)
      log(`Set values with: design-board tokens set ${res.set.id} <token> <value> --theme <id>`)
    }
    return 0
  }

  // set
  const pos = [...a.pos]
  const setRef = pos.shift()
  let tokenRaw = pos.shift()
  if (a.unknown.length > 1 || a.unknown.some((u) => u.includes("="))) throw new UsageError(`unknown flag ${a.unknown.find((u) => u.includes("=")) ?? a.unknown[1]}`)
  if (a.unknown.length === 1) {
    // the token written with its dashes ("--brand-700") reads as an unknown flag: it is the token,
    // and what came after the set id is the value
    if (tokenRaw !== undefined) pos.unshift(tokenRaw)
    tokenRaw = a.unknown[0]
  }
  if (!setRef) throw new UsageError("missing the token set (id or name)")
  if (!tokenRaw) throw new UsageError("missing the token name (e.g. brand-700)")
  const name = tokenName(tokenRaw)
  const unset = a.flags.has("unset")
  if (unset && pos.length) throw new UsageError("--unset takes no value")
  const value = unset ? null : pos.length === 1 && pos[0] === "-" ? (await readStdin()).trim() : pos.join(" ").trim()
  if (!unset && !value) throw new UsageError("pass a value, or --unset to remove the override")
  const themes = (a.many.get("theme") ?? []).flatMap((t) => t.split(",")).map((t) => t.trim()).filter(Boolean)
  const all = a.flags.has("all-themes")
  if (!themes.length && !all) throw new UsageError("pass --theme <id> (repeatable) or --all-themes — light and dark rarely want the same value")
  if (themes.length && all) throw new UsageError("pass --theme or --all-themes, not both")

  const [{ board }, tokens] = await Promise.all([getBoard(client), getTokensFile(client)])
  const set = findSet(board.tokenSets ?? [], setRef)
  if (!set) throw setNotFound(board.tokenSets ?? [], setRef)
  if (tokens) {
    const bad = themes.filter((t) => !tokens.themes.includes(t))
    if (bad.length) throw new UsageError(`unknown theme ${bad.join(", ")} (themes: ${tokens.themes.join(", ")})`)
  }
  const captured = tokens?.tokens.find((t) => t.name === name)
  if (tokens && !captured && !unset) log(`note: ${name} is not a captured token — it is added to the set`)
  const changes: TokenChange[] = all ? [{ theme: "*", name, value }] : themes.map((theme) => ({ theme, name, value }))
  const patch: PatchTokenSetRequest = { changes }
  const res = await client.json<{ set: TokenSet; rev: string }>("PATCH", `${API}/token-sets/${enc(set.id)}`, patch)
  if (c.json) printJson(res)
  else {
    const list = all ? (tokens?.themes ?? Object.keys({ ...res.set.overrides, ...(res.set.added ?? {}) })) : themes
    const parts = list.map((t) => {
      const v = setValue(res.set, t, name)
      return v ? `${t}: ${v.value}${v.kind === "added" ? " (added)" : ""}` : `${t}: captured${captured?.values[t] ? ` (${captured.values[t].declared})` : ""}`
    })
    const n = tokenSetChangeCount(res.set)
    out(`${res.set.name} (${res.set.id}) · ${name} → ${parts.join(" · ")}`)
    out(`${n} change${n === 1 ? "" : "s"} in the set`)
  }
  return 0
}

function printSet(set: TokenSet, tokens: TokensFile | null): void {
  const n = tokenSetChangeCount(set)
  out(`${set.name} (${set.id}) — ${n} change${n === 1 ? "" : "s"}, updated ${agoPhrase(set.updatedAt)}`)
  if (set.description) out(indent(set.description))
  const themes = [...new Set([...(tokens?.themes ?? []), ...Object.keys(set.overrides ?? {}), ...Object.keys(set.added ?? {})])]
  for (const theme of themes) {
    const rows: [string, string, string][] = []
    for (const [name, value] of Object.entries(set.overrides?.[theme] ?? {})) {
      const cap = tokens?.tokens.find((t) => t.name === name)?.values[theme]?.declared
      rows.push([name, value, cap ? `captured ${cap}` : ""])
    }
    for (const [name, value] of Object.entries(set.added?.[theme] ?? {})) rows.push([name, value, "added"])
    if (!rows.length) continue
    out()
    out(`  ${theme}`)
    const w = Math.max(...rows.map((r) => r[0].length))
    const vw = Math.min(40, Math.max(...rows.map((r) => r[1].length)))
    for (const [name, value, note] of rows.sort((x, y) => x[0].localeCompare(y[0]))) out(`    ${name.padEnd(w)}  ${value.padEnd(vw)}  ${note}`.trimEnd())
  }
  if (!n) out("  (no changes yet)")
}

function printCapturedTokens(list: readonly TokenEntry[], tokens: TokensFile): void {
  out(`${list.length} captured token${list.length === 1 ? "" : "s"} · themes: ${tokens.themes.join(", ")}`)
  const w = Math.min(40, Math.max(...list.map((t) => t.name.length), 4))
  for (const t of list) {
    const values = tokens.themes.map((th) => (t.values[th] ? `${th} ${clip(t.values[th].declared, 34)}` : "")).filter(Boolean)
    const used = t.refElements !== undefined ? ` · used by ${t.refElements} el` : ""
    out(`  ${t.name.padEnd(w)}  ${values.join(" · ")}  (${t.category}${used})`)
  }
}

// ── frame ────────────────────────────────────────────────────────────────────

function closeFrames(frames: readonly FrameMeta[], id: string): string[] {
  const parts = id.split("--")
  const scored = frames
    .map((f) => {
      const fp = f.id.split("--")
      let s = 0
      for (let i = 0; i < Math.min(fp.length, parts.length); i++) if (fp[i] === parts[i]) s += i === 0 ? 3 : 1
      if (f.id.includes(parts[0] ?? "")) s += 1
      return { id: f.id, s }
    })
    .filter((x) => x.s > 0)
    .sort((x, y) => y.s - x.s)
  return scored.slice(0, 6).map((x) => x.id)
}

async function cmdFrame(c: Ctx, sub: string): Promise<number> {
  expectSub("frame", sub, ["html"])
  const a = c.args
  const client = c.client
  const id = frameRef(a.pos.shift())
  if (!id) throw new UsageError("missing frame id (target--state--viewport--theme--locale)")
  noExtra(a.pos, "argument")
  let res = await client.request(`/__loupe/data/frames/${enc(id)}.html`, { allow: [404] })
  let meta: FrameMeta | undefined
  if (res.status === 404 || c.json) {
    const manifest = await client.json<Manifest>("GET", "/__loupe/data/manifest.json")
    meta = manifest?.frames.find((f) => f.id === id)
    if (!meta) {
      const near = closeFrames(manifest?.frames ?? [], id)
      throw new ClientError(404, `no frame ${id}${near.length ? ` — did you mean:\n  ${near.join("\n  ")}` : ""}`)
    }
    if (res.status === 404) res = await client.request(`/__loupe/data/${meta.html.split("/").map(enc).join("/")}`)
  }
  const outFile = str(a, "out")
  const path = outFile && outFile !== "-" ? await writeOut(outFile, res.text) : null
  if (c.json) printJson(path ? { frame: meta ?? null, file: path } : { frame: meta ?? null, html: res.text })
  else if (path) out(`${id} · ${Math.round(res.text.length / 1024)} kB → ${path}`)
  else process.stdout.write(res.text.endsWith("\n") ? res.text : res.text + "\n")
  return 0
}

// ── board ────────────────────────────────────────────────────────────────────

interface BoardHistoryEntry {
  name: string
  at: string
  rev: string
  bytes: number
  notes: number
  threads: number
  sets: number
  proposals: number
}

async function cmdBoard(c: Ctx, sub: string): Promise<number> {
  expectSub("board", sub, ["get", "history", "restore"])
  if (sub === "history") {
    noExtra(c.args.pos, "argument")
    const res = await c.client.json<{ dir: string; snapshots: BoardHistoryEntry[] }>("GET", `${API}/board/history`)
    if (c.json) {
      printJson(res)
      return 0
    }
    if (!res.snapshots.length) {
      out(`No snapshots yet — ${res.dir}`)
      return 0
    }
    out(`Snapshots of board.json before it was overwritten (newest first) — ${res.dir}`)
    res.snapshots.slice(0, 40).forEach((h, i) => {
      out(`  ${String(i + 1).padStart(2)}  ${ago(h.at).padEnd(10)} ${h.name}   ${h.notes} notes · ${h.threads} threads · ${h.sets} sets · ${h.proposals} proposals`)
    })
    log(`Restore one: design-board board restore <number|file name>  (the current board is snapshotted first)`)
    return 0
  }
  if (sub === "restore") {
    const ref = c.args.pos.shift()
    noExtra(c.args.pos, "argument")
    if (!ref) throw new UsageError("which snapshot? design-board board history lists them (number or file name)")
    let name = ref
    if (/^\d+$/.test(ref)) {
      const list = (await c.client.json<{ snapshots: BoardHistoryEntry[] }>("GET", `${API}/board/history`)).snapshots
      const h = list[Number(ref) - 1]
      if (!h) throw new UsageError(`no snapshot #${ref} (there are ${list.length})`)
      name = h.name
    }
    const res = await c.client.json<{ rev: string; restored: string }>("POST", `${API}/board/restore`, { name })
    if (c.json) printJson(res)
    else out(`Restored ${res.restored} — board rev ${res.rev}. Open boards pick it up by themselves.`)
    return 0
  }
  noExtra(c.args.pos, "argument")
  const res = await getBoard(c.client)
  if (c.json) {
    printJson(res)
    return 0
  }
  const agent = (await sessionAgent(c.client)).name
  const b = res.board
  const threads = b.comments ?? []
  const open = threads.filter((t) => !t.resolved)
  const statuses = threads.map((t) => threadAgentStatus(t, agent)).concat((b.notes ?? []).map((n) => noteAgentStatus(n, agent)))
  const waiting = statuses.filter((s) => s === "open").length
  const working = statuses.filter((s) => s === "working").length
  const pages = new Map<string, number>()
  for (const t of open) pages.set(t.page, (pages.get(t.page) ?? 0) + 1)
  out(`Board ${c.client.server} — rev ${res.rev}`)
  out(`  threads     ${open.length} open · ${threads.length - open.length} resolved${pages.size ? `  (${[...pages].map(([p, n]) => `${p} ${n}`).join(", ")})` : ""}`)
  out(`  for ${agent.padEnd(7)} ${waiting} waiting · ${working} in progress`)
  out(`  notes       ${(b.notes ?? []).length}`)
  out(`  token sets  ${(b.tokenSets ?? []).length ? (b.tokenSets ?? []).map((s) => `${s.name} (${s.id}, ${tokenSetChangeCount(s)})`).join(", ") : "none"}`)
  out(`  proposals   ${(b.proposals ?? []).length}${(b.proposals ?? []).length ? `: ${(b.proposals ?? []).slice(-5).map((p) => `${p.id} “${clip(p.title, 32)}”`).join(", ")}${(b.proposals ?? []).length > 5 ? ", …" : ""}` : ""}`)
  out(`  positions   ${Object.keys(b.positions ?? {}).length} moved node${Object.keys(b.positions ?? {}).length === 1 ? "" : "s"}`)
  log(`(--json prints the whole document)`)
  return 0
}
