/**
 * Where a token is painted from: census rows record the custom properties their matching rules (tv)
 * and inline style (iv) reference; an element uses --x when one of those IS --x or resolves to it
 * through token aliases (--color-primary: var(--primary)) in the frame's theme.
 */
import type { Manifest, TokensFile } from "../../../shared/types"
import { fetchCensus } from "../../lib/api"

export interface FrameUsage {
  frame: string
  els: string[]
}

/** Tokens that resolve to `name` (itself included) in a theme: the reverse of the alias closure. */
export function aliasesOf(name: string, theme: string, tokens: TokensFile | null): Set<string> {
  const refs = new Map<string, string[]>()
  for (const t of tokens?.tokens ?? []) {
    const v = t.values[theme] ?? Object.values(t.values)[0]
    if (!v?.declared?.includes("var(")) continue
    const out: string[] = []
    const re = /var\(\s*(--[\w-]+)/g
    let m: RegExpExecArray | null
    while ((m = re.exec(v.declared))) out.push(m[1])
    refs.set(t.name, out)
  }
  const result = new Set([name])
  let grew = true
  while (grew) {
    grew = false
    for (const [t, rs] of refs) if (!result.has(t) && rs.some((r) => result.has(r))) {
      result.add(t)
      grew = true
    }
  }
  return result
}

/**
 * Usages of a token, frame by frame (manifest order), loaded progressively: `onProgress` gets the
 * frames found so far and how many census files were read.
 */
export async function findUsages(
  name: string,
  manifest: Manifest,
  tokens: TokensFile | null,
  opts: { frames?: string[]; signal?: { cancelled: boolean }; onProgress?: (found: FrameUsage[], done: number, total: number) => void } = {},
): Promise<FrameUsage[]> {
  const ids = opts.frames ?? manifest.frames.map((f) => f.id)
  const byTheme = new Map<string, Set<string>>()
  const found: FrameUsage[] = []
  let done = 0
  let next = 0
  const order = new Map(ids.map((id, i) => [id, i]))
  const work = async () => {
    for (;;) {
      if (opts.signal?.cancelled) return
      const id = ids[next++]
      if (!id) return
      const f = manifest.frames.find((x) => x.id === id)
      const c = f ? await fetchCensus(id) : null
      done++
      if (c && f) {
        let aliases = byTheme.get(f.theme)
        if (!aliases) byTheme.set(f.theme, (aliases = aliasesOf(name, f.theme, tokens)))
        const els: string[] = []
        for (const r of c.rows) {
          const direct = [...(r.tv ?? []), ...(r.iv ?? [])]
          if (direct.some((d) => aliases!.has(d))) els.push(r.id)
        }
        if (els.length) {
          found.push({ frame: id, els })
          found.sort((a, b) => (order.get(a.frame) ?? 0) - (order.get(b.frame) ?? 0))
        }
      }
      opts.onProgress?.(found.slice(), done, ids.length)
    }
  }
  await Promise.all([work(), work(), work(), work()])
  return found
}
