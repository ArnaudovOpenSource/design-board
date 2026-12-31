/**
 * Proposals: editable copies of captured frames (proposalsDir/<id>.html, committed with the board).
 *   createProposal  POST /api/proposals → the server copies the frame file; the Proposal goes into the board doc
 *   saveProposal    PUT  /api/proposals/<id> (text/html) — serialized per proposal so saves never reorder
 *   deleteProposal  DELETE /api/proposals/<id> + remove it from the board doc
 * proposalVersion bumps whenever the file changed underneath a live frame (so it reloads) — but not for
 * saves coming from the live editor itself, which already shows the new state.
 *
 * Collab (docs/COLLAB.md §6): every save sends the etag of the version being edited (If-Match). The
 * etags come from create / save responses, from `proposal` push events, from GET /api/proposals after
 * every (re)connect (syncProposalEtags) and, for a proposal entered before any of those, from a HEAD.
 *  - A `proposal` event from someone else reloads the live frame (and its render) — unless I am inside
 *    that proposal with unsaved edits: then my etag stays at the version I started from, so my next
 *    save conflicts instead of silently overwriting theirs.
 *  - A 409 sets `proposalConflict`; <ConflictDialog/> (collab/dialogs.tsx) asks: Load theirs (drop my
 *    edit, reload) · Keep mine (save again over theirs) · Save mine as a copy (a new proposal from the
 *    same source with my HTML; the original shows theirs). While the dialog is up, further autosaves of
 *    that proposal are held (the newest becomes "mine"), never written. Nothing is overwritten without
 *    that choice.
 */
import { nodeId, proposalOf } from "../../../shared/ids"
import type { ProposalConflict } from "../../../shared/types"
import { ApiError, deleteProposalFile, listProposalFiles, postProposal, proposalEtag as headEtag, putProposal } from "../../lib/api"
import type { ProposalConflictState, ProposalsSlice } from "../contract"
import { drawingSaved } from "../../designs/saved"
import type { SliceCreator } from "./_types"

/** The editor's "unsaved edits" check, registered by the collab session (this slice may not import the
 *  editor: lib/dom-edit imports the store). */
let unsavedCheck: (id: string) => boolean = () => false

export function registerUnsavedCheck(fn: (id: string) => boolean): void {
  unsavedCheck = fn
}

/** A save that met someone else's newer version: the conflict dialog decides what happens to it. */
export class ProposalConflictError extends Error {
  constructor(readonly by?: string) {
    super(`${by ?? "Someone else"} saved this proposal meanwhile — choose a version`)
    this.name = "ProposalConflictError"
  }
}

export const createProposalsSlice: SliceCreator<ProposalsSlice> = (set, get, api) => {
  const chains = new Map<string, Promise<void>>()
  /** saves of a proposal on the wire */
  const writing = new Map<string, number>()
  /** html the person threw away with "Load theirs": a late autosave of exactly that is dropped */
  const discarded = new Map<string, string>()
  /** conflicts of other proposals that wait behind the one in the dialog */
  const queued: ProposalConflictState[] = []
  /** who wrote a proposal file last, from push events (board.json's updatedBy lags behind the file) */
  const writers = new Map<string, string>()

  const bump = (id: string) => set((s) => ({ proposalVersion: { ...s.proposalVersion, [id]: (s.proposalVersion[id] ?? 0) + 1 } }))

  const setEtag = (id: string, etag: string | null) =>
    set((s) => {
      if ((s.proposalEtag[id] ?? null) === etag) return {}
      const proposalEtag = { ...s.proposalEtag }
      if (etag) proposalEtag[id] = etag
      else delete proposalEtag[id]
      return { proposalEtag }
    })

  const busy = (id: string) => (writing.get(id) ?? 0) > 0

  const conflictOf = (id: string, html: string, err: ApiError): ProposalConflictState => {
    const body = (err.body ?? {}) as Partial<ProposalConflict>
    const p = get().board.proposals.find((x) => x.id === id)
    const by = writers.get(id) ?? (typeof body.by === "string" && body.by ? body.by : p?.updatedBy && p.updatedBy !== get().author ? p.updatedBy : undefined)
    return { id, html, etag: typeof body.etag === "string" ? body.etag : "", by }
  }

  /** Show a conflict (or queue it behind the one on screen). */
  const raise = (c: ProposalConflictState) => {
    const open = get().proposalConflict
    if (!open || open.id === c.id) {
      set({ proposalConflict: open ? { ...c, etag: c.etag || open.etag, by: c.by ?? open.by } : c })
      return
    }
    const i = queued.findIndex((q) => q.id === c.id)
    if (i >= 0) queued[i] = c
    else queued.push(c)
  }

  /** A conflict of this proposal waits for the person: hold the save (it becomes "mine"). */
  const holdIfConflicted = (id: string, html: string): ProposalConflictState | null => {
    const open = get().proposalConflict
    if (open?.id === id) {
      set({ proposalConflict: { ...open, html } })
      return open
    }
    const q = queued.find((x) => x.id === id)
    if (q) {
      q.html = html
      return q
    }
    return null
  }

  // a proposal entered before its etag was known (created before this board loaded, no GET /api/proposals)
  api.subscribe((s, prev) => {
    const id = proposalOf(s.entered)
    if (s.entered === prev.entered || !id || s.proposalEtag[id]) return
    void headEtag(id)
      .then((e) => {
        if (e && !get().proposalEtag[id]) setEtag(id, e)
      })
      .catch(() => {})
  })

  return {
    proposalHtml: {},
    proposalVersion: {},
    proposalEtag: {},
    proposalConflict: null,

    createProposal: async (sourceFrame, title) => {
      const frame = get().manifest?.frames.find((f) => f.id === sourceFrame)
      const { proposal: p, etag } = await postProposal(sourceFrame, title?.trim() || frame?.title || undefined, { author: get().author })
      // proposals own a file: their board entries are not part of the board undo history (the server
      // registers it too; the insert is idempotent by id and the merge keeps one copy)
      get().updateBoard(
        (d) => {
          d.proposals = [...d.proposals.filter((x) => x.id !== p.id), p]
        },
        { history: false },
      )
      setEtag(p.id, etag)
      bump(p.id)
      return p.id
    },

    saveProposal: (id, html) => {
      const prev = chains.get(id) ?? Promise.resolve()
      const next = prev
        .catch(() => {})
        .then(async () => {
          // deleted meanwhile (or never added): writing now would resurrect an orphan file
          if (!get().board.proposals.some((p) => p.id === id)) return
          const held = holdIfConflicted(id, html)
          if (held) throw new ProposalConflictError(held.by)
          // the version the person chose to throw away ("Load theirs"): an autosave that was still pending
          if (discarded.get(id) === html) return
          writing.set(id, (writing.get(id) ?? 0) + 1)
          let etag: string | null
          try {
            etag = await putProposal(id, html, { etag: get().proposalEtag[id] })
          } catch (err) {
            if (err instanceof ApiError && err.status === 409) {
              const c = conflictOf(id, html, err)
              raise(c)
              throw new ProposalConflictError(c.by)
            }
            throw err
          } finally {
            writing.set(id, Math.max(0, (writing.get(id) ?? 1) - 1))
          }
          discarded.delete(id)
          setEtag(id, etag ?? get().proposalEtag[id] ?? null)
          const live = proposalOf(get().entered) === id
          set((s) => ({ proposalHtml: { ...s.proposalHtml, [id]: html } }))
          if (!live) bump(id)
          else if (get().board.proposals.find((p) => p.id === id)?.sizes) drawingSaved(id)
          const now = new Date().toISOString()
          const by = get().author
          get().updateBoard(
            (d) => {
              const p = d.proposals.find((x) => x.id === id)
              if (p) {
                p.updatedAt = now
                p.updatedBy = by
              }
            },
            { history: false },
          )
        })
      chains.set(id, next)
      return next
    },

    deleteProposal: async (id) => {
      const node = nodeId.proposal(id)
      // 1. off the board first: from here on autosaves of this proposal are skipped (saveProposal)
      get().updateBoard(
        (d) => {
          d.proposals = d.proposals.filter((p) => p.id !== id)
          delete d.positions[node]
        },
        { history: false },
      )
      const s = get()
      if (proposalOf(s.entered) === id) s.enter(null)
      if (s.selectedEl?.node === node) s.setSelectedEl(null)
      if (s.hoverEl?.node === node) s.setHoverEl(null)
      if (s.selection.includes(node)) s.select(s.selection.filter((x) => x !== node))
      // 2. a save already on the wire finishes first, then the file goes
      await (chains.get(id) ?? Promise.resolve()).catch(() => {})
      try {
        await deleteProposalFile(id)
      } catch (err) {
        if (!(err instanceof ApiError && err.status === 404)) throw err
      }
      chains.delete(id)
      writing.delete(id)
      discarded.delete(id)
      writers.delete(id)
      set((st) => {
        const proposalHtml = { ...st.proposalHtml }
        const proposalVersion = { ...st.proposalVersion }
        const proposalEtag = { ...st.proposalEtag }
        delete proposalHtml[id]
        delete proposalVersion[id]
        delete proposalEtag[id]
        return { proposalHtml, proposalVersion, proposalEtag }
      })
    },

    proposalChanged: (id, etag, by) => {
      if (by && by === get().selfId) return // my own save: its response already set the etag
      const writer = by ? get().peers[by]?.name : undefined
      if (writer) writers.set(id, writer)
      else writers.delete(id) // the CLI / a hand edit: the server's updatedBy knows better
      // inside it with unsaved edits (or a save on the wire): keep my base version — the next save
      // conflicts and asks, instead of silently overwriting theirs
      if (proposalOf(get().entered) === id && (unsavedCheck(id) || busy(id))) return
      setEtag(id, etag)
      if (etag) bump(id) // the live frame reloads the new file (and its render is redone)
    },

    resolveProposalConflict: async (choice) => {
      const c = get().proposalConflict
      if (!c) return
      set({ proposalConflict: queued.shift() ?? null })

      if (choice === "theirs") {
        discarded.set(c.id, c.html)
        const theirs = c.etag || (await headEtag(c.id).catch(() => null))
        setEtag(c.id, theirs)
        bump(c.id)
        return
      }

      if (choice === "mine") {
        // over their version (If-Match theirs): a save that lands after theirs conflicts again
        setEtag(c.id, c.etag || null)
        discarded.delete(c.id)
        await get().saveProposal(c.id, c.html)
        return
      }

      // a copy: a new proposal of the same source with my document; the original shows theirs
      const src = get().board.proposals.find((p) => p.id === c.id)
      if (!src) throw new Error("the proposal was deleted meanwhile")
      const { proposal: p, etag } = await postProposal(src.source, `${src.title} — my version`, { author: get().author, notes: src.notes, html: c.html })
      get().updateBoard(
        (d) => {
          d.proposals = [...d.proposals.filter((x) => x.id !== p.id), p]
        },
        { history: false },
      )
      // servers that ignore `html` copied the frozen frame: write my document into the copy
      const written = await putProposal(p.id, c.html, { etag })
      setEtag(p.id, written ?? etag)
      set((s) => ({ proposalHtml: { ...s.proposalHtml, [p.id]: c.html } }))
      bump(p.id)
      discarded.set(c.id, c.html)
      setEtag(c.id, c.etag || (await headEtag(c.id).catch(() => null)))
      bump(c.id)
      // carry on editing in my copy
      if (proposalOf(get().entered) === c.id) {
        get().enter(null)
        requestAnimationFrame(() => get().focusNode(nodeId.proposal(p.id), { enter: true }))
      }
    },

    syncProposalEtags: async () => {
      let files: Awaited<ReturnType<typeof listProposalFiles>>
      try {
        files = await listProposalFiles()
      } catch {
        return
      }
      if (!files) return
      const fill: Record<string, string> = {}
      const changed: { id: string; etag: string }[] = []
      const known = get().proposalEtag
      for (const f of files) {
        const mine = known[f.id]
        if (!mine) fill[f.id] = f.etag
        else if (mine !== f.etag && !busy(f.id)) changed.push(f)
      }
      if (Object.keys(fill).length) set((s) => ({ proposalEtag: { ...fill, ...s.proposalEtag } }))
      // saved while this board was not connected: like a push event (reload, unless I edit it)
      for (const f of changed) get().proposalChanged(f.id, f.etag, null)
    },
  }
}
