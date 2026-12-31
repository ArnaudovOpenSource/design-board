/** Choosing between options (isomorphic): one rule for the board, the server and the command line. */
import { parseRef } from "./ids"
import type { AgentStatus, FrameMeta, PickGroup, PickOption, Proposal } from "./types"

export const chosenOf = (g: PickGroup): PickOption | null => g.options.find((o) => o.verdict === "yes") ?? null
/** still to be judged: everything without a verdict while nothing is chosen */
export const openOf = (g: PickGroup): PickOption[] => (chosenOf(g) ? [] : g.options.filter((o) => !o.verdict))
/** the rest: refused by hand, or left behind when another one was chosen */
export const notChosenOf = (g: PickGroup): PickOption[] => {
  const yes = chosenOf(g)
  return g.options.filter((o) => (yes ? o !== yes : o.verdict === "no"))
}

export const pickName = (o: PickOption) => (o.title ? `${o.label}, ${o.title}` : o.label)

/** What an option lacks: a design is shown on the computer and on the phone. null = it has both. */
export function missingWidth(widths: readonly number[], phoneBelow = 768): "phone" | "computer" | null {
  const phone = widths.some((w) => w < phoneBelow)
  return phone && widths.some((w) => w >= phoneBelow) ? null : phone ? "computer" : "phone"
}

/** The widths an option is shown at. */
export function widthsOf(o: Pick<PickOption, "frames">, frames: readonly FrameMeta[], proposals: readonly Proposal[]): number[] {
  return o.frames.flatMap((ref) => {
    const r = parseRef(ref)
    if (r.width) return [r.width]
    const p = r.proposal ? proposals.find((x) => x.id === r.proposal) : undefined
    if (p?.sizes) return p.sizes.map((s) => s.w)
    const f = frames.find((x) => x.id === (p?.source ?? r.frame))
    return f ? [f.width] : []
  })
}

/** "This one" / "Not this" / take it back (null). Mutates `g`. */
export function judge(g: PickGroup, option: string, verdict: "yes" | "no" | null, by: string, at = new Date().toISOString()): void {
  for (const o of g.options) {
    if (o.id === option) {
      if (verdict) o.verdict = verdict
      else delete o.verdict
    } else if (verdict === "yes" && o.verdict === "yes") delete o.verdict
  }
  touch(g, by, at)
}

export function say(g: PickGroup, option: string, words: string, by: string, at = new Date().toISOString()): void {
  const o = g.options.find((x) => x.id === option)
  if (!o || (o.words ?? "") === words.trim()) return
  if (words.trim()) o.words = words.trim()
  else delete o.words
  touch(g, by, at)
}

function touch(g: PickGroup, by: string, at: string): void {
  g.updatedAt = at
  // nothing decided and nothing said any more: no request for the agent
  if (g.options.some((o) => o.verdict || o.words)) g.choice = { at, by }
  else delete g.choice
}

export function pickAgentStatus(g: PickGroup): AgentStatus {
  if (!g.choice) return "none"
  if (g.agentDone?.version === g.choice.at) return "answered"
  return g.agentAck?.version === g.choice.at ? "working" : "open"
}

/** The choice as the agent reads it. */
export function pickText(g: PickGroup): string {
  const line = (o: PickOption) => `${pickName(o)}${o.words ? `: ${o.words}` : ""}`
  const yes = chosenOf(g)
  const no = notChosenOf(g)
  const open = openOf(g)
  const lines = [g.title]
  if (yes) lines.push(`Chosen: ${line(yes)}`)
  else if (!open.length) lines.push("None of them.")
  if (no.length) lines.push(...no.map((o) => `Not chosen: ${line(o)}`))
  if (open.length) lines.push(...open.map((o) => `Not decided: ${line(o)}`))
  return lines.join("\n")
}
