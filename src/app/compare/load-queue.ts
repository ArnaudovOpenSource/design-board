/**
 * One live frame document loads at a time in the Compare view (docs/COLLAB.md §8, §9). A frozen frame
 * is a whole page: parsing it, its style recalc and layout are long tasks on the board's main thread
 * (same-origin iframes share it), and the panes show the same frames — three panes asking for three
 * documents in the same frame is a 300 ms freeze. Each pane's LiveFrame waits for a slot here; a slot is
 * handed back when its document has loaded, or after SLOT_MS, whichever comes first (images keep
 * loading without the main thread). The thumbnail stays visible meanwhile, so the wait is invisible.
 * Leaf module: no store or React imports.
 */

/** Longest a loading document holds the slot. */
const SLOT_MS = 350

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
    timer = setTimeout(() => release(w), SLOT_MS)
    w.grant()
    return
  }
}

function release(w: Waiter): void {
  w.done = true
  if (holder === w) next()
}

/**
 * Wait for a load slot: `grant` runs when it is this document's turn. Returns the release function —
 * call it once the document loaded (or the frame unmounted); calling it again is harmless.
 */
export function acquireLoadSlot(grant: () => void): () => void {
  const w: Waiter = { grant, done: false }
  queue.push(w)
  if (!holder) next()
  return () => release(w)
}
