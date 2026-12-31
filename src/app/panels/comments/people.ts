/**
 * Who is who in comments and notes (docs/COLLAB.md §2, §7): the agent (name + colour from the server,
 * DEFAULT_AGENT otherwise), whether an agent watch is connected, people's avatar colours (the identity
 * colour stamped on the item, else the colour of an online person with that name, else a name hash),
 * and the names worth highlighting / offering as @mentions.
 *
 * Selectors return values that only change when a name or colour does, so a presence patch (a peer
 * panning 2×/s) never re-renders comment pins or notes.
 */
import { useMemo } from "react"
import { DEFAULT_AGENT, type BoardDoc } from "../../../shared/types"
import { useStore } from "../../store"
import type { Store } from "../../store/contract"
import { avatarColor } from "./thread-utils"

export interface AgentInfo {
  name: string
  color: string
}

export function agentOf(s: Pick<Store, "collabServer">): AgentInfo {
  return s.collabServer?.agent ?? DEFAULT_AGENT
}

export function useAgent(): AgentInfo {
  return useStore((s) => s.collabServer?.agent ?? DEFAULT_AGENT)
}

/** true / false while the push channel is open (an agent peer = a running `design-board inbox --watch`);
 *  null when this board has no push channel, so nobody can tell. */
export function useAgentOnline(): boolean | null {
  return useStore((s) => (s.connection !== "open" ? null : Object.values(s.peers).some((p) => p.kind === "agent")))
}

const SEP_FIELD = "\u0001"
const SEP_ITEM = "\u0002"

/** me + the people online, as one string: "name␁color␂name␁color". */
function peopleSig(s: Store): string {
  const parts: string[] = []
  if (s.me) parts.push(s.me.name + SEP_FIELD + s.me.color)
  for (const p of Object.values(s.peers)) if (p.kind === "board" && p.name) parts.push(p.name + SEP_FIELD + p.color)
  return parts.join(SEP_ITEM)
}

export interface People {
  /** lowercased name → colour */
  colors: Map<string, string>
  /** display names (me first), unique case-insensitively */
  names: string[]
}

export function usePeople(): People {
  const sig = useStore(peopleSig)
  return useMemo(() => {
    const colors = new Map<string, string>()
    const names: string[] = []
    for (const part of sig ? sig.split(SEP_ITEM) : []) {
      const [name, color] = part.split(SEP_FIELD)
      const key = name.trim().toLowerCase()
      if (!key || colors.has(key)) continue
      colors.set(key, color)
      names.push(name.trim())
    }
    return { colors, names }
  }, [sig])
}

/** Avatar colour of an author: their stamped identity colour, an online person's, else a name hash. */
export function personColor(name: string, authorColor: string | undefined, people: People | Map<string, string>): string {
  const colors = people instanceof Map ? people : people.colors
  return authorColor || colors.get(name.trim().toLowerCase()) || avatarColor(name)
}

const authorsCache = new WeakMap<BoardDoc, string[]>()
const NOT_A_NAME = new Set(["", "?", "anonymous", "unknown"])

/** Everyone who wrote on the board (comments, notes, proposals) — cached per board document. */
export function boardAuthors(board: BoardDoc): string[] {
  let names = authorsCache.get(board)
  if (!names) {
    const seen = new Map<string, string>()
    const add = (n: string | undefined) => {
      const v = n?.trim()
      if (v && !NOT_A_NAME.has(v.toLowerCase()) && !seen.has(v.toLowerCase())) seen.set(v.toLowerCase(), v)
    }
    for (const t of board.comments ?? []) for (const m of t.messages) add(m.author)
    for (const n of board.notes ?? []) add(n.author)
    for (const p of board.proposals ?? []) add(p.author)
    names = [...seen.values()]
    authorsCache.set(board, names)
  }
  return names
}

/** Names to highlight as @mentions: the agent, me and the people online, plus (withAuthors) every author
 *  on the board. Re-renders only when that list changes, not on every board edit. */
export function useMentionNames(withAuthors = false): string[] {
  const agent = useAgent().name
  const people = usePeople()
  const authorsSig = useStore((s) => (withAuthors ? boardAuthors(s.board).join(SEP_ITEM) : ""))
  return useMemo(() => {
    const seen = new Set<string>()
    const out: string[] = []
    for (const n of [agent, ...people.names, ...(authorsSig ? authorsSig.split(SEP_ITEM) : [])]) {
      const k = n.toLowerCase()
      if (seen.has(k)) continue
      seen.add(k)
      out.push(n)
    }
    return out
  }, [agent, people, authorsSig])
}
