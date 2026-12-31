/** File helpers for the capture engine: atomic writes and a byte counter for the run summary. */
import { randomBytes } from "node:crypto"
import { mkdir, rename, writeFile, unlink } from "node:fs/promises"
import { dirname } from "node:path"

/** Bytes written by this process (frames, assets, PNGs, JSON) — reported in the capture summary. */
export const written = { bytes: 0 }

/** Write via tmp + rename so a reader (the board server) never sees a half-written file. */
export async function writeAtomic(file: string, data: string | Uint8Array): Promise<number> {
  await mkdir(dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`
  try {
    await writeFile(tmp, data)
    await rename(tmp, file)
  } catch (err) {
    await unlink(tmp).catch(() => {})
    throw err
  }
  const n = typeof data === "string" ? Buffer.byteLength(data) : data.byteLength
  written.bytes += n
  return n
}

export async function writeJsonAtomic(file: string, value: unknown, pretty = false): Promise<number> {
  return writeAtomic(file, JSON.stringify(value, null, pretty ? 2 : undefined) + (pretty ? "\n" : ""))
}

/** A URL safe to print: origin + path, no query (signed URLs carry tokens) and no fragment. */
export function printableUrl(url: string): string {
  try {
    const u = new URL(url)
    return u.origin + u.pathname + (u.search ? "?…" : "")
  } catch {
    return url.slice(0, 80)
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

/** Run `fn` over `items` with at most `n` in flight. */
export async function mapLimit<T, R>(items: T[], n: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length)
  let next = 0
  const workers = Array.from({ length: Math.max(1, Math.min(n, items.length)) }, async () => {
    for (;;) {
      const i = next++
      if (i >= items.length) return
      out[i] = await fn(items[i], i)
    }
  })
  await Promise.all(workers)
  return out
}
