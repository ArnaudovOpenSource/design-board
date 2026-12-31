/**
 * Live cursors of the other people (docs/COLLAB.md §4): world px on the sender's page, up to 20×/s
 * per person. A tiny store of its own, so cursor traffic never touches the main store (nodes, board,
 * peers): each cursor element subscribes to one peer and moves with a CSS transform.
 */
import { create } from "zustand"

export interface Cursor {
  page: string | null
  /** world px on `page` */
  x: number
  y: number
  /** performance.now() of the last move */
  at: number
}

interface CursorStore {
  byPeer: Record<string, Cursor>
  /** a `cursor` message: x/y null = the pointer left their canvas */
  move(id: string, page: string | null, x: number | null, y: number | null): void
  drop(id: string): void
  clear(): void
}

export const useCursors = create<CursorStore>()((set) => ({
  byPeer: {},
  move: (id, page, x, y) =>
    set((s) => {
      if (x == null || y == null || !Number.isFinite(x) || !Number.isFinite(y)) {
        if (!s.byPeer[id]) return s
        const byPeer = { ...s.byPeer }
        delete byPeer[id]
        return { byPeer }
      }
      return { byPeer: { ...s.byPeer, [id]: { page, x, y, at: performance.now() } } }
    }),
  drop: (id) =>
    set((s) => {
      if (!s.byPeer[id]) return s
      const byPeer = { ...s.byPeer }
      delete byPeer[id]
      return { byPeer }
    }),
  clear: () => set((s) => (Object.keys(s.byPeer).length ? { byPeer: {} } : s)),
}))
