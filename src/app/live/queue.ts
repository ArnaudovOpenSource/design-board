/**
 * Live story documents are whole Storybook previews on the board's main thread (same origin): booting
 * one is seconds of script. So few are live at once (the entered and selected frames first) and they
 * boot one at a time — the thumbnail stays up meanwhile.
 */
import type { Store } from "../store/contract"

/** Live story frames mounted at once (captured frames keep the canvas budget). */
export const LIVE_STORY_BUDGET = 4
/** Longest a booting story holds the boot slot. */
const BOOT_MS = 12_000

export function capLiveStories(live: Set<string>, st: Pick<Store, "nodes" | "entered" | "selection">): Set<string> {
  const isStory = (id: string) => id.startsWith("live:")
  const stories = [...live].filter(isStory)
  if (stories.length <= LIVE_STORY_BUDGET) return live
  const first = stories.filter((id) => id === st.entered || st.selection.includes(id))
  const keep = new Set([...first, ...stories.filter((id) => !first.includes(id))].slice(0, LIVE_STORY_BUDGET))
  return new Set([...live].filter((id) => !isStory(id) || keep.has(id)))
}

interface Waiter {
  grant: () => void
  done: boolean
}
const queue: Waiter[] = []
let holder: Waiter | null = null
let timer: ReturnType<typeof setTimeout> | undefined

function next(): void {
  clearTimeout(timer)
  holder = null
  while (queue.length) {
    const w = queue.shift()!
    if (w.done) continue
    holder = w
    timer = setTimeout(() => release(w), BOOT_MS)
    w.grant()
    return
  }
}
function release(w: Waiter): void {
  w.done = true
  if (holder === w) next()
}

/** Wait for the boot slot; `priority` (entered / selected) jumps the queue. Returns the release. */
export function acquireBootSlot(grant: () => void, priority = false): () => void {
  const w: Waiter = { grant, done: false }
  if (priority) queue.unshift(w)
  else queue.push(w)
  if (!holder) next()
  return () => release(w)
}
