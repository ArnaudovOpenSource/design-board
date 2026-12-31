/**
 * This browser's identity (name + colour, docs/COLLAB.md §2) and this tab's client id. Leaf module:
 * no store or React imports (the annotate and collab slices read it at creation).
 *
 *   localStorage["loupe:identity"]   { personId, name, color } — global, not per project
 *   sessionStorage["loupe:client-id"] one per tab; survives a reload (following survives it too)
 */
import type { Identity } from "../store/contract"

export const IDENTITY_KEY = "loupe:identity"
export const CLIENT_ID_KEY = "loupe:client-id"
/** The name the annotation layer used before identities (prefills the first-visit dialog). */
export const LEGACY_AUTHOR_KEY = "loupe:author"

/** Multiplayer colours (the comment avatar palette, Figma-like). The agent's colour is not among them. */
export const IDENTITY_COLORS = ["#9747ff", "#0d99ff", "#14ae5c", "#f24822", "#e23d8f", "#ffa629", "#00a3bf", "#8b5e3c", "#d4475a", "#65a30d"] as const

function rand(n = 10): string {
  const bytes = new Uint8Array(n)
  try {
    crypto.getRandomValues(bytes)
  } catch {
    for (let i = 0; i < n; i++) bytes[i] = Math.floor(Math.random() * 256)
  }
  return Array.from(bytes, (b) => (b % 36).toString(36)).join("")
}

export function newPersonId(): string {
  return `p-${rand(12)}`
}

/** A colour nobody online uses yet (the first free one of IDENTITY_COLORS), else a random one. */
export function pickColor(taken: readonly string[] = []): string {
  const used = new Set(taken.map((c) => c.toLowerCase()))
  const free = IDENTITY_COLORS.filter((c) => !used.has(c))
  const pool = free.length ? free : IDENTITY_COLORS
  return pool[Math.floor(Math.random() * pool.length)]
}

/** Why a name cannot be used, or null: empty, too long, or the agent's (it stamps the agent's replies). */
export function nameProblem(name: string, agentName: string): string | null {
  const n = name.trim()
  if (!n) return "Type a name"
  if (n.length > 40) return "Keep it under 40 characters"
  if (n.toLowerCase() === agentName.trim().toLowerCase()) return `“${agentName}” is the agent’s name`
  return null
}

function isIdentity(v: unknown): v is Identity {
  const i = v as Identity | null
  return !!i && typeof i === "object" && typeof i.personId === "string" && typeof i.name === "string" && !!i.name.trim() && typeof i.color === "string"
}

/** The stored identity, or null on a first visit (then the identity dialog asks). */
export function readIdentity(): Identity | null {
  try {
    const raw = globalThis.localStorage?.getItem(IDENTITY_KEY)
    const v = raw ? (JSON.parse(raw) as unknown) : null
    return isIdentity(v) ? { personId: v.personId, name: v.name.trim(), color: v.color } : null
  } catch {
    return null
  }
}

export function writeIdentity(identity: Identity): void {
  try {
    globalThis.localStorage?.setItem(IDENTITY_KEY, JSON.stringify(identity))
  } catch {
    // storage blocked: the identity lives for this session only
  }
}

/** The name typed in the Comments panel before identities existed (prefill), if any. */
export function legacyAuthor(): string | null {
  try {
    const v = globalThis.localStorage?.getItem(LEGACY_AUTHOR_KEY)
    return v && v.trim() ? v.trim() : null
  } catch {
    return null
  }
}

let tabId: string | null = null

/** This tab's id (sessionStorage; created on first use). The server may suffix it ("~2") — use
 *  CollabSlice.selfId for the effective connection id. */
export function clientId(): string {
  if (tabId) return tabId
  try {
    const v = globalThis.sessionStorage?.getItem(CLIENT_ID_KEY)
    if (v && /^[A-Za-z0-9_-]{4,40}$/.test(v)) return (tabId = v)
  } catch {
    // no sessionStorage
  }
  tabId = `t-${rand(10)}`
  try {
    globalThis.sessionStorage?.setItem(CLIENT_ID_KEY, tabId)
  } catch {
    // ignore
  }
  return tabId
}
