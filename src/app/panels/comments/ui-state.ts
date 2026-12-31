/**
 * Transient UI state of the annotation layer (not persisted in board.json, not part of the store
 * contract): the comment draft being composed, which note is in text-edit mode, panel filters.
 * A separate tiny zustand store so the shared store contract stays unchanged.
 */
import { create } from "zustand"
import type { CommentAnchor } from "../../../shared/types"

export interface CommentDraft {
  page: string
  anchor: CommentAnchor
}

export type ThreadFilter = "open" | "resolved" | "all"
export type ThreadScope = "page" | "all"

interface AnnoUi {
  /** show resolved threads as pins on the canvas */
  showResolved: boolean
  setShowResolved(v: boolean): void
  /** a pin being placed (comment tool click) — the composer is open on it */
  draft: CommentDraft | null
  setDraft(d: CommentDraft | null): void
  /** note in text-edit mode (set right after a note is created so the user can type at once) */
  editingNote: string | null
  setEditingNote(id: string | null): void
  filter: ThreadFilter
  setFilter(f: ThreadFilter): void
  scope: ThreadScope
  setScope(s: ThreadScope): void
  /** Comments panel: only threads (and notes) assigned to the agent */
  agentOnly: boolean
  setAgentOnly(v: boolean): void
  /** a pin to pulse briefly (after focusing a thread from the panel) */
  pulse: { thread: string; at: number } | null
  pulseThread(id: string): void
}

export const useAnnoUi = create<AnnoUi>()((set) => ({
  showResolved: false,
  setShowResolved: (showResolved) => set({ showResolved }),
  draft: null,
  setDraft: (draft) => set({ draft }),
  editingNote: null,
  setEditingNote: (editingNote) => set({ editingNote }),
  filter: "open",
  setFilter: (filter) => set({ filter }),
  scope: "page",
  setScope: (scope) => set({ scope }),
  agentOnly: false,
  setAgentOnly: (agentOnly) => set({ agentOnly }),
  pulse: null,
  pulseThread: (thread) => set({ pulse: { thread, at: Date.now() } }),
}))
