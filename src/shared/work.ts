/** State of work per screen (isomorphic). */
import type { BoardDoc, WorkState } from "./types"

export type WorkKey = WorkState | "todo"

export const WORK_STATES: { id: WorkKey; label: string }[] = [
  { id: "todo", label: "Not started" },
  { id: "progress", label: "In progress" },
  { id: "waiting", label: "Waiting for you" },
  { id: "approved", label: "Approved" },
]

export const workLabel = (s: WorkKey) => WORK_STATES.find((x) => x.id === s)!.label

export const workOf = (board: Pick<BoardDoc, "work">, key: string): WorkKey => board.work?.[key]?.state ?? "todo"

/** Mutates `d`. "todo" takes the entry away: not listed is not started. */
export function setWork(d: BoardDoc, key: string, state: WorkKey, by?: string, at = new Date().toISOString()): void {
  const work = { ...(d.work ?? {}) }
  if (state === "todo") delete work[key]
  else work[key] = { state, at, ...(by ? { by } : {}) }
  if (Object.keys(work).length) d.work = work
  else delete d.work
}

/** After "This one" the screen does not wait for the person any more. */
export function workAfterChoice(d: BoardDoc, screen: string | undefined, verdict: "yes" | "no" | null, by?: string): void {
  if (!screen) return
  const now = workOf(d, screen)
  if (verdict === "yes" && now === "waiting") setWork(d, screen, "progress", by)
  else if (verdict === null && now === "progress") setWork(d, screen, "waiting", by)
}
