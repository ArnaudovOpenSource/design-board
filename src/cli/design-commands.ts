/**
 * Commands for designing on a running board: earlier versions and what changed. Same flags, output and
 * exit codes as the agent commands (./agent-commands.ts).
 */
import { readFile, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, dirname, extname, join, resolve as resolvePath } from "node:path"
import { BESIDE_PAGE, DRAWN_PAGE, ORIGIN_PAGE, PICKS_PAGE } from "../shared/board-pages"
import { compareMeasures, measureFrame } from "../shared/measure"
import { missingWidth, pickName, pickText, widthsOf } from "../shared/picks"
import type { BoardDoc, Census, ExtrasFile, FrameDiff, FrameMeta, Manifest, NewDrawingRequest, PickGroup, Proposal, SelectionResponse } from "../shared/types"
import { WORK_STATES, workLabel, workOf, type WorkKey } from "../shared/work"
import { changeRuns, changedFrames, dayTime, versionsByFrame } from "../shared/versions"
import { COMMON, UsageError, log, out, parseArgs, printJson, readStdin, str, type Args, type FlagSpec } from "./agent-commands"
import { ClientError, createClient, resolveServer, type LoupeClient } from "./client"

const API = "/__loupe/api"

interface Ctx {
  client: LoupeClient
  args: Args
  json: boolean
  as?: string
}

interface Command {
  spec: FlagSpec
  help: string
  run(c: Ctx): Promise<number>
}

export const DESIGN_HELP = `Design commands (talk to a running board; same flags as the agent commands)
  changes      The screens that changed, and what changed on each, in words
  versions     Earlier versions of the screens; use <version> makes one current again
  pick         Put designs A, B, C of a screen side by side for the person to choose from
  selection    What the person has selected on the board: picture, HTML, styles, where it comes from
  draw         Put a new frame on the board from HTML and CSS; change it, copy it
  reference    Freeze a page of the web beside a screen and measure the two
  work         State of work of every screen: todo, progress, waiting, approved`

// ── the board's frames ───────────────────────────────────────────────────────

export async function boardFrames(client: LoupeClient): Promise<{ manifest: Manifest; frames: FrameMeta[] }> {
  const manifest = await client.json<Manifest>("GET", "/__loupe/data/manifest.json")
  const res = await client.request("/__loupe/data/extras.json", { allow: [404] })
  const extras = res.status === 404 ? null : (JSON.parse(res.text) as ExtrasFile)
  return { manifest, frames: [...manifest.frames, ...(extras?.frames ?? [])] }
}

const drawnAs = (f: FrameMeta) => (f.origin?.kind === "draft" ? f.origin.proposal : undefined)

/** the id of a drawing, with or without "proposal:" in front of it */
const drawingId = (what: string) => what.replace(/^proposal:/, "").replace(/@\d+$/, "")

const fits = (f: FrameMeta, what: string) => {
  if (drawnAs(f) === drawingId(what)) return true
  const w = what.toLowerCase().replace(/^frame:/, "")
  return f.id === w || f.id.startsWith(`${w}--`) || f.target === w || f.target.startsWith(`${w}-`)
}

const label = (m: Manifest, f: FrameMeta) => {
  if (drawnAs(f)) return `Drawn, ${f.title} (${m.viewports[f.viewport]?.label ?? f.viewport}, ${f.width} wide)`
  const t = m.targets.find((x) => x.id === f.target)
  return `${m.pages.find((p) => p.id === t?.page)?.title ?? t?.section ?? f.target}, ${f.title} (${m.viewports[f.viewport]?.label ?? f.viewport})`
}

const drawings = async (client: LoupeClient) => (await client.json<{ board: BoardDoc }>("GET", `${API}/board`)).board.proposals.filter((p) => p.sizes)

// ── changes ──────────────────────────────────────────────────────────────────

const changes: Command = {
  spec: { values: ["since", "from", "to"] },
  help: `design-board changes — the screens and drawings that changed since the last capture, and what changed on each

Usage
  design-board changes [<screen>] [--since <run|day>]   <screen> = a target, a frame id or a drawing (all when left out)
  design-board changes --from <frame> --to <frame>      any two versions (ids from "design-board versions")

--since takes a run of "design-board versions --json" or a day (2026-12-26): everything that changed from then on.

${COMMON}`,
  async run(c) {
    const asked = c.args.pos[0]
    // a drawing changed by hand gets its pictures now: its changes are read from them
    if (asked && (await drawings(c.client)).some((p) => p.id === drawingId(asked))) await c.client.json("POST", `${API}/drawings/${encodeURIComponent(drawingId(asked))}/settle`, {})
    const { manifest, frames } = await boardFrames(c.client)
    const from = str(c.args, "from")
    const to = str(c.args, "to")
    const get = (a: string, b: string) => c.client.json<FrameDiff>("GET", `${API}/changes?${new URLSearchParams({ from: a, to: b })}`)
    if (from || to) {
      if (!from || !to) throw new UsageError("--from and --to go together")
      const d = await get(from, to)
      if (c.json) printJson(d)
      else print(d)
      return 0
    }
    const what = asked
    const day = str(c.args, "since")
    // one screen or drawing is compared with its own last change, not with the last capture of others
    const mine = what ? frames.filter((f) => fits(f, what) || (f.origin?.kind === "version" && frames.some((x) => x.id === (f.origin as { of: string }).of && fits(x, what)))) : frames
    const runs = changeRuns(mine)
    let since: string | null = null
    if (day) {
      const hit = runs.find((r) => r.run === day) ?? [...runs].reverse().find((r) => r.at >= day)
      if (!hit) throw new UsageError(`nothing changed since ${day}`)
      since = hit.run
    }
    const list = changedFrames(mine, since)
    const res = []
    for (const x of list) res.push({ frame: x.frame.id, screen: label(manifest, x.frame), before: x.before.capturedAt, after: x.after.capturedAt, diff: await get(x.before.id, x.after.id) })
    if (c.json) {
      printJson(res)
      return 0
    }
    if (!res.length && what && !mine.length) throw new UsageError(`nothing on the board is called ${what}`)
    if (!res.length) out(what ? `${what} has no earlier version: it stands as it was first made` : "No screen changed")
    for (const r of res) {
      out(`${r.screen}: ${dayTime(r.before)} → ${dayTime(r.after)}`)
      print(r.diff, "  ")
      out()
    }
    if (res.length) log(`See them: ${c.client.url(`/#page=${ORIGIN_PAGE.version}`)}`)
    return 0
  },
}

function print(d: FrameDiff, pad = ""): void {
  out(`${pad}${d.words || "nothing changed"}`)
  for (const x of d.changes) out(`${pad}${String(x.n).padStart(2)}. ${x.say}`)
  if (d.more) out(`${pad}    and ${d.more} more`)
}

// ── versions ─────────────────────────────────────────────────────────────────

const versions: Command = {
  spec: {},
  help: `design-board versions — the earlier versions the board keeps (a capture that changes a screen and a drawing drawn anew keep the old one)

Usage
  design-board versions [<screen>]        every version with its day and id (a screen or a drawing)
  design-board versions use <version>     make a version current again (a drawing: all its widths); the one it replaces becomes a version
  design-board versions delete <version>  throw one away (it cannot be brought back)

${COMMON}`,
  async run(c) {
    const sub = c.args.pos[0]
    if (sub === "use" || sub === "delete") {
      const id = c.args.pos[1]
      if (!id) throw new UsageError("missing the version's id")
      const res = sub === "use" ? await c.client.json("POST", `${API}/versions/${encodeURIComponent(id)}/current`, {}) : await c.client.json("DELETE", `${API}/versions/${encodeURIComponent(id)}`)
      if (c.json) printJson(res)
      else out(sub === "use" ? "It is the current one again; the one it replaced is kept" : "Deleted")
      return 0
    }
    const { manifest, frames } = await boardFrames(c.client)
    const by = versionsByFrame(frames)
    const list = frames.filter((f) => f.origin?.kind !== "version" && by.has(f.id) && (!sub || fits(f, sub)))
    if (c.json) {
      printJson({ runs: changeRuns(frames), screens: list.map((f) => ({ frame: f.id, screen: label(manifest, f), current: f.capturedAt, versions: by.get(f.id)!.map((v) => ({ id: v.id, capturedAt: v.capturedAt, origin: v.origin })) })) })
      return 0
    }
    if (!list.length) out(sub ? `No earlier version of ${sub}` : "No screen has an earlier version yet")
    for (const f of list) {
      out(label(manifest, f))
      out(`  now  ${dayTime(f.capturedAt)}  ${f.id}`)
      for (const v of by.get(f.id)!) out(`       ${dayTime(v.capturedAt)}  ${v.id}`)
    }
    return 0
  },
}

// ── pick ─────────────────────────────────────────────────────────────────────

/** "home" or "shop-home" → the frames of that screen, widest first; "proposal:p…" and frame ids as they are. */
function framesFor(m: Manifest, frames: FrameMeta[], what: string): string[] {
  const w = what.trim().replace(/^frame:/, "")
  if (w.startsWith("proposal:")) return [w]
  if (/^p[a-z0-9]{8,}$/.test(w) && !frames.some((f) => f.id === w)) return [`proposal:${w}`]
  if (frames.some((f) => f.id === w)) return [w]
  const list = m.frames.filter((f) => f.target === w).sort((a, b) => b.width - a.width)
  if (list.length) return list.map((f) => f.id)
  const ref = frames.filter((f) => f.origin?.kind === "reference" && f.origin.group === w)
  if (ref.length) return ref.map((f) => f.id)
  throw new UsageError(`nothing on the board is called ${what}`)
}

const pickUrl = (c: Ctx, id: string) => c.client.url(`/#page=${PICKS_PAGE}&node=${encodeURIComponent(`section:${PICKS_PAGE}:${id}`)}`)

const pick: Command = {
  spec: { values: ["screen", "question", "option"], repeat: ["option"] },
  help: `design-board pick — several designs of one screen, side by side and whole; the person says which one

Usage
  design-board pick create "<title>" --option "<name>=<what>[,<what>]" --option "…" [--screen <target>] [--question "…"]
  design-board pick [list]            the choices and how they stand
  design-board pick show <id>         one choice, with the person's words
  design-board pick ack <id>          "I have it, I am working on it"
  design-board pick done <id> "…"     say what you did with the choice
  design-board pick delete <id>       take it off the board (the designs stay)

<what> is a screen (every width it has), a frame id, a drawing or a proposal (its id). The name and "=" may be left out.
The choice reaches you through "design-board inbox" and "design-board watch" like a comment. You cannot choose for the person.

${COMMON}`,
  async run(c) {
    const sub = c.args.pos.shift() ?? "list"
    const { client } = c
    const say = (g: PickGroup) => {
      out(`${g.id}  ${pickText(g).split("\n").join("\n    ")}`)
      if (g.question) out(`    Asked: ${g.question}`)
      if (g.agentDone && g.agentDone.version === g.choice?.at) out(`    Answered: ${g.agentDone.text ?? "done"}`)
    }
    if (sub === "create") {
      const title = c.args.pos.join(" ").trim()
      if (!title) throw new UsageError("missing the title")
      const { manifest, frames } = await boardFrames(client)
      const options = (c.args.many.get("option") ?? []).map((o) => {
        const m = /^([^=]*)=(.+)$/s.exec(o)
        return { ...(m?.[1].trim() ? { title: m[1].trim() } : {}), frames: (m ? m[2] : o).split(",").flatMap((w) => framesFor(manifest, frames, w)) }
      })
      if (options.length < 2) throw new UsageError("a choice needs at least two --option")
      const screen = str(c.args, "screen")
      if (screen && !manifest.targets.some((t) => t.id === screen)) throw new UsageError(`no such screen: ${screen}`)
      const res = await client.json<{ pick: PickGroup }>("POST", `${API}/picks`, { title, options, screen, question: str(c.args, "question"), author: c.as })
      if (c.json) printJson(res.pick)
      else {
        say(res.pick)
        const all = (await client.json<{ board: BoardDoc }>("GET", `${API}/board`)).board.proposals
        for (const o of res.pick.options) {
          const lacks = missingWidth(widthsOf(o, frames, all))
          if (lacks) out(`  note: ${pickName(o)} has no ${lacks} width: the person cannot judge it there`)
        }
        out(pickUrl(c, res.pick.id))
      }
      return 0
    }
    if (sub === "list") {
      const { picks } = await client.json<{ picks: PickGroup[] }>("GET", `${API}/picks`)
      if (c.json) printJson(picks)
      else if (!picks.length) out("Nothing to choose from on the board")
      else for (const g of picks) say(g)
      return 0
    }
    const id = c.args.pos.shift()?.replace(/^pick:/, "").split("@")[0]
    if (!id) throw new UsageError("missing the id of the choice")
    if (sub === "show") {
      const { picks } = await client.json<{ picks: PickGroup[] }>("GET", `${API}/picks`)
      const g = picks.find((x) => x.id === id)
      if (!g) throw new UsageError(`no such choice: ${id}`)
      if (c.json) printJson(g)
      else {
        say(g)
        for (const o of g.options) out(`    ${pickName(o)}: ${o.frames.join(", ")}`)
      }
      return 0
    }
    if (sub === "ack" || sub === "done") {
      const res = await client.json<{ pick: PickGroup }>("POST", `${API}/picks/${encodeURIComponent(id)}/${sub}`, { author: c.as, text: c.args.pos.join(" ").trim() || undefined })
      if (c.json) printJson(res.pick)
      else out(sub === "ack" ? "Marked: you are working on it" : "Answered; the choice is closed until the person changes it")
      return 0
    }
    if (sub === "delete") {
      await client.json("DELETE", `${API}/picks/${encodeURIComponent(id)}`)
      if (!c.json) out("Taken off the board")
      return 0
    }
    throw new UsageError(`unknown: pick ${sub}`)
  },
}

// ── selection ────────────────────────────────────────────────────────────────

const selection: Command = {
  spec: { values: ["out", "o"], bools: ["html", "no-picture"] },
  help: `design-board selection — what the person has selected on the board right now ("this one")

Usage
  design-board selection [--out <file.png>] [--html] [--no-picture] [--json]

Prints the element or frame, where it is, its text, its computed styles and where it comes from, and writes its picture
to a file (a temporary one without --out). --html prints the whole HTML; without it long HTML is cut.

${COMMON}`,
  async run(c) {
    const sel = await c.client.json<SelectionResponse>("GET", `${API}/selection`)
    const pictures: (string | null)[] = []
    if (!c.args.flags.has("no-picture")) {
      const wanted = str(c.args, "out") ?? str(c.args, "o")
      for (const [i, item] of sel.items.entries()) {
        if (!item.frame) {
          pictures.push(null)
          continue
        }
        const file = resolvePath(wanted ? (i ? wanted.replace(/(\.png)?$/i, `-${i + 1}.png`) : wanted) : join(tmpdir(), `loupe-selection-${i + 1}.png`))
        const res = await c.client.request(`${API}/selection?picture=${i}`)
        await writeFile(file, res.bytes)
        pictures.push(file)
      }
    }
    if (c.json) {
      printJson({ ...sel, items: sel.items.map((x, i) => ({ ...x, link: c.client.url(x.link), ...(pictures[i] ? { picture: pictures[i] } : {}) })) })
      return 0
    }
    if (!sel.by) {
      out("No board is open in a browser, so nothing is selected")
      return 3
    }
    if (!sel.items.length) {
      out(`${sel.by} has the board open${sel.page ? ` on "${sel.page}"` : ""}, with nothing selected`)
      return 3
    }
    for (const [i, x] of sel.items.entries()) {
      if (i) out()
      const r = x.rect
      out(`${sel.by} selected ${x.kind === "element" ? `the element <${x.tag ?? "?"}> ${x.el} in "${x.label}"` : `the ${x.kind === "other" ? "item" : x.kind} "${x.label}"`}${r ? `  ${Math.round(r.w)} × ${Math.round(r.h)} at ${Math.round(r.x)}, ${Math.round(r.y)}` : ""}`)
      if (x.source.screen) out(`Screen     ${x.source.screen}${x.source.capturedAt ? `, captured ${dayTime(x.source.capturedAt)}` : ""}`)
      if (x.source.url) out(`From       ${x.source.url}`)
      if (x.source.component) out(`Component  ${x.source.component}`)
      if (x.source.file) out(`File       ${x.source.file}`)
      if (x.source.note) out(`Note       ${x.source.note}`)
      out(`Refer to   ${x.proposal ? `--proposal ${x.proposal}` : `--frame ${x.frame ?? x.node}`}${x.el ? ` --el ${x.el}` : ""}`)
      if (pictures[i]) out(`Picture    ${pictures[i]}`)
      if (x.text && x.kind === "element") out(`Text       ${x.text.replace(/\s+/g, " ").slice(0, 400)}`)
      if (x.styles && x.kind === "element") {
        out("Styles")
        for (const [k, v] of Object.entries(x.styles)) out(`  ${k}: ${v}`)
      }
      if (x.html) {
        const all = c.args.flags.has("html")
        out("HTML")
        out(all || x.html.length <= 3000 ? x.html : `${x.html.slice(0, 3000)}\n… ${x.html.length} characters in all, --html prints them`)
      }
      out(c.client.url(x.link))
    }
    return 0
  },
}

// ── draw ─────────────────────────────────────────────────────────────────────

const MIME: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif", ".svg": "image/svg+xml", ".avif": "image/avif", ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf" }

/** Files next to the HTML travel inside it: the board has no folder of the agent's to read from. */
async function withFiles(text: string, dir: string): Promise<string> {
  const local = (u: string) => u && !/^([a-z][a-z0-9+.-]*:|\/\/|#|\/__loupe\/)/i.test(u)
  const data = async (u: string): Promise<string | null> => {
    const type = MIME[extname(u.split(/[?#]/)[0]).toLowerCase()]
    if (!type) return null
    try {
      return `data:${type};base64,${(await readFile(resolvePath(dir, decodeURIComponent(u.split(/[?#]/)[0])))).toString("base64")}`
    } catch {
      log(`  not found, left as it is: ${u}`)
      return null
    }
  }
  let s = text
  for (const m of [...s.matchAll(/<link\b[^>]*>/gi)]) {
    const href = /\bhref=["']?([^"'\s>]+)/i.exec(m[0])?.[1]
    if (!href || !/stylesheet/i.test(m[0]) || !local(href)) continue
    const file = resolvePath(dir, href)
    s = s.replace(m[0], `<style>${await withFiles(await readFile(file, "utf8"), dirname(file))}</style>`)
  }
  const found = new Set<string>()
  for (const m of s.matchAll(/\b(?:src|poster)=["']([^"']+)["']/gi)) if (local(m[1])) found.add(m[1])
  for (const m of s.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/gi)) if (local(m[1])) found.add(m[1])
  for (const u of found) {
    const d = await data(u)
    if (d) s = s.split(u).join(d)
  }
  return s
}

const drawUrl = (c: Ctx, id: string) => c.client.url(`/#page=${DRAWN_PAGE}&node=proposal:${id}`)

const drawing: Command = {
  spec: { values: ["title", "css", "brand", "widths", "notes", "out", "o"], bools: ["force"] },
  help: `design-board draw — a new frame on the board from HTML and CSS, without a running app

Usage
  design-board draw <file.html | -> [--title "…"] [--css <file.css>] [--brand <file.css>] [--widths 1440,390] [--notes "…"]
  design-board draw set <id> <file.html | -> [--css …] [--brand …] [--force]    draw the same frame anew
  design-board draw copy <id> [--title "…"]                                     a second one to change
  design-board draw get <id> [--out <file.html>]                                the HTML as it is now, with changes by hand
  design-board draw list | delete <id>

The HTML is a fragment or a whole page ("-" reads it from standard input). Files it uses by a relative path are put
inside it; scripts run once while it is drawn and are then taken out. --brand is a CSS file of custom properties: its
values are there as var(--name). One document is shown at every width, so write @media rules for the narrow one.
The person can change text, colours, spacing, sizes and corners by hand: "draw set" refuses to go over a change of
somebody else without --force. What stood there is always kept: "design-board changes <id>", "design-board versions <id>".
Small changes: "draw get", edit the file, "design-board proposal put <id> <file>".

${COMMON}`,
  async run(c) {
    const { client, args } = c
    const first = args.pos.shift()
    if (!first) throw new UsageError("missing the HTML file (or - for standard input)")
    const list = () => drawings(client)
    const need = () => {
      const id = args.pos.shift()?.replace(/^proposal:/, "")
      if (!id) throw new UsageError("missing the id of the drawing")
      return id
    }
    if (first === "list") {
      const all = await list()
      if (c.json) printJson(all)
      else if (!all.length) out("Nothing is drawn on the board yet")
      else for (const p of all) out(`${p.id}  ${p.title}  ${p.sizes!.map((s) => `${s.w} × ${s.h}`).join(", ")}  changed ${dayTime(p.updatedAt)}${p.updatedBy ? ` by ${p.updatedBy}` : ""}`)
      return 0
    }
    if (first === "get") {
      const res = await client.request(`${API}/proposals/${encodeURIComponent(need())}`)
      const file = str(args, "out") ?? str(args, "o")
      if (file) await writeFile(resolvePath(file), res.text)
      else out(res.text)
      return 0
    }
    if (first === "delete") {
      await client.json("DELETE", `${API}/proposals/${encodeURIComponent(need())}`)
      if (!c.json) out("Taken off the board")
      return 0
    }
    let res: { proposal: Proposal; warnings: string[]; kept?: string[] }
    if (first === "copy") res = await client.json("POST", `${API}/drawings/${encodeURIComponent(need())}/copy`, { title: str(args, "title"), author: c.as })
    else {
      const id = first === "set" ? need() : null
      const file = id ? args.pos.shift() : first
      if (!file) throw new UsageError("missing the HTML file (or - for standard input)")
      const read = async (f: string) => withFiles(await readFile(resolvePath(f), "utf8"), dirname(resolvePath(f)))
      const html = file === "-" ? await withFiles(await readStdin(), process.cwd()) : await read(file)
      const css = str(args, "css")
      const brand = str(args, "brand")
      const widths = str(args, "widths")
      const body: NewDrawingRequest = {
        html,
        title: str(args, "title") ?? (id || file === "-" ? undefined : basename(file, extname(file))),
        css: css ? await read(css) : undefined,
        brand: brand ? { name: basename(brand, extname(brand)), css: await read(brand) } : undefined,
        widths: widths ? widths.split(",").map(Number) : undefined,
        notes: str(args, "notes"),
        author: c.as,
        force: args.flags.has("force") || undefined,
      }
      res = await client.json(id ? "PUT" : "POST", id ? `${API}/drawings/${encodeURIComponent(id)}` : `${API}/drawings`, body)
    }
    if (c.json) printJson(res)
    else {
      out(`${res.proposal.id}  ${res.proposal.title}  ${(res.proposal.sizes ?? []).map((s) => `${s.w} × ${s.h}`).join(", ")}`)
      for (const w of res.warnings) out(`  note: ${w}`)
      if (res.kept?.length) out(`  the one before is kept; what changed: design-board changes ${res.proposal.id}`)
      out(drawUrl(c, res.proposal.id))
    }
    return 0
  },
}

// ── reference ────────────────────────────────────────────────────────────────

const reference: Command = {
  spec: { values: ["widths", "title", "beside"] },
  help: `design-board reference — a page of the web, frozen as a real frame beside a screen of yours

Usage
  design-board reference <address> [--beside <screen>] [--widths 1440,390] [--title "…"]
  design-board reference measure <id> [<screen>]     fonts, sizes, spacing, corners: yours and theirs in one table
  design-board reference beside <id> <screen>        put it beside another screen
  design-board reference list | delete <id>

Only for pages anyone can open: nothing is signed in to. It stays on this Mac's board, to measure against.

${COMMON}`,
  async run(c) {
    const { client, args } = c
    const first = args.pos.shift()
    if (!first) throw new UsageError("missing the address")
    const { manifest, frames } = await boardFrames(client)
    const refs = frames.filter((f) => f.origin?.kind === "reference")
    const groupOf = (id: string | undefined) => {
      const list = refs.filter((f) => f.origin?.kind === "reference" && (f.origin.group === id || f.id === id))
      if (!list.length) throw new UsageError(id ? `no such page on the board: ${id}` : "missing the id of the page")
      return list
    }
    if (first === "list") {
      const by = new Map<string, FrameMeta[]>()
      for (const f of refs) if (f.origin?.kind === "reference") by.set(f.origin.group, [...(by.get(f.origin.group) ?? []), f])
      if (c.json) printJson(refs)
      else if (!by.size) out("No page of another site is on the board")
      else for (const [g, l] of by) out(`${g}  ${l[0].title}  ${l.map((f) => `${f.width} × ${f.height}`).join(", ")}  ${l[0].url}`)
      return 0
    }
    if (first === "delete") {
      const [f] = groupOf(args.pos.shift())
      await client.json("DELETE", `${API}/references/${encodeURIComponent(f.origin?.kind === "reference" ? f.origin.group : "")}`)
      if (!c.json) out("Taken off the board")
      return 0
    }
    if (first === "beside") {
      const [f] = groupOf(args.pos.shift())
      const screen = args.pos.shift()
      if (!screen) throw new UsageError("missing the screen")
      await client.json("PATCH", `${API}/references/${encodeURIComponent(f.origin?.kind === "reference" ? f.origin.group : "")}`, { beside: screen })
      if (!c.json) out(`It stands beside ${screen} now`)
      return 0
    }
    if (first === "measure") {
      const theirs = groupOf(args.pos.shift())
      const o = theirs[0].origin
      const screen = args.pos.shift() ?? (o?.kind === "reference" ? o.beside : undefined)
      const tables = []
      for (const t of theirs) {
        const mine = screen ? manifest.frames.filter((f) => f.target === screen || f.id === screen).sort((a, b) => Math.abs(a.width - t.width) - Math.abs(b.width - t.width))[0] : undefined
        if (screen && !mine) throw new UsageError(`no such screen: ${screen}`)
        const near = mine && Math.abs(mine.width - t.width) < 400 ? mine : undefined
        const read = async (f: FrameMeta) => measureFrame((await client.json<Census>("GET", `/__loupe/data/${f.census}`)).rows, f.width)
        tables.push({ width: t.width, yours: near?.id ?? null, theirs: t.id, rows: compareMeasures(near ? await read(near) : [], await read(t)) })
      }
      if (c.json) printJson(tables)
      else
        for (const t of tables) {
          out(`${t.width} wide${t.yours ? `, yours: ${t.yours}` : screen ? `, ${screen} has no picture near this width` : ""}`)
          out(`  ${"".padEnd(26)}${"Yours".padEnd(34)}Theirs`)
          for (const r of t.rows) out(`  ${r.label.padEnd(26)}${(r.yours ?? "–").padEnd(34)}${r.theirs ?? "–"}${r.same ? "" : "  *"}`)
        }
      return 0
    }
    const widths = str(args, "widths")
    const res = await client.json<{ group: string; frames: FrameMeta[] }>("POST", `${API}/references`, { url: first, widths: widths ? widths.split(",").map(Number) : undefined, title: str(args, "title"), beside: str(args, "beside") })
    if (c.json) printJson(res)
    else {
      out(`${res.group}  ${res.frames[0]?.title}  ${res.frames.map((f) => `${f.width} × ${f.height}`).join(", ")}`)
      const notes = [...new Set(res.frames.flatMap((f) => f.warnings ?? []))]
      const missing = notes.filter((w) => w.startsWith("could not fetch "))
      if (missing.length) out(`  note: ${missing.length} file${missing.length === 1 ? "" : "s"} of the page could not be fetched${missing.every((w) => /\.(woff2?|ttf|eot|otf)\b/i.test(w)) ? ", all fonts it lists" : ""}`)
      for (const w of notes) if (!missing.includes(w)) out(`  note: ${w}`)
      out(client.url(`/#page=${BESIDE_PAGE}&node=${encodeURIComponent(`section:${BESIDE_PAGE}:${res.group}`)}`))
    }
    return 0
  },
}

// ── work ─────────────────────────────────────────────────────────────────────

const work: Command = {
  spec: {},
  help: `design-board work — how far every screen is

Usage
  design-board work [todo | progress | waiting | approved]     the screens by state
  design-board work set <screen | drawing id> <todo | progress | waiting>

"approved" is set by the person on the board, not from here.

${COMMON}`,
  async run(c) {
    const { client, args } = c
    const sub = args.pos.shift()
    const states = WORK_STATES.map((s) => s.id) as string[]
    if (sub === "set") {
      const raw = args.pos.shift()
      const state = args.pos.shift()
      if (!raw || !state) throw new UsageError("usage: design-board work set <screen> <state>")
      if (!states.includes(state)) throw new UsageError(`the states are ${states.join(", ")}`)
      const screen = /^p[a-z0-9]{8,}$/.test(raw) ? `proposal:${raw}` : raw
      await client.json("POST", `${API}/work`, { screen, state, author: c.as })
      if (!c.json) out(`${raw}: ${workLabel(state as WorkKey)}`)
      return 0
    }
    if (sub && !states.includes(sub)) throw new UsageError(`unknown: ${sub}`)
    const { manifest } = await boardFrames(client)
    const { board } = await client.json<{ board: BoardDoc }>("GET", `${API}/board`)
    const all = [...manifest.targets.map((t) => ({ id: t.id, name: `${t.section}, ${t.title}` })), ...board.proposals.filter((p) => p.sizes).map((p) => ({ id: `proposal:${p.id}`, name: `Drawn: ${p.title}` }))].map((x) => ({ ...x, state: workOf(board, x.id) }))
    if (c.json) {
      printJson(sub ? all.filter((x) => x.state === sub) : all)
      return 0
    }
    for (const s of WORK_STATES) {
      const list = all.filter((x) => x.state === s.id)
      if (!list.length || (sub && sub !== s.id)) continue
      out(`${s.label} (${list.length})`)
      for (const x of list) out(`  ${x.id.padEnd(28)} ${x.name}`)
    }
    return 0
  },
}

// ── entry ────────────────────────────────────────────────────────────────────

const COMMANDS: Record<string, Command> = { changes, versions, pick, selection, draw: drawing, reference, work }

export const isDesignCommand = (cmd: string) => Object.hasOwn(COMMANDS, cmd)

export async function runDesignCommand(cmd: string, rest: readonly string[]): Promise<number> {
  const command = COMMANDS[cmd]
  try {
    const args = parseArgs(rest, command.spec)
    if (args.flags.has("help") || args.pos[0] === "help") {
      out(command.help)
      return 0
    }
    if (args.unknown.length) throw new UsageError(`unknown flag ${args.unknown[0]}`)
    const password = str(args, "password") ?? process.env.LOUPE_PASSWORD
    return await command.run({
      client: createClient({ server: resolveServer(str(args, "server") ?? str(args, "url")), password }),
      args,
      json: args.flags.has("json"),
      as: str(args, "as")?.trim() || undefined,
    })
  } catch (err) {
    if (err instanceof UsageError) {
      log(`design-board ${cmd}: ${err.message}\nRun "design-board ${cmd} --help" for usage.`)
      return 1
    }
    log(`design-board ${cmd}: ${err instanceof Error ? err.message : String(err)}`)
    return err instanceof ClientError ? err.exitCode : 1
  }
}
