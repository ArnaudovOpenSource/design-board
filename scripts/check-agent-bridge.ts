/**
 * End-to-end assertions for the agent bridge (docs/COLLAB.md §7): a tiny synthetic data root in a temp
 * dir, `design-board serve` in-process (with a password), and the real CLI as child processes — inbox, the
 * --watch NDJSON stream, ack / reply / resolve / assign, notes, proposals (etag + 409), token sets,
 * frame html, board get, and every exit code.
 *   pnpm exec tsx scripts/check-agent-bridge.ts [--port 4443]
 * Writes nothing outside its temp dir; the port must be free.
 */
import assert from "node:assert/strict"
import { execFile, spawn } from "node:child_process"
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { loadConfig } from "../src/cli/config"
import { startServer } from "../src/server/index"
import type { BoardResponse, InboxResponse } from "../src/shared/types"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const BIN = join(ROOT, "bin/design-board.mjs")
const portArg = process.argv.indexOf("--port")
const PORT = portArg > 0 ? Number(process.argv[portArg + 1]) : 4443
const SERVER = `http://127.0.0.1:${PORT}`
const PW = "check-agent-bridge"
const FRAME = "home--default--desktop--light--en"
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

let passed = 0
const ok = (what: string) => {
  passed++
  console.log(`  ✓ ${what}`)
}

const dir = await mkdtemp(join(tmpdir(), "loupe-agent-check-"))
const env: NodeJS.ProcessEnv = { ...process.env, LOUPE_SERVER: SERVER, LOUPE_PASSWORD: PW, LOUPE_STATE_DIR: join(dir, "state"), LOUPE_SESSION_KEY_FILE: join(dir, "session.key") }
delete env.LOUPE_URL

interface Run {
  code: number
  out: string
  err: string
}
function loupe(args: string[], opts: { env?: NodeJS.ProcessEnv; input?: string } = {}): Promise<Run> {
  return new Promise((done) => {
    const child = execFile(process.execPath, [BIN, ...args], { env: opts.env ?? env, cwd: ROOT, maxBuffer: 32 * 1024 * 1024 }, (err, out, errOut) => {
      done({ code: err ? (typeof err.code === "number" ? err.code : 1) : 0, out: String(out), err: String(errOut) })
    })
    if (opts.input !== undefined) child.stdin?.end(opts.input)
    else child.stdin?.end()
  })
}
const json = <T>(r: Run): T => JSON.parse(r.out) as T

async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(SERVER + path, { method, headers: { "X-Loupe-Password": PW, ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined })
  return (await res.json()) as T
}

// ── a synthetic data root: one page, one frame, two tokens ──
const data = join(dir, "data")
await mkdir(join(data, "frames"), { recursive: true })
const html = `<!doctype html><html data-loupe-frame="${FRAME}" data-loupe-vh="900"><head><title>Home</title></head><body><button data-loupe-id="1">Save</button></body></html>`
await writeFile(join(data, "frames", `${FRAME}.html`), html)
await writeFile(
  join(data, "manifest.json"),
  JSON.stringify({
    version: 1,
    project: "Check",
    capturedAt: new Date().toISOString(),
    baseURL: "http://localhost:9",
    viewports: { desktop: { label: "Desktop", width: 1440, height: 900 } },
    themes: { light: { label: "Light", colorScheme: "light", selector: ":root" }, dark: { label: "Dark", colorScheme: "dark", selector: ".dark" } },
    locales: { en: { label: "English", prefix: "" } },
    pages: [
      { id: "app", title: "App", kind: "screens" },
      { id: "proposals", title: "Proposals", kind: "proposals" },
    ],
    targets: [{ id: "home", page: "app", section: "main", title: "Home", path: "/", states: [{ id: "default", title: "Default" }] }],
    frames: [
      { id: FRAME, target: "home", state: "default", viewport: "desktop", theme: "light", locale: "en", title: "Home", url: "/", width: 1440, height: 900, viewportHeight: 900, fullPage: false, html: `frames/${FRAME}.html`, thumb: `thumbs/${FRAME}.png`, thumbSmall: `thumbs/${FRAME}.small.webp`, instanceCount: 0, capturedAt: new Date().toISOString() },
    ],
    references: [],
    stats: { frames: 1, failed: 0, durationMs: 1 },
    errors: [],
  }),
)
await writeFile(
  join(data, "tokens.json"),
  JSON.stringify({
    version: 1,
    themes: ["light", "dark"],
    tokens: [
      { name: "--brand", category: "color", group: "brand", refs: 3, values: { light: { declared: "#0d99ff", resolved: "rgb(13, 153, 255)", selector: ":root" }, dark: { declared: "#3aaaff", resolved: "rgb(58, 170, 255)", selector: ".dark" } } },
      { name: "--radius", category: "radius", group: "radius", refs: 2, values: { light: { declared: "8px", resolved: "8px", selector: ":root" }, dark: { declared: "8px", resolved: "8px", selector: ":root" } } },
    ],
  }),
)
const configFile = join(dir, "loupe.config.mjs")
await writeFile(
  configFile,
  `export default { name: "Check", baseURL: "http://localhost:9", projectRoot: ${JSON.stringify(dir)}, outDir: ${JSON.stringify(data)}, envFiles: [],
  boardFile: ${JSON.stringify(join(dir, "board.json"))}, proposalsDir: ${JSON.stringify(join(dir, "proposals"))},
  viewports: { desktop: { label: "Desktop", width: 1440, height: 900 } },
  themes: { light: { label: "Light", colorScheme: "light", selector: ":root" }, dark: { label: "Dark", colorScheme: "dark", selector: ".dark" } },
  pages: [{ id: "app", title: "App", kind: "screens" }, { id: "proposals", title: "Proposals", kind: "proposals" }],
  targets: [] }\n`,
)

process.env.LOUPE_SESSION_KEY_FILE = env.LOUPE_SESSION_KEY_FILE
const config = await loadConfig(configFile)
const server = await startServer(config, { port: PORT, password: PW })
let watch: ReturnType<typeof spawn> | null = null
try {
  console.log(`check-agent-bridge — ${SERVER} (password), data ${dir}`)

  // ── auth and reachability ──
  {
    const r = await loupe(["inbox"], { env: { ...env, LOUPE_PASSWORD: "" } })
    assert.equal(r.code, 2, r.err)
    assert.match(r.err, /needs a password/)
    ok("no password → exit 2 with a hint")
    const r2 = await loupe(["board", "get", "--server", "127.0.0.1:9"])
    assert.equal(r2.code, 3, r2.err)
    ok("unreachable server → exit 3")
    const r3 = await loupe(["comment"])
    assert.equal(r3.code, 1)
    assert.match(r3.err, /missing subcommand/)
    const r4 = await loupe(["tokens", "set", "--help"])
    assert.equal(r4.code, 0)
    assert.match(r4.out, /--all-themes/)
    ok("usage errors → exit 1; --help → exit 0")
  }

  // ── inbox + watch ──
  {
    const r = await loupe(["inbox", "--json"])
    assert.equal(r.code, 0, r.err)
    assert.deepEqual(json<InboxResponse>(r).requests, [])
    ok("empty inbox")
  }
  const lines: string[] = []
  const errLines: string[] = []
  watch = spawn(process.execPath, [BIN, "inbox", "--watch"], { env, cwd: ROOT })
  watch.stdout?.on("data", (d: Buffer) => lines.push(...d.toString().split("\n").filter((l) => l.trim())))
  watch.stderr?.on("data", (d: Buffer) => errLines.push(d.toString()))
  for (let i = 0; i < 100 && !errLines.join("").includes("watching"); i++) await sleep(50)
  await sleep(500)
  {
    const agentOnline = (await fetch(`${SERVER}/__loupe/api/session`, { headers: { "X-Loupe-Password": PW } }).then((r) => r.json())) as { agent: { name: string } }
    assert.equal(agentOnline.agent.name, "Claude")
  }
  // a human asks the agent (as the board would)
  const asked = await api<{ thread: { id: string } }>("POST", "/__loupe/api/comments", { text: "@Claude make Save use --brand", author: "Mira", agent: false, frame: FRAME, el: "1" })
  const tid = asked.thread.id
  for (let i = 0; i < 100 && !lines.length; i++) await sleep(30)
  assert.equal(lines.length, 1, `watch lines: ${lines.join("\n")}`)
  const line = JSON.parse(lines[0]) as { type: string; key: string; id: string; status: string; url: string; frame?: { id: string } }
  assert.equal(line.type, "request")
  assert.equal(line.id, tid)
  assert.equal(line.status, "open")
  assert.ok(line.url.startsWith(SERVER + "/#"), line.url)
  ok("a human @Claude comment → exactly one NDJSON line from inbox --watch")

  {
    const r = await loupe(["comment", "ack", tid])
    assert.equal(r.code, 0, r.err)
    const inbox = json<InboxResponse>(await loupe(["inbox", "--json"]))
    assert.equal(inbox.requests[0]?.status, "working")
    await sleep(400)
    assert.equal(lines.length, 1, "ack must not print a new line")
    ok("comment ack → status working, no new watch line")
  }
  {
    const r = await loupe(["comment", "reply", `thread:${tid}@x`, "-"], { input: "Done — Save uses --brand now.\n" })
    assert.equal(r.code, 0, r.err)
    const b = json<BoardResponse>(await loupe(["board", "get", "--json"]))
    const t = b.board.comments.find((c) => c.id === tid)
    assert.equal(t?.messages.at(-1)?.agent, true)
    assert.equal(t?.messages.at(-1)?.text, "Done — Save uses --brand now.")
    assert.deepEqual(json<InboxResponse>(await loupe(["inbox", "--json"])).requests, [])
    ok("comment reply (stdin, inbox-key id) → agent message, request closed")
  }
  {
    await api("POST", `/__loupe/api/comments/${tid}/messages`, { text: "Thanks! And the dark theme?", author: "Mira", agent: false })
    for (let i = 0; i < 100 && lines.length < 2; i++) await sleep(30)
    assert.equal(lines.length, 2)
    assert.notEqual(JSON.parse(lines[1]).key, line.key)
    ok("a human follow-up re-opens it with a new key → one more line")
  }
  {
    assert.equal((await loupe(["comment", "assign", tid, "--none"])).code, 0)
    assert.deepEqual(json<InboxResponse>(await loupe(["inbox", "--json"])).requests, [])
    assert.equal((await loupe(["comment", "assign", tid, "@Claude"])).code, 0)
    assert.equal(json<InboxResponse>(await loupe(["inbox", "--json"])).requests.length, 1)
    assert.equal((await loupe(["comment", "resolve", tid])).code, 0)
    assert.deepEqual(json<InboxResponse>(await loupe(["inbox", "--json"])).requests, [])
    assert.equal((await loupe(["comment", "resolve", tid, "--reopen"])).code, 0)
    ok("assign --none / assign Claude / resolve / --reopen")
  }
  {
    const r = await loupe(["comment", "reply", "c-nope", "hi"])
    assert.equal(r.code, 5, r.err)
    const r2 = await loupe(["comment", "ack", "zzz"])
    assert.equal(r2.code, 5, r2.err)
    ok("unknown thread / note → exit 5")
  }

  // ── notes ──
  {
    const r = await loupe(["note", "add", "--page", "app", "--color", "green", "A note from the agent", "--json"])
    assert.equal(r.code, 0, r.err)
    const n = json<{ note: { id: string; agent?: boolean; color: string } }>(r).note
    assert.equal(n.agent, true)
    assert.equal(n.color, "green")
    const asked2 = await api<{ note: { id: string } }>("POST", "/__loupe/api/notes", { page: "app", text: "@Claude a calmer scale please", author: "Alex", agent: false })
    const inbox = json<InboxResponse>(await loupe(["inbox", "--json"]))
    assert.ok(inbox.requests.some((q) => q.kind === "note" && q.id === asked2.note.id))
    assert.equal((await loupe(["comment", "ack", `note:${asked2.note.id}`])).code, 0)
    assert.equal((await loupe(["comment", "reply", asked2.note.id, "See token set “Calm”"])).code, 0)
    const after = json<InboxResponse>(await loupe(["inbox", "--json"]))
    assert.ok(!after.requests.some((q) => q.id === asked2.note.id))
    ok("note add (agent), a human @Claude note → ack → reply closes it")
  }

  // ── proposals: create, get, update with If-Match, 409 ──
  {
    const r = await loupe(["proposal", "create", "--source", `frame:${FRAME}`, "--title", "Home — brand save", "--json"])
    assert.equal(r.code, 0, r.err)
    const created = json<{ proposal: { id: string; author?: string }; etag: string }>(r)
    const pid = created.proposal.id
    assert.equal(created.proposal.author, "Claude")
    const b = json<BoardResponse>(await loupe(["board", "get", "--json"]))
    assert.ok(b.board.proposals.some((p) => p.id === pid), "the proposal is registered on the board")
    const out = join(dir, "p.html")
    const g = await loupe(["proposal", "get", pid, "--out", out])
    assert.equal(g.code, 0, g.err)
    const edited = (await readFile(out, "utf8")).replace("Save", "Save changes")
    await writeFile(out, edited)
    const u = await loupe(["proposal", "update", pid, "--html", out, "--title", "Home — brand save v2"])
    assert.equal(u.code, 0, u.err)
    // someone else saves in between → the next update conflicts
    await fetch(`${SERVER}/__loupe/api/proposals/${pid}`, { method: "PUT", headers: { "X-Loupe-Password": PW, "Content-Type": "text/html" }, body: html.replace("Save", "Their save") })
    await writeFile(out, edited.replace("Save changes", "Save all"))
    const c = await loupe(["proposal", "update", pid, "--html", out])
    assert.equal(c.code, 4, c.err)
    assert.match(c.err, /changed since you read it/)
    const f = await loupe(["proposal", "update", pid, "--html", out, "--force"])
    assert.equal(f.code, 0, f.err)
    const got = json<{ proposal: { title: string }; html: string }>(await loupe(["proposal", "get", pid, "--json"]))
    assert.equal(got.proposal.title, "Home — brand save v2")
    assert.match(got.html, /Save all/)
    ok("proposal create → registered; get → update (If-Match); stale → exit 4; --force")
  }

  // ── token sets ──
  {
    const r = await loupe(["tokens", "create", "Calm", "--description", "softer", "--json"])
    assert.equal(r.code, 0, r.err)
    const sid = json<{ set: { id: string } }>(r).set.id
    assert.equal((await loupe(["tokens", "set", "Calm", "--brand", "#2f6b4f", "--theme", "light"])).code, 0)
    assert.equal((await loupe(["tokens", "set", sid, "radius", "12px", "--all-themes"])).code, 0)
    const set = json<{ overrides: Record<string, Record<string, string>> }>(await loupe(["tokens", "list", "--set", sid, "--json"]))
    assert.equal(set.overrides.light["--brand"], "#2f6b4f")
    assert.equal(set.overrides.dark["--radius"], "12px")
    assert.equal((await loupe(["tokens", "set", sid, "brand", "--unset", "--theme", "light"])).code, 0)
    const set2 = json<{ overrides: Record<string, Record<string, string>> }>(await loupe(["tokens", "list", "--set", sid, "--json"]))
    assert.equal(set2.overrides.light?.["--brand"], undefined)
    assert.equal((await loupe(["tokens", "set", sid, "brand", "red", "--theme", "sepia"])).code, 1)
    assert.equal((await loupe(["tokens", "set", sid, "brand", "red"])).code, 1)
    assert.equal((await loupe(["tokens", "list", "--set", "nope"])).code, 5)
    const cap = json<{ name: string }[]>(await loupe(["tokens", "list", "--captured", "--grep", "brand", "--json"]))
    assert.deepEqual(cap.map((t) => t.name), ["--brand"])
    ok("tokens create / set (with or without dashes, --all-themes, --unset) / list; bad theme → 1; unknown set → 5")
  }

  // ── frame html, board get ──
  {
    const r = await loupe(["frame", "html", FRAME])
    assert.equal(r.code, 0, r.err)
    assert.match(r.out, /data-loupe-frame/)
    const r2 = await loupe(["frame", "html", "home--default--desktop--sepia--en"])
    assert.equal(r2.code, 5)
    assert.match(r2.err, /did you mean/)
    const r3 = await loupe(["board", "get"])
    assert.equal(r3.code, 0, r3.err)
    assert.match(r3.out, /threads/)
    ok("frame html (+ suggestions on a typo) and board get")
  }

  assert.equal(lines.filter((l) => JSON.parse(l).type !== "request").length, 0, "every watch line is a request")
  watch.kill("SIGINT")
  const code = await new Promise<number | null>((r) => watch?.once("exit", (c) => r(c)))
  watch = null
  assert.equal(code, 0)
  ok("inbox --watch exits 0 on Ctrl+C; every stdout line was a request")
  console.log(`check-agent-bridge: ${passed} checks passed`)
} finally {
  watch?.kill("SIGKILL")
  await server.close()
  await rm(dir, { recursive: true, force: true })
}
