/** Shell-only UI state that no other module needs to persist (overlays, transient toasts). */
import { create } from "zustand"

export interface Toast {
  id: number
  text: string
  tone?: "info" | "error"
  /** e.g. { label: "Undo", run } — the toast stays a little longer */
  action?: { label: string; run: () => void }
}

interface ShellState {
  shortcutsOpen: boolean
  setShortcutsOpen(open: boolean): void
  toasts: Toast[]
  toast(text: string, tone?: Toast["tone"], action?: Toast["action"]): void
  dismissToast(id: number): void
}

let seq = 0

export const useShell = create<ShellState>()((set, get) => ({
  shortcutsOpen: false,
  setShortcutsOpen: (shortcutsOpen) => set({ shortcutsOpen }),
  toasts: [],
  toast: (text, tone = "info", action) => {
    const id = ++seq
    set({ toasts: [...get().toasts.slice(-2), action ? { id, text, tone, action } : { id, text, tone }] })
    setTimeout(() => get().dismissToast(id), action ? 7000 : tone === "error" ? 6000 : 2600)
  },
  dismissToast: (id) => set({ toasts: get().toasts.filter((t) => t.id !== id) }),
}))

/** "Note deleted · Undo": the toast reverts exactly that board edit (whatever happened since). */
export function undoToast(text: string, entryId: string | undefined, undo: (id: string) => unknown): void {
  if (!entryId) return
  useShell.getState().toast(text, "info", { label: "Undo", run: () => void undo(entryId) })
}
