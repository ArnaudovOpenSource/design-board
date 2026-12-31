/**
 * Token sets (board.tokenSets) → overrideCss for the active set, and server re-renders of the
 * frames on the current page under that CSS (renderedThumbs).
 *
 * overrideCss is derived: a store subscription recomputes it whenever the board doc, the active set,
 * tokens.json or the manifest change — so a board loaded with an active set, an undo of the board doc,
 * or an edit in the Tokens panel all repaint every live frame the same way.
 *
 * The active set is PER PERSON (docs/COLLAB.md §6): `activeSet` lives in localStorage
 * ("loupe:active-set:<project>"), never in board.json. The legacy shared `board.activeTokenSet` is only
 * read as the default for someone who never picked a set on this board.
 */
import type { TokenSet } from "../../../shared/types"
import { newId, nodeId, parseRef, pictureKey, proposalOf } from "../../../shared/ids"
import { postRender } from "../../lib/api"
import { buildOverrideCss } from "../../lib/overrides"
import { undoToast } from "../../shell/state"
import type { CanvasNode, Store, TokensSlice } from "../contract"
import type { SliceCreator } from "./_types"
import { uniqueSetName } from "../../../shared/token-sets"

const RENDER_DEBOUNCE = 600
const RENDER_CONCURRENCY = 2
/** Re-renders stand in for thumbnails until the node goes live: 960 px is plenty below live zooms and a
 *  fraction of a full 1440 × 5000 bitmap. */
const RENDER_MAX_W = 960

/** "  #FFF " ≈ "#fff": an override typed back to the captured value is no override. */
function sameValue(a: string, b: string): boolean {
  return a.trim().replace(/\s+/g, " ").toLowerCase() === b.trim().replace(/\s+/g, " ").toLowerCase()
}

function activeSet(s: Store): TokenSet | null {
  const id = s.activeSet
  return id ? (s.board.tokenSets.find((t) => t.id === id) ?? null) : null
}

// ── per-person active set (localStorage) ──────────────────────────────────────────────────────────

const ACTIVE_KEY = "loupe:active-set:"

/** The set this person last picked on this board: a set id, null (captured tokens) or undefined (never picked). */
function readActiveSet(project: string | undefined): string | null | undefined {
  if (!project) return undefined
  try {
    const raw = localStorage.getItem(ACTIVE_KEY + project)
    if (!raw) return undefined
    const v = JSON.parse(raw) as { id?: unknown }
    return typeof v?.id === "string" ? v.id : v?.id === null ? null : undefined
  } catch {
    return undefined
  }
}

function writeActiveSet(project: string | undefined, id: string | null): void {
  if (!project) return
  try {
    localStorage.setItem(ACTIVE_KEY + project, JSON.stringify({ id }))
  } catch {
    // private mode / quota: the choice lasts for this session
  }
}

/** Render key of a canvas node: frame id, or `proposal:<id>` for proposal frames. */
function renderKey(n: CanvasNode): string | null {
  if (n.kind === "frame") return pictureKey(n)
  if (n.kind === "clip") return n.frame
  return null
}

export const createTokensSlice: SliceCreator<TokensSlice> = (set, get, api) => {
  // ── re-render queue (module state: not part of the persisted or rendered store) ──
  const r = {
    css: "",
    /** id of the set the current batch renders (renders of another set are never shown) */
    set: null as string | null,
    queue: [] as string[],
    queued: new Set<string>(),
    done: new Set<string>(),
    failed: new Set<string>(),
    inflight: new Map<string, AbortController>(),
    timer: 0 as unknown as ReturnType<typeof setTimeout>,
    total: 0,
  }
  /** render key → the token set it was rendered with */
  const renderSet = new Map<string, string | null>()

  const isProposalKey = (k: string) => k.startsWith("proposal:")

  /** Progress describes token-set renders only (plain proposal thumbnails render silently). */
  const progress = () => {
    if (!r.css) {
      if (get().renderProgress) set({ renderProgress: null })
      return
    }
    const running = r.inflight.size > 0 || r.queue.length > 0
    set({ renderProgress: r.total ? { total: r.total, done: r.done.size, failed: r.failed.size, running } : null })
  }

  /** Drop (and later revoke) rendered thumbnails whose key fails `keep`. */
  const dropRenders = (keep: (key: string) => boolean) => {
    const cur = get().renderedThumbs
    const next: Record<string, string> = {}
    const revoke: string[] = []
    for (const [k, u] of Object.entries(cur)) {
      if (keep(k)) next[k] = u
      else {
        revoke.push(u)
        renderSet.delete(k)
      }
    }
    if (!revoke.length) return
    set({ renderedThumbs: next })
    for (const u of revoke) setTimeout(() => URL.revokeObjectURL(u), 2000)
  }

  const setThumb = (key: string, url: string | null) => {
    const cur = get().renderedThumbs
    const old = cur[key]
    if (old === url) return
    const next = { ...cur }
    if (url) {
      next[key] = url
      renderSet.set(key, isProposalKey(key) ? null : r.set)
    } else {
      delete next[key]
      renderSet.delete(key)
    }
    set({ renderedThumbs: next })
    if (old) setTimeout(() => URL.revokeObjectURL(old), 2000) // let the canvas swap first
  }

  /**
   * Render keys of the current page. Without an active set only proposals need one: captured frames
   * have their capture thumbnails, while a proposal's file changes as it is edited.
   */
  const pageKeys = (): string[] => {
    const out: string[] = []
    const seen = new Set<string>()
    for (const n of get().nodes) {
      // tweak: a frame bound to a token set renders with that set (tweak/renders.ts), not the active one
      if (n.kind === "frame" && n.tokenSet && !n.proposal) continue
      const k = renderKey(n)
      if (!k || seen.has(k) || (!r.css && !isProposalKey(k))) continue
      seen.add(k)
      out.push(k)
    }
    return out
  }

  const enqueue = (keys: string[]) => {
    let added = 0
    for (const k of keys) {
      if (r.queued.has(k) || r.done.has(k) || r.inflight.has(k)) continue
      r.queue.push(k)
      r.queued.add(k)
      added++
    }
    r.total += added
    if (added) progress()
    pump()
  }

  /** Next key: one whose node is visible first, then declared order. */
  const pickNext = (): string | undefined => {
    if (!r.queue.length) return undefined
    const visible = new Set(get().visible)
    let idx = -1
    if (visible.size) {
      const keyNodes = new Map<string, string[]>()
      for (const n of get().nodes) {
        const k = renderKey(n)
        if (k) keyNodes.set(k, [...(keyNodes.get(k) ?? []), n.id])
      }
      idx = r.queue.findIndex((k) => (keyNodes.get(k) ?? []).some((id) => visible.has(id)))
    }
    if (idx < 0) idx = 0
    const [k] = r.queue.splice(idx, 1)
    r.queued.delete(k)
    return k
  }

  const widthOf = (key: string): number | undefined => {
    const s = get()
    let frame = key
    if (key.startsWith("proposal:")) {
      const p = s.board.proposals.find((x) => x.id === proposalOf(key))
      if (!p) return undefined
      const at = parseRef(key).width
      frame = (at && p.sizes?.find((z) => z.w === at)?.frame) || p.source
    }
    const w = s.manifest?.frames.find((f) => f.id === frame)?.width
    return w ? Math.min(w, RENDER_MAX_W) : undefined
  }

  const pump = () => {
    while (r.inflight.size < RENDER_CONCURRENCY) {
      const key = pickNext()
      if (!key) break
      const css = r.css
      const ctrl = new AbortController()
      r.inflight.set(key, ctrl)
      const body = key.startsWith("proposal:")
        ? { proposal: proposalOf(key)!, at: parseRef(key).width, css, width: widthOf(key) }
        : { frame: key, css, width: widthOf(key) }
      postRender(body, ctrl.signal)
        .then((blob) => {
          if (ctrl.signal.aborted || r.css !== css) return
          r.done.add(key)
          setThumb(key, URL.createObjectURL(blob))
        })
        .catch((err) => {
          if (ctrl.signal.aborted || r.css !== css) return
          r.failed.add(key)
          r.done.add(key)
          // never keep showing a render made with other values: back to the captured thumbnail
          if (!isProposalKey(key)) setThumb(key, null)
          console.warn(`[design-board] re-render failed for ${key}:`, err instanceof Error ? err.message : err)
        })
        .finally(() => {
          if (r.inflight.get(key) === ctrl) r.inflight.delete(key)
          if (r.css === css) {
            progress()
            pump()
          }
        })
    }
    progress()
  }

  /** Start over for a new CSS: cancel stale work, then queue the page (visible first). */
  const startBatch = (css: string) => {
    for (const c of r.inflight.values()) c.abort()
    r.inflight.clear()
    r.queue = []
    r.queued.clear()
    r.done.clear()
    r.failed.clear()
    r.total = 0
    r.css = css
    const setId = css ? get().activeSet : null
    // another set (or none): its frame renders must not stand in for this one's, not even until the
    // new renders arrive — the captured thumbnail shows meanwhile. Edits of the same set keep the
    // previous render until its replacement is in (no flicker while dragging a slider).
    if (!css || setId !== r.set) dropRenders((k) => isProposalKey(k))
    r.set = setId
    enqueue(pageKeys())
    progress()
  }

  /** A proposal file changed: its render is stale (abort one in flight, render again if on this page). */
  const invalidateProposal = (id: string) => {
    const sizes = get().board.proposals.find((p) => p.id === id)?.sizes ?? []
    for (const key of [nodeId.proposal(id), ...sizes.slice(1).map((z) => nodeId.proposalAt(id, z.w))]) invalidate(key)
  }
  const invalidate = (key: string) => {
    const c = r.inflight.get(key)
    if (c) {
      c.abort()
      r.inflight.delete(key)
    }
    r.done.delete(key)
    r.failed.delete(key)
    if (pageKeys().includes(key)) enqueue([key])
  }

  // ── derive overrideCss + drive renders from store changes ──
  let lastSet: TokenSet | null | undefined
  let lastTokens: unknown
  let lastThemes: unknown
  /** A (re)loaded board: this person's last set on it, else the legacy shared field, if that set exists. */
  const restoreActive = () => {
    const s = get()
    const stored = readActiveSet(s.project?.name)
    const want = stored !== undefined ? stored : s.board.activeTokenSet
    const id = want && s.board.tokenSets.some((t) => t.id === want) ? want : null
    if (id !== s.activeSet) set({ activeSet: id })
  }

  api.subscribe((s, prev) => {
    if (s.status === "ready" && prev.status !== "ready") restoreActive()
    const cur = get()
    if (cur.board !== prev.board || cur.activeSet !== prev.activeSet || cur.tokens !== prev.tokens || cur.manifest !== prev.manifest) {
      // the active set was deleted (by anyone, or undone away): back to the captured tokens
      if (cur.activeSet && !cur.board.tokenSets.some((t) => t.id === cur.activeSet)) {
        set({ activeSet: null })
        return // the nested notification of that set() derives the CSS
      }
      const a = activeSet(cur)
      const themes = cur.manifest?.themes
      if (a !== lastSet || cur.tokens !== lastTokens || themes !== lastThemes) {
        lastSet = a
        lastTokens = cur.tokens
        lastThemes = themes
        const css = buildOverrideCss(a, cur.tokens, themes, Object.keys(cur.manifest?.locales ?? {}))
        if (css !== get().overrideCss) set({ overrideCss: css })
      }
    }
    const now = get()
    if (now.overrideCss !== prev.overrideCss) {
      clearTimeout(r.timer)
      // deactivating / switching sets clears at once; edits are debounced (sliders fire many changes)
      if (!now.overrideCss || now.activeSet !== r.set) {
        if (!now.overrideCss) startBatch("")
        else {
          dropRenders((k) => isProposalKey(k))
          r.timer = setTimeout(() => startBatch(get().overrideCss), RENDER_DEBOUNCE)
        }
      } else r.timer = setTimeout(() => startBatch(get().overrideCss), RENDER_DEBOUNCE)
    } else if (r.css === now.overrideCss && (now.nodes !== prev.nodes || now.page !== prev.page)) {
      if (now.page !== prev.page) {
        // renders of the page left behind: free the bitmaps (the server cache makes a revisit quick)
        const keep = new Set(pageKeys())
        dropRenders((k) => keep.has(k))
        for (const k of [...r.done]) if (!keep.has(k)) r.done.delete(k)
      }
      enqueue(pageKeys())
    } else if (now.visible !== prev.visible && r.queue.length) {
      pump()
    }
    if (now.proposalHtml !== prev.proposalHtml) {
      for (const id of Object.keys(now.proposalHtml)) if (now.proposalHtml[id] !== prev.proposalHtml[id]) invalidateProposal(id)
    }
    // collab (presence): a proposal file changed underneath (someone else saved it): its render is stale too
    if (now.proposalVersion !== prev.proposalVersion) {
      for (const id of Object.keys(now.proposalVersion)) if (now.proposalVersion[id] !== prev.proposalVersion[id]) invalidateProposal(id)
    }
    if (now.board.proposals !== prev.board.proposals) {
      const ids = new Set(now.board.proposals.map((p) => p.id))
      dropRenders((k) => !isProposalKey(k) || ids.has(proposalOf(k)!))
    }
  })

  const touch = (s: TokenSet) => {
    s.updatedAt = new Date().toISOString()
  }

  return {
    overrideCss: "",
    editingToken: null,
    setEditingToken: (editingToken) => set({ editingToken }),

    createTokenSet: (name, from) => {
      const id = newId("ts-")
      const now = new Date().toISOString()
      get().updateBoard(
        (d) => {
          const src = from ? d.tokenSets.find((t) => t.id === from) : undefined
          const ts: TokenSet = {
            id,
            name: uniqueSetName(d.tokenSets, name.trim() || "Untitled set"),
            overrides: src ? JSON.parse(JSON.stringify(src.overrides ?? {})) : {},
            createdAt: now,
            updatedAt: now,
          }
          if (src?.added && Object.keys(src.added).length) ts.added = JSON.parse(JSON.stringify(src.added))
          if (src?.description) ts.description = src.description
          d.tokenSets.push(ts)
        },
        { label: "New token set" },
      )
      return id
    },

    renameTokenSet: (id, name) =>
      void get().updateBoard(
        (d) => {
          const ts = d.tokenSets.find((t) => t.id === id)
          if (!ts || !name.trim()) return
          ts.name = uniqueSetName(d.tokenSets, name, id)
          touch(ts)
        },
        { label: "Rename token set" },
      ),

    deleteTokenSet: (id) => {
      const name = get().board.tokenSets.find((t) => t.id === id)?.name
      const wasActive = get().activeSet === id
      const entry = get().updateBoard(
        (d) => {
          d.tokenSets = d.tokenSets.filter((t) => t.id !== id)
          // legacy shared field: never leave it pointing at a deleted set
          if (d.activeTokenSet === id) d.activeTokenSet = null
        },
        { label: "Delete token set" },
      )
      if (wasActive) get().activateTokenSet(null)
      undoToast(`Token set “${name ?? "set"}” deleted`, entry, (e) => {
        const label = get().undoBoard(e)
        if (label && wasActive) get().activateTokenSet(id)
        return label
      })
    },

    // switching the set is a personal view choice (docs/COLLAB.md §6): localStorage, not board.json
    activeSet: null,
    activateTokenSet: (id) => {
      const s = get()
      const next = id && s.board.tokenSets.some((t) => t.id === id) ? id : null
      // following someone shows their set: it is not my choice to remember
      if (!s.following) writeActiveSet(s.project?.name, next)
      if (next !== s.activeSet) set({ activeSet: next })
    },

    setTokenValue: (setId, theme, name, value) =>
      void get().updateBoard(
        (d) => {
        const ts = d.tokenSets.find((t) => t.id === setId)
        if (!ts) return
        const entry = get().tokens?.tokens.find((t) => t.name === name)
        const captured = !!entry
        // a value typed back to (or undone to) the captured declaration is no override: "changed" stays honest
        if (value != null && entry?.values[theme] && sameValue(value, entry.values[theme].declared)) value = null
        const field: "overrides" | "added" = captured ? "overrides" : "added"
        const bucket = (ts[field] ??= {}) as Record<string, Record<string, string>>
        if (value == null) {
          if (bucket[theme]) {
            delete bucket[theme][name]
            if (!Object.keys(bucket[theme]).length) delete bucket[theme]
          }
          // a captured name may also linger in `added` from before a re-capture
          if (ts.added?.[theme]?.[name] != null) {
            delete ts.added[theme][name]
            if (!Object.keys(ts.added[theme]).length) delete ts.added[theme]
          }
        } else {
          ;(bucket[theme] ??= {})[name] = value
        }
        if (ts.added && !Object.keys(ts.added).length) delete ts.added
        touch(ts)
        },
        { label: `Edit ${name}`, coalesce: `token:${setId}:${theme}:${name}` },
      ),

    renderedThumbs: {},
    requestRender: (key) => {
      if (!key || (!r.css && !isProposalKey(key))) return
      enqueue([key])
    },
    renderProgress: null,
  }
}
