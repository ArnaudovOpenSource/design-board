/**
 * Collaboration state of this tab (docs/COLLAB.md §2–§5): my identity, the push-channel connection,
 * the peers online, following and presenting. Live cursors are NOT here (they change 20×/s): they
 * live in a small store of their own (collab/cursors.ts).
 *
 * The session (collab/session.ts, started by <CollabRoot/>) writes connection / selfId / peers from
 * the socket and dispatches board / proposal / data events to the data and proposals slices; the
 * follow controller (collab/follow.ts) reacts to `following` / `presenting` and to the leader's
 * presence. This slice holds the state and validates the person's choices.
 */
import type { Identity, CollabSlice } from "../contract"
import type { SliceCreator } from "./_types"
import { newPersonId, pickColor, readIdentity, writeIdentity } from "../../collab/identity"

/** Presenting survives a reload of the presenter's tab (followers keep following through it). */
const PRESENTING_KEY = "loupe:presenting"

function readPresenting(): boolean {
  try {
    return globalThis.sessionStorage?.getItem(PRESENTING_KEY) === "1"
  } catch {
    return false
  }
}

function writePresenting(on: boolean): void {
  try {
    if (on) globalThis.sessionStorage?.setItem(PRESENTING_KEY, "1")
    else globalThis.sessionStorage?.removeItem(PRESENTING_KEY)
  } catch {
    // no sessionStorage: it lasts as long as the tab
  }
}

export const createCollabSlice: SliceCreator<CollabSlice> = (set, get) => ({
  me: readIdentity(),
  setIdentity: (patch) => {
    const taken = Object.values(get().peers).map((p) => p.color)
    const cur: Identity = get().me ?? { personId: newPersonId(), name: get().author, color: pickColor(taken) }
    const name = (patch.name ?? cur.name).trim().slice(0, 40) || cur.name
    const color = patch.color && /^#[0-9a-f]{6}$/i.test(patch.color) ? patch.color.toLowerCase() : cur.color
    const me: Identity = { personId: cur.personId, name, color }
    const prev = get().me
    if (prev && prev.name === me.name && prev.color === me.color) return
    writeIdentity(me)
    set({ me, author: name })
  },

  collabServer: null,
  connection: "off",
  selfId: null,
  peers: {},

  following: null,
  follow: (peerId) => {
    const s = get()
    if (peerId === s.following) return
    if (peerId) {
      const p = s.peers[peerId]
      // only other people's board tabs have a view to follow (not me, not my other tab, not the agent)
      if (!p || p.id === s.selfId || p.kind !== "board" || (s.me && p.personId === s.me.personId)) return
    }
    // following someone ends my own presentation; their prompt is answered
    if (peerId && s.presenting) writePresenting(false)
    set({
      following: peerId,
      ...(peerId && s.presenting ? { presenting: false } : {}),
      ...(peerId && s.presentPrompt === peerId ? { presentPrompt: null } : {}),
    })
  },

  presenting: readPresenting(),
  setPresenting: (presenting) => {
    if (get().presenting === presenting) return
    writePresenting(presenting)
    set({ presenting })
  },

  presentPrompt: null,
  dismissPresentPrompt: () => {
    if (get().presentPrompt) set({ presentPrompt: null })
  },
})
