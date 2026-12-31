/**
 * extras.json — complete frames the board keeps besides the last capture (earlier versions). Written by the
 * capture and by the server: every change is a short read-modify-write under a lock file, never held longer
 * than the write itself.
 */
import { existsSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { writeJsonAtomic } from "../capture/fsutil"
import type { ExtrasFile, FrameMeta, Manifest } from "../shared/types"

const FILE = "extras.json"
const LOCK = ".extras.lock"
const STALE_MS = 10_000

export function readExtras(outDir: string): ExtrasFile {
  const file = join(outDir, FILE)
  if (!existsSync(file)) return { version: 1, frames: [] }
  try {
    const x = JSON.parse(readFileSync(file, "utf8")) as ExtrasFile
    return x && Array.isArray(x.frames) ? x : { version: 1, frames: [] }
  } catch (err) {
    // never start over from an empty list because of a half-readable file: that would lose the versions
    throw new Error(`extras.json cannot be read: ${err instanceof Error ? err.message : String(err)}`)
  }
}

export async function mutateExtras(outDir: string, recipe: (x: ExtrasFile) => void): Promise<ExtrasFile> {
  const lock = join(outDir, LOCK)
  for (let i = 0; ; i++) {
    try {
      writeFileSync(lock, String(process.pid), { flag: "wx" })
      break
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err
      try {
        if (Date.now() - statSync(lock).mtimeMs > STALE_MS) unlinkSync(lock)
      } catch {
        // gone meanwhile
      }
      if (i > 600) throw new Error("extras.json is locked by another program")
      await new Promise((r) => setTimeout(r, 25))
    }
  }
  try {
    const x = readExtras(outDir)
    recipe(x)
    await writeJsonAtomic(join(outDir, FILE), x, true)
    return x
  } finally {
    try {
      unlinkSync(lock)
    } catch {
      // already gone
    }
  }
}

/** Every frame of the board: the last capture, then the extras. */
export function allFrames(m: Manifest | null, x: ExtrasFile | null | undefined): FrameMeta[] {
  return [...(m?.frames ?? []), ...(x?.frames ?? [])]
}
