/**
 * Assertions for drawings and choices on a running board: a drawing keeps what it was, two agents and a person do not
 * lose each other's work, and what is missing is said.
 *   pnpm exec tsx scripts/check-drawings.ts [--port 4445]
 * Draws with the browser of DESIGN_BOARD_BROWSER. Writes nothing outside a temp dir; the port must be free.
 */
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { bestColumns } from "../src/app/pages/columns"
import { loadConfig } from "../src/cli/config"
import { languageOf, withoutValue } from "../src/draw/index"
import { startServer } from "../src/server/index"
import { missingWidth } from "../src/shared/picks"
import type { BoardDoc, ExtrasFile, FrameMeta, PickGroup, Proposal } from "../src/shared/types"
import { changedFrames, changeRuns } from "../src/shared/versions"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const at = process.argv.indexOf("--port")
const PORT = at > 0 ? Number(process.argv[at + 1]) : 4445
const SERVER = `http://127.0.0.1:${PORT}`
let passed = 0
const ok = (what: string) => (passed++, console.log(`  ✓ ${what}`))

// ── without a board ──
assert.equal(languageOf("<style>.цена{color:red}</style><h2>Цени на Taskly</h2><p>Първите абонати</p>"), "bg")
assert.equal(languageOf("<h2>Prices</h2><p>Здравей</p><p>and more of it</p>"), "en")
assert.deepEqual(withoutValue("<style>:root{--a:1px}</style><p style='margin:var(--a);color:var(--ink);top:var(--b, 0)'>"), ["--ink"])
assert.equal(missingWidth([1440, 390]), null)
assert.equal(missingWidth([1440]), "phone")
assert.equal(missingWidth([390]), "computer")
const piece = { w: 1894, h: 750 }
assert.deepEqual([bestColumns([piece, piece, piece, piece], 240, 96).columns, bestColumns([piece, piece], 240, 96).columns], [2, 1])
assert.equal(bestColumns([{ w: 1894, h: 11000 }, { w: 1894, h: 9000 }, { w: 1894, h: 12000 }], 240, 96).columns, 3)
ok("the language of a piece, names without a value, a missing width, pieces under each other and long pages side by side")

// what the Changes page compares when nobody chose a day
const frame = (id: string, origin?: FrameMeta["origin"]) => ({ id, target: "t", capturedAt: id, origin }) as unknown as FrameMeta
const version = (of: string, day: string, proposal?: string) => frame(`${of}--v${day}`, { kind: "version", of, replacedAt: day, run: day, why: proposal ? "drawing" : "capture", ...(proposal ? { proposal } : {}) })
const all = [frame("screen"), version("screen", "2026-12-01"), frame("new", { kind: "draft", proposal: "p1" }), version("new", "2026-12-02", "p1"), version("new", "2026-12-03", "p1"), frame("old", { kind: "draft", proposal: "p2" }), version("old", "2026-11-01", "p2")]
assert.deepEqual(changedFrames(all, null).map((c) => c.before.id), ["screen--v2026-12-01", "new--v2026-12-03"])
assert.deepEqual(changeRuns(all).filter((r) => !r.drawing).map((r) => r.run), ["2026-12-01"])
ok("a drawing changed after the last capture stands beside what it was, and does not hide the captured screens")

// ── a board of its own ──
const dir = await mkdtemp(join(tmpdir(), "loupe-drawings-check-"))
const data = join(dir, "data")
await mkdir(data, { recursive: true })
await writeFile(join(data, "manifest.json"), JSON.stringify({ version: 1, project: "Check", capturedAt: new Date().toISOString(), baseURL: "http://localhost:9", viewports: { desktop: { label: "Computer", width: 1440, height: 900 }, mobile: { label: "Phone", width: 390, height: 844, isMobile: true } }, themes: { light: { label: "Light", colorScheme: "light", selector: ":root" } }, locales: { default: { label: "Default", prefix: "" } }, pages: [{ id: "app", title: "App", kind: "screens" }], targets: [{ id: "home", page: "app", section: "main", title: "Home", path: "/", states: [{ id: "default", title: "Default" }] }], frames: [], references: [], stats: { frames: 0, failed: 0, durationMs: 1 }, errors: [] }))
await writeFile(join(dir, "loupe.config.mjs"), `export default { name: "Check", baseURL: "http://localhost:9", outDir: "./data", boardFile: "./board.json", proposalsDir: "./proposals", viewports: { desktop: { width: 1440, height: 900, label: "Computer" }, mobile: { width: 390, height: 844, isMobile: true, label: "Phone" } }, themes: { light: { label: "Light", colorScheme: "light", selector: ":root" } }, defaults: { maxFrameHeight: 3000 }, pages: [{ id: "app", title: "App", kind: "screens" }], targets: [] }`)
await writeFile(join(dir, "brand.css"), ":root { --ink: #111216; --page: #f4f4f6; }")
const page = (h: string, more = "") => `<style>body{background:var(--page);color:var(--ink);font:17px/27px sans-serif}h2{font-size:44px;line-height:50px}${more}</style><section><h2>${h}</h2><p>The first 200 subscribers keep it.</p></section>`
const file = async (name: string, text: string) => (await writeFile(join(dir, name), text), join(dir, name))
const one = await file("one.html", page("€12.99 a month"))
const two = await file("two.html", page("€129.90 a year"))
const three = await file("three.html", page("€19 a month"))

const env: NodeJS.ProcessEnv = { ...process.env, LOUPE_SERVER: SERVER, LOUPE_STATE_DIR: join(dir, "state"), LOUPE_SESSION_KEY_FILE: join(dir, "session.key") }
delete env.LOUPE_URL
interface Run {
  code: number
  out: string
  err: string
}
const loupe = (...args: string[]): Promise<Run> =>
  new Promise((done) => {
    execFile(process.execPath, [join(ROOT, "bin/design-board.mjs"), ...args], { env, cwd: dir, maxBuffer: 1 << 25 }, (err, out, errOut) => done({ code: err ? (typeof err.code === "number" ? err.code : 1) : 0, out: String(out), err: String(errOut) }))
  })
const drawn = async (...args: string[]): Promise<{ proposal: Proposal; warnings: string[]; kept?: string[] }> => {
  const r = await loupe("draw", ...args, "--json")
  assert.equal(r.code, 0, r.err)
  return JSON.parse(r.out)
}
const extras = async () => (JSON.parse(await readFile(join(data, "extras.json"), "utf8")) as ExtrasFile).frames
const html = async (id: string) => (await loupe("draw", "get", id)).out
/** a save from the board, as a person */
const byHand = async (id: string, change: (html: string) => string) => {
  const res = await fetch(`${SERVER}/__loupe/api/proposals/${id}?touch=1&author=Alex`, { method: "PUT", headers: { "Content-Type": "text/html", Origin: SERVER }, body: change(await html(id)) })
  assert.equal(res.status, 200, await res.text())
}

const server = await startServer(await loadConfig(join(dir, "loupe.config.mjs")), { port: PORT, host: "127.0.0.1" })
try {
  const brand = ["--brand", join(dir, "brand.css")]
  const a = (await drawn(one, "--title", "Price", ...brand)).proposal
  assert.deepEqual(a.sizes!.map((s) => s.w), [1440, 390])
  assert.match((await loupe("changes", a.id)).out, /has no earlier version/)

  // drawn anew: the ids stay, what stood there is kept, and what changed is said for both widths
  const set = await drawn("set", a.id, two, ...brand)
  assert.deepEqual(set.proposal.sizes!.map((s) => s.frame), a.sizes!.map((s) => s.frame))
  assert.equal(set.kept!.length, 2)
  const said = (await loupe("changes", a.id)).out
  assert.equal(said.match(/€129\.90 a year/g)?.length, 2, said)
  assert.match(said, /Drawn, Price \(Phone, 390 wide\)/)
  assert.equal((await drawn("set", a.id, two, ...brand)).kept!.length, 0)
  ok("a drawing drawn anew keeps the one before, and `changes` says what changed on the computer and on the phone")

  // put back: both widths and the document itself; the one it replaces is kept
  const back = await loupe("versions", "use", set.kept![0])
  assert.equal(back.code, 0, back.err)
  assert.match(await html(a.id), /€12\.99 a month/)
  const now = (await extras()).filter((f) => f.origin?.kind === "version")
  assert.equal(now.length, 2)
  for (const v of now) assert.match(await readFile(join(data, v.html), "utf8"), /€129\.90 a year/)
  ok("an earlier drawing is made current again with all its widths")

  // a person's change: not gone over, read by `changes`, and still there after --force
  await byHand(a.id, (h) => h.replace("€12.99 a month", "€12.99, said by hand"))
  const refused = await loupe("draw", "set", a.id, three, ...brand)
  assert.equal(refused.code, 4)
  assert.match(refused.err, /Alex changed it last/)
  assert.match((await loupe("changes", a.id)).out, /said by hand/)
  const forced = await drawn("set", a.id, three, ...brand, "--force")
  assert.ok((await Promise.all((await extras()).filter((f) => forced.kept!.includes(f.id)).map((f) => readFile(join(data, f.html), "utf8")))).some((h) => h.includes("said by hand")))
  ok("a change by hand is seen by the agent and is never lost")

  // two agents of one name at once: one is told, none is lost without a word
  const both = await Promise.all([loupe("draw", "set", a.id, one, ...brand), loupe("draw", "set", a.id, two, ...brand)])
  assert.deepEqual(both.map((r) => r.code).sort(), [0, 4], JSON.stringify(both))
  assert.match(both.find((r) => r.code)!.err, /while this one waited|while this one was being drawn/)
  ok("two agents that draw over the same drawing at once: the second is told")

  // a person changes it while the agent's drawing is being made. The page he has open is read before, so that his
  // save goes out the moment the agent's drawing begins, however busy the computer is
  const open = await fetch(`${SERVER}/__loupe/api/proposals/${a.id}`)
  const etag = open.headers.get("etag")
  assert.ok(etag)
  const his = (await open.text()).replace("keep it.", "keep it, he says.")
  assert.match(his, /he says/)
  const save = (match: string) => fetch(`${SERVER}/__loupe/api/proposals/${a.id}?touch=1&author=Alex`, { method: "PUT", headers: { "Content-Type": "text/html", Origin: SERVER, "If-Match": match }, body: his })
  const mine = new Set(await readdir(join(data, "frames")))
  const slow = loupe("draw", "set", a.id, three, ...brand)
  const until = Date.now() + 120_000
  let began = false
  while (Date.now() < until && !(began = (await readdir(join(data, "frames"))).some((n) => !mine.has(n)))) await new Promise((r) => setTimeout(r, 10))
  assert.ok(began, "the drawing never began")
  assert.equal((await save(etag)).status, 200)
  const late = await slow
  assert.equal(late.code, 4, late.out + late.err)
  assert.match(await html(a.id), /he says/)
  // and the other way round: a page that was open since before an agent drew over it cannot be saved over the new one
  // (words that never stood here: the same document again would be the very page he has open)
  await drawn("set", a.id, await file("five.html", page("€7 a week")), ...brand, "--force")
  const info = await fetch(`${SERVER}/__loupe/api/proposals/${a.id}`)
  assert.notEqual(info.headers.get("etag"), etag)
  assert.equal((await save(etag)).status, 409)
  assert.match(await html(a.id), /€7 a week/)
  ok("a change by hand made while an agent draws wins, and an old open page is not saved over a new drawing")

  // a copy is a drawing of its own
  const copy = (await drawn("copy", a.id, "--title", "Second")).proposal
  assert.ok(copy.sizes!.every((s) => !a.sizes!.some((x) => x.frame === s.frame)))
  const first = () => Promise.all(a.sizes!.map((s) => readFile(join(data, "frames", `${s.frame}.html`), "utf8")))
  const was = await first()
  await drawn("set", copy.id, await file("four.html", page("Only in the copy")), ...brand)
  assert.match(await html(copy.id), /Only in the copy/)
  assert.deepEqual(await first(), was)
  ok("changing a copy leaves the first one as it is")

  // what is missing is said
  const bare = await drawn(await file("long.html", `${page("Дълга страница").replace("The first 200 subscribers keep it.", "Първите 200 абонати я запазват.")}<div style="height:4000px"></div>`), "--title", "Long", "--widths", "1440")
  assert.match(bare.warnings.join("\n"), /no value for --page, --ink/)
  assert.match(bare.warnings.join("\n"), /cut at 3000 of \d+ px/)
  assert.match(await html(bare.proposal.id), /<html lang="bg"/)
  const pick = await loupe("pick", "create", "Which?", "--option", `First=${a.id}`, "--option", `Second=${bare.proposal.id}`)
  assert.match(pick.out, /B, Second has no phone width/)
  const twin = await loupe("pick", "create", "Which?", "--option", a.id, "--option", a.id)
  assert.equal(twin.code, 1)
  assert.match(twin.err, /the same design/)
  ok("a cut page, values without a brand, an option without a phone and a design offered twice are said")

  // the agent cannot answer for the person
  const [g] = JSON.parse((await loupe("pick", "list", "--json")).out) as PickGroup[]
  const asAgent = await fetch(`${SERVER}/__loupe/api/picks/${g.id}/choose`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ option: "A", verdict: "yes" }) })
  assert.equal(asAgent.status, 403)

  // deleted: nothing of it stays behind
  for (const id of [copy.id, bare.proposal.id, a.id]) assert.equal((await loupe("draw", "delete", id)).code, 0)
  assert.deepEqual(await extras(), [])
  for (const d of ["frames", "thumbs", "census"]) assert.deepEqual(await readdir(join(data, d)), [], d)
  const board = JSON.parse(await readFile(join(dir, "board.json"), "utf8")) as BoardDoc
  assert.deepEqual(Object.keys(board.work ?? {}).filter((k) => k.startsWith("proposal:")), [])
  ok("a deleted drawing takes its frames and versions with it")
  console.log(`check-drawings: ${passed} passed`)
} finally {
  await server.close()
  await rm(dir, { recursive: true, force: true })
}
