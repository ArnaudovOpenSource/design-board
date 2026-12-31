/**
 * Who is here (docs/COLLAB.md §4): the peers of the store grouped by person (one person with two tabs
 * is one avatar — the most recently active tab stands for them), labels for tooltips, and the
 * filters every presence view applies (never me, never my own other tabs).
 * Pure helpers over the store state; no React.
 */
import { DEFAULT_AGENT, type EditingRef, type Peer } from "../../shared/types"
import type { Store } from "../store/contract"

export interface Person {
  personId: string
  /** the tab that stands for the person (most recently active, awake first) */
  peer: Peer
  tabs: Peer[]
  agent: boolean
}

/** Peers that are other people (not this browser's identity — my other tabs are me). */
export function otherPeers(s: Pick<Store, "peers" | "me" | "selfId">): Peer[] {
  const mine = s.me?.personId
  const out: Peer[] = []
  for (const p of Object.values(s.peers)) {
    if (p.id === s.selfId || (mine && p.personId === mine)) continue
    out.push(p)
  }
  return out
}

function activeAt(p: Peer): number {
  const t = Date.parse(p.active || p.since || "")
  return Number.isFinite(t) ? t : 0
}

function sinceAt(p: Peer): number {
  const t = Date.parse(p.since || "")
  return Number.isFinite(t) ? t : 0
}

/** Everyone else, one entry per person: people in the order they joined, the agent last. */
export function people(s: Pick<Store, "peers" | "me" | "selfId">): Person[] {
  const by = new Map<string, Peer[]>()
  for (const p of otherPeers(s)) {
    const list = by.get(p.personId)
    if (list) list.push(p)
    else by.set(p.personId, [p])
  }
  const out: Person[] = []
  for (const [personId, tabs] of by) {
    const rep = [...tabs].sort((a, b) => Number(a.state.idle) - Number(b.state.idle) || activeAt(b) - activeAt(a))[0]
    out.push({ personId, peer: rep, tabs, agent: tabs.some((t) => t.kind === "agent") })
  }
  return out.sort((a, b) => Number(a.agent) - Number(b.agent) || Math.min(...a.tabs.map(sinceAt)) - Math.min(...b.tabs.map(sinceAt)))
}

/** Human peers (board tabs) that are not me — the ones with cursors, selections and cameras. */
export function boardPeers(s: Pick<Store, "peers" | "me" | "selfId">): Peer[] {
  return otherPeers(s).filter((p) => p.kind === "board")
}

export function pageTitle(s: Pick<Store, "manifest">, page: string | null | undefined): string | null {
  if (!page) return null
  return s.manifest?.pages.find((p) => p.id === page)?.title ?? page
}

export function agentInfo(s: Pick<Store, "collabServer">): { name: string; color: string } {
  return s.collabServer?.agent ?? DEFAULT_AGENT
}

export function sameEditing(a: EditingRef | null | undefined, b: EditingRef | null | undefined): boolean {
  return !!a && !!b && a.kind === b.kind && a.id === b.id
}

/** "Claude · watching the inbox" / "Claude · working on “make this button…”" */
export function agentActivity(s: Pick<Store, "board">, p: Peer): string {
  const e = p.state.editing
  if (!e) return "watching the inbox"
  if (e.kind === "thread") {
    const t = s.board.comments.find((c) => c.id === e.id)
    const text = t?.messages.find((m) => !m.agent)?.text?.replace(/\s+/g, " ").trim()
    return text ? `working on “${text.length > 42 ? `${text.slice(0, 40)}…` : text}”` : "working on a comment"
  }
  if (e.kind === "note") return "working on a note"
  if (e.kind === "proposal") {
    const pr = s.board.proposals.find((x) => x.id === e.id)
    return pr ? `editing “${pr.title}”` : "editing a proposal"
  }
  const ts = s.board.tokenSets.find((x) => x.id === e.id)
  return ts ? `editing “${ts.name}”` : "editing a token set"
}

/** Tooltip of a person's avatar. */
export function personLabel(s: Pick<Store, "manifest" | "board" | "following" | "selfId">, person: Person): string {
  const p = person.peer
  if (person.agent) return `${p.name} · ${agentActivity(s, p)}`
  const parts = [p.name]
  const title = pageTitle(s, p.state.page)
  if (title) parts.push(p.state.view === "compare" ? `${title} (comparing)` : title)
  if (p.state.idle) parts.push("idle")
  if (p.state.presenting) parts.push("presenting")
  if (s.selfId && person.tabs.some((t) => t.state.following === s.selfId)) parts.push("following you")
  const following = !!s.following && person.tabs.some((t) => t.id === s.following)
  return `${parts.join(" · ")} — ${following ? "click to stop following" : "click to follow"}`
}

/** The most readable short form of a name for a 12–24 px avatar. */
export function initial(name: string): string {
  const t = name.trim()
  return t ? [...t][0].toUpperCase() : "?"
}

const inkCache = new Map<string, string>()

/** White or near-black, whichever reads better on a person's colour (WCAG contrast of the two). */
export function inkOn(hex: string): string {
  const hit = inkCache.get(hex)
  if (hit) return hit
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim())
  let ink = "#ffffff"
  if (m) {
    const n = parseInt(m[1], 16)
    const lin = (v: number) => {
      const c = v / 255
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
    }
    const L = 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255)
    const onWhite = 1.05 / (L + 0.05)
    const onDark = (L + 0.05) / (0.0129 + 0.05)
    ink = onDark > onWhite ? "#1e1e1e" : "#ffffff"
  }
  inkCache.set(hex, ink)
  return ink
}
