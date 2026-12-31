/**
 * App-level collaboration host (mounted once by App.tsx, after <Toasts/>): starts the session — the
 * push channel, this tab's presence, the follow controller (collab/session.ts) — once the board is
 * ready, the server has a channel and the person has an identity; and renders the app-wide overlays:
 * the first-visit identity dialog (docs/COLLAB.md §2), the "Mira is presenting" prompt (§5) and the
 * proposal conflict dialog (§6).
 * Without a channel (an older server: collab.ws null) nothing connects and the board keeps polling.
 */
import { useEffect } from "react"
import { useStore } from "../store"
import { useEditStore } from "../lib/dom-edit"
import { useCursors } from "./cursors"
import { ConflictDialog, IdentityDialog, PresentPrompt } from "./dialogs"
import { IDENTITY_KEY, readIdentity } from "./identity"
import { startSession } from "./session"

// Debugging / multi-browser tests, opt-in per browser: localStorage["loupe:debug"] = "1" exposes the
// stores as window.__loupe (nothing a person with devtools could not reach anyway). Merged into the
// dev handle main.tsx sets, at mount (after main.tsx ran).
function exposeDebugHandle(): void {
  try {
    if (window.localStorage?.getItem("loupe:debug") !== "1") return
    const w = window as unknown as { __loupe?: Record<string, unknown> }
    w.__loupe = Object.assign(w.__loupe ?? {}, { store: useStore, cursors: useCursors })
  } catch {
    // storage blocked
  }
}

export function CollabRoot() {
  const ready = useStore((s) => s.status === "ready")
  const hasIdentity = useStore((s) => !!s.me)
  const ws = useStore((s) => s.collabServer?.ws ?? null)

  useEffect(exposeDebugHandle, [])

  useEffect(() => {
    if (!ready || !hasIdentity || !ws) return
    return startSession(ws)
  }, [ready, hasIdentity, ws])

  // my name / colour changed in another tab of this browser: the same person, so this tab follows
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== IDENTITY_KEY) return
      const id = readIdentity()
      const me = useStore.getState().me
      // adopt it as stored (the first visit's dialog closes too); never mint another person id
      if (id && (!me || me.personId === id.personId) && (me?.name !== id.name || me?.color !== id.color)) useStore.setState({ me: id, author: id.name })
    }
    window.addEventListener("storage", onStorage)
    return () => window.removeEventListener("storage", onStorage)
  }, [])

  // a resolved conflict: the editor's "Save failed" from the refused save is history now
  useEffect(
    () =>
      useStore.subscribe((s, p) => {
        const done = p.proposalConflict
        if (!done || s.proposalConflict?.id === done.id) return
        const st = useEditStore.getState().byProposal[done.id]
        if (st?.error) useEditStore.setState((e) => ({ byProposal: { ...e.byProposal, [done.id]: { ...st, error: null } } }))
      }),
    [],
  )

  return (
    <>
      {ready && !hasIdentity && <IdentityDialog />}
      <PresentPrompt />
      <ConflictDialog />
    </>
  )
}
