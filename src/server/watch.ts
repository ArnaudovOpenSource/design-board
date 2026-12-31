/**
 * Watches the files other processes write (docs/COLLAB.md §3): outDir (manifest/tokens/audit/
 * components → `data`), board.json (git pull, hand edit → `board`), proposalsDir (`proposal`).
 * Debounced 500 ms; compares content hashes so the server's own writes are not announced twice
 * (board.json and proposals: the stores record what the server wrote; data files: the last hash seen).
 * A directory that does not exist yet (no capture, no proposal so far) is picked up when it appears.
 */
import { createHash } from "node:crypto"
import { watch, promises as fs, type FSWatcher } from "node:fs"
import { basename, dirname, join } from "node:path"
import type { DataFile, ResolvedConfig } from "../shared/types"
import { PROPOSAL_ID, boardChangedOnDisk } from "./board-store"
import { primeProposalEtags, proposalChangedOnDisk } from "./proposal-store"

export type WatchEvent = { kind: "data"; what: DataFile[] } | { kind: "board"; rev?: string } | { kind: "proposal"; id: string; etag?: string | null }

export interface WatchOptions {
  /** quiet time before a change is announced (500 ms) */
  debounceMs?: number
}

const DATA_FILES: Record<string, DataFile> = { "manifest.json": "manifest", "tokens.json": "tokens", "audit.json": "audit", "components.json": "components", "extras.json": "extras" }
/** a burst of writes (a capture finishing) is announced at the latest after this long */
const MAX_WAIT_MS = 3_000
/** a missing directory is looked for again this often */
const RETRY_MS = 5_000

/** fs.watch on a directory that may not exist yet (or may be replaced); `onName(null)` = something changed. */
function watchDir(dir: string, onName: (name: string | null) => void): () => void {
  let watcher: FSWatcher | null = null
  let timer: NodeJS.Timeout | null = null
  let stopped = false
  const retry = () => {
    if (stopped || timer) return
    timer = setTimeout(() => {
      timer = null
      start()
    }, RETRY_MS)
    timer.unref?.()
  }
  const start = () => {
    if (stopped) return
    try {
      watcher = watch(dir, { persistent: false }, (_event, name) => onName(typeof name === "string" ? name : name ? String(name) : null))
      watcher.on("error", () => {
        watcher?.close()
        watcher = null
        retry()
      })
      // the directory appeared since the last look: whatever is in it may be new
      onName(null)
    } catch {
      watcher = null
      retry()
    }
  }
  start()
  return () => {
    stopped = true
    if (timer) clearTimeout(timer)
    watcher?.close()
  }
}

/** A trailing debounce with a maximum wait. */
function debounced(fn: () => void, ms: number): () => void {
  let timer: NodeJS.Timeout | null = null
  let first = 0
  return () => {
    const now = Date.now()
    if (!timer) first = now
    else clearTimeout(timer)
    const wait = Math.max(0, Math.min(ms, first + MAX_WAIT_MS - now))
    timer = setTimeout(() => {
      timer = null
      fn()
    }, wait)
    timer.unref?.()
  }
}

async function hashFile(file: string): Promise<string | null> {
  try {
    return createHash("sha1").update(await fs.readFile(file)).digest("hex")
  } catch {
    return null
  }
}

/** Returns a function that stops watching. Errors reading a file are logged and skipped, never thrown. */
export function watchSources(config: ResolvedConfig, onChange: (e: WatchEvent) => void, opts: WatchOptions = {}): () => void {
  const wait = opts.debounceMs ?? 500
  const stops: (() => void)[] = []
  let stopped = false
  const emit = (e: WatchEvent) => {
    if (!stopped) onChange(e)
  }
  const report = (what: string) => (err: unknown) => console.warn(`[serve] watch ${what}: ${err instanceof Error ? err.message : String(err)}`)

  // ── data files ──
  const dataHashes = new Map<DataFile, string | null>()
  const dataReady = (async () => {
    for (const [name, kind] of Object.entries(DATA_FILES)) dataHashes.set(kind, await hashFile(join(config.outDir, name)))
  })()
  const pendingData = new Set<string>()
  const flushData = debounced(() => {
    const names = [...pendingData]
    pendingData.clear()
    void (async () => {
      await dataReady
      const what: DataFile[] = []
      for (const name of names) {
        const kind = DATA_FILES[name]
        const hash = await hashFile(join(config.outDir, name))
        if (hash === null || hash === dataHashes.get(kind)) continue
        dataHashes.set(kind, hash)
        what.push(kind)
      }
      if (what.length) emit({ kind: "data", what })
    })().catch(report("data files"))
  }, wait)
  stops.push(
    watchDir(config.outDir, (name) => {
      if (name === null) for (const n of Object.keys(DATA_FILES)) pendingData.add(n)
      else if (DATA_FILES[name]) pendingData.add(name)
      else return
      flushData()
    }),
  )

  // ── board.json ──
  const boardName = basename(config.boardFile)
  const flushBoard = debounced(() => {
    void boardChangedOnDisk(config)
      .then((rev) => {
        if (rev) emit({ kind: "board", rev })
      })
      .catch(report("board.json"))
  }, wait)
  stops.push(
    watchDir(dirname(config.boardFile), (name) => {
      if (name === null || name === boardName) flushBoard()
    }),
  )

  // ── proposals ──
  const proposalsReady = primeProposalEtags(config).catch(report("proposals"))
  const pendingProposals = new Set<string>()
  let rescan = false
  const flushProposals = debounced(() => {
    const ids = [...pendingProposals]
    const all = rescan
    pendingProposals.clear()
    rescan = false
    void (async () => {
      await proposalsReady
      if (all) {
        const names = await fs.readdir(config.proposalsDir).catch(() => [] as string[])
        for (const n of names) if (n.endsWith(".html")) ids.push(n.slice(0, -5))
      }
      for (const id of new Set(ids)) {
        if (!PROPOSAL_ID.test(id)) continue
        const etag = await proposalChangedOnDisk(config, id)
        if (etag !== undefined) emit({ kind: "proposal", id, etag })
      }
    })().catch(report("proposals"))
  }, wait)
  stops.push(
    watchDir(config.proposalsDir, (name) => {
      if (name === null) rescan = true
      else if (name.endsWith(".html")) pendingProposals.add(name.slice(0, -5))
      else return
      flushProposals()
    }),
  )

  return () => {
    stopped = true
    for (const stop of stops) stop()
  }
}
