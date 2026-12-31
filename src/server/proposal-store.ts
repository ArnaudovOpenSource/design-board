/**
 * Proposal files (proposalsDir/<id>.html) on the server (docs/COLLAB.md §6): strong content ETags
 * (`sha1` of the file, 16 hex, cached by size + mtime), If-Match writes under a per-proposal lock, the
 * listing, and the bookkeeping that keeps the file watcher from announcing the server's own saves.
 */
import { createHash } from "node:crypto"
import { promises as fs } from "node:fs"
import { join } from "node:path"
import type { ProposalFileInfo, ResolvedConfig } from "../shared/types"
import { PROPOSAL_ID } from "./board-store"
import { writeFileAtomic } from "./http"

// ── sanitize ─────────────────────────────────────────────────────────────────

const DROP_ELEMENTS = new Set(["script", "iframe", "frame", "frameset", "object", "embed", "applet", "base", "portal", "noscript"])
const URL_ATTR_VALUE = /^(?:javascript|vbscript|data\s*:\s*text\/html)\s*:?/i

function decodeEntities(v: string): string {
  return v
    .replace(/&#x([0-9a-f]+);?/gi, (_, h) => String.fromCodePoint(parseInt(h, 16) || 32))
    .replace(/&#(\d+);?/g, (_, d) => String.fromCodePoint(Number(d) || 32))
    .replace(/&colon;/gi, ":")
    .replace(/&tab;|&newline;/gi, "")
}

/**
 * A proposal is a frozen frame edited in the board: it never needs scripts. Strips <script> (and
 * other active elements), on* handlers, srcdoc/formaction and javascript: URLs, and meta refresh.
 * Defence in depth — frames are also served with a script-free CSP and live in sandboxed iframes.
 */
export function sanitizeProposalHtml(html: string): string {
  const TAG = /<(\/?)([A-Za-z][\w:-]*)((?:\s+(?:[^\s"'>/=]+)(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?)*)\s*(\/?)>/y
  const ATTR = /([^\s"'>/=]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s"'>]+))?/g
  const RAW_TEXT = new Set(["style", "textarea", "title", "xmp"])
  const lower = html.toLowerCase()
  /** index just past the closing tag of a raw-text / dropped element that starts at `from` */
  const pastClose = (name: string, from: number): number => {
    const end = lower.indexOf(`</${name}`, from)
    if (end < 0) return html.length
    const gt = html.indexOf(">", end)
    return gt < 0 ? html.length : gt + 1
  }
  let out = ""
  let i = 0
  while (i < html.length) {
    const lt = html.indexOf("<", i)
    if (lt < 0) {
      out += html.slice(i)
      break
    }
    out += html.slice(i, lt)
    if (html.startsWith("<!--", lt)) {
      const end = html.indexOf("-->", lt + 4)
      const stop = end < 0 ? html.length : end + 3
      out += html.slice(lt, stop)
      i = stop
      continue
    }
    if (html.startsWith("<!", lt) || html.startsWith("<?", lt)) {
      const end = html.indexOf(">", lt)
      const stop = end < 0 ? html.length : end + 1
      out += html.slice(lt, stop)
      i = stop
      continue
    }
    TAG.lastIndex = lt
    const m = TAG.exec(html)
    if (!m) {
      // something tag-like this reader cannot parse (e.g. "<img/src=x/onerror=…>") is neutralised
      out += /^<\/?[A-Za-z]/.test(html.slice(lt, lt + 3)) ? "&lt;" : "<"
      i = lt + 1
      continue
    }
    i = TAG.lastIndex
    const closing = m[1] === "/"
    const name = m[2].toLowerCase().replace(/^.*:/, "")
    if (DROP_ELEMENTS.has(name)) {
      // script / noscript go with their content; the others are void-ish or hold fallback text
      if (!closing && (name === "script" || name === "noscript")) i = pastClose(m[2].toLowerCase(), i)
      continue
    }
    if (name === "meta" && /http-equiv\s*=\s*["']?\s*(?:refresh|set-cookie|content-security-policy)/i.test(m[3])) continue
    if (closing) {
      out += m[0]
      continue
    }
    let attrs = ""
    let a: RegExpExecArray | null
    ATTR.lastIndex = 0
    while ((a = ATTR.exec(m[3]))) {
      const an = a[1].toLowerCase()
      if (an.startsWith("on") || an === "srcdoc" || an === "formaction") continue
      const raw = a[2] ?? ""
      const value = raw.startsWith('"') || raw.startsWith("'") ? raw.slice(1, -1) : raw
      if (value && URL_ATTR_VALUE.test(decodeEntities(value).replace(/[\s\u0000-\u001f]+/g, ""))) continue
      attrs += ` ${a[0]}`
    }
    out += `<${m[2]}${attrs}${m[4] ? " /" : ""}>`
    if (RAW_TEXT.has(name)) {
      // raw text (CSS, textarea content) is copied as is up to its end tag
      const end = lower.indexOf(`</${name}`, i)
      const stop = end < 0 ? html.length : end
      out += html.slice(i, stop)
      i = stop
    }
  }
  return out
}

/** A Design Board frame document: <html data-loupe-frame=…> near the top. */
export function isFrameDocument(html: string): boolean {
  return /<html\b[^>]*\sdata-loupe-frame\s*=/i.test(html.slice(0, 20_000))
}

// ── etags ────────────────────────────────────────────────────────────────────

export function contentEtag(data: string | Buffer): string {
  return createHash("sha1").update(data).digest("hex").slice(0, 16)
}

const etagCache = new Map<string, { key: string; etag: string; size: number; mtime: string }>()

export function proposalFile(config: ResolvedConfig, id: string): string {
  return join(config.proposalsDir, `${id}.html`)
}

/** The file's strong ETag (bare) and stat, null when it does not exist. Hashes only when size/mtime moved. */
export async function proposalInfo(config: ResolvedConfig, id: string): Promise<ProposalFileInfo | null> {
  const file = proposalFile(config, id)
  let st
  try {
    st = await fs.stat(file)
  } catch {
    etagCache.delete(file)
    return null
  }
  if (!st.isFile()) return null
  const key = `${st.ino}:${st.size}:${st.mtimeMs}`
  const hit = etagCache.get(file)
  if (hit && hit.key === key) return { id, etag: hit.etag, size: hit.size, mtime: hit.mtime }
  let data: Buffer
  try {
    data = await fs.readFile(file)
  } catch {
    return null
  }
  const entry = { key, etag: contentEtag(data), size: st.size, mtime: st.mtime.toISOString() }
  etagCache.set(file, entry)
  return { id, etag: entry.etag, size: entry.size, mtime: entry.mtime }
}

/** Every proposal file (ids that pass PROPOSAL_ID), sorted by id. */
export async function listProposalFiles(config: ResolvedConfig): Promise<ProposalFileInfo[]> {
  const names = await fs.readdir(config.proposalsDir).catch(() => [] as string[])
  const ids = names
    .filter((n) => n.endsWith(".html"))
    .map((n) => n.slice(0, -5))
    .filter((id) => PROPOSAL_ID.test(id))
    .sort()
  const out: ProposalFileInfo[] = []
  for (const id of ids) {
    const info = await proposalInfo(config, id)
    if (info) out.push(info)
  }
  return out
}

// ── writes ───────────────────────────────────────────────────────────────────

const locks = new Map<string, Promise<unknown>>()

/** Writes to one proposal run one at a time (the If-Match check and the write must not interleave). */
export function withProposalLock<T>(config: ResolvedConfig, id: string, fn: () => Promise<T>): Promise<T> {
  const key = proposalFile(config, id)
  const prev = locks.get(key) ?? Promise.resolve()
  const run = prev.then(fn, fn)
  const tail = run.catch(() => {})
  locks.set(key, tail)
  void tail.then(() => {
    if (locks.get(key) === tail) locks.delete(key)
  })
  return run
}

/** proposal file → the etag last announced to the open boards (null = deleted). */
const announced = new Map<string, string | null>()

/** Writes the (already sanitized) document atomically; returns its etag and records it as announced. */
export async function writeProposalFile(config: ResolvedConfig, id: string, html: string): Promise<string> {
  const file = proposalFile(config, id)
  await writeFileAtomic(file, html)
  const etag = contentEtag(html)
  announced.set(file, etag)
  return etag
}

export async function deleteProposalFile(config: ResolvedConfig, id: string): Promise<void> {
  const file = proposalFile(config, id)
  await fs.rm(file, { force: true })
  etagCache.delete(file)
  announced.set(file, null)
}

/** Where deleted proposals go (gitignored outDir): `<outDir>/proposals-trash/<id>-<time>.html`. */
export function proposalTrashDir(config: ResolvedConfig): string {
  return join(config.outDir, "proposals-trash")
}

/** Delete a proposal document, keeping a copy in the trash (anyone on a shared network can delete). */
export async function trashProposalFile(config: ResolvedConfig, id: string): Promise<void> {
  const file = proposalFile(config, id)
  try {
    const dir = proposalTrashDir(config)
    await fs.mkdir(dir, { recursive: true })
    await fs.copyFile(file, join(dir, `${id}-${new Date().toISOString().replace(/[:.]/g, "-")}.html`))
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") console.warn(`[serve] could not keep a copy of proposal ${id} before deleting it: ${(err as Error).message}`)
  }
  await deleteProposalFile(config, id)
}

/** Seeds the announced etags at start, so the watcher compares against what boards already have. */
export async function primeProposalEtags(config: ResolvedConfig): Promise<void> {
  for (const info of await listProposalFiles(config)) {
    const file = proposalFile(config, info.id)
    if (!announced.has(file)) announced.set(file, info.etag)
  }
}

/**
 * For the file watcher: proposal `id` changed on disk — its etag (null = deleted) when that version was
 * not announced yet, undefined for the server's own writes.
 */
export async function proposalChangedOnDisk(config: ResolvedConfig, id: string): Promise<string | null | undefined> {
  const file = proposalFile(config, id)
  const etag = (await proposalInfo(config, id))?.etag ?? null
  if (announced.has(file) ? announced.get(file) === etag : etag === null) return undefined
  announced.set(file, etag)
  return etag
}
