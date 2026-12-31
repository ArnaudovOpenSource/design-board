/**
 * "Mira is editing" — avatar dot + name in their colour, for a proposal (frame caption), a token set
 * (Tokens panel toolbar) or a note, when another person's presence `editing` matches `target`
 * (docs/COLLAB.md §4). Renders nothing when nobody else edits it. People only: the agent's own
 * "working on it" status belongs to the comment UI.
 */
import { useMemo, type CSSProperties } from "react"
import type { EditingRef } from "../../shared/types"
import { useStore } from "../store"
import type { Store } from "../store/contract"
import { boardPeers, inkOn } from "./peers"
import { Avatar } from "./ui"
import "./collab.css"

export interface EditingBadgeProps {
  /** what is being edited — shows who else is editing it right now */
  target: EditingRef
  /** "caption" (canvas node caption, constant screen size) or "panel" (inline in a panel row) */
  variant?: "caption" | "panel"
}

/** "color\u0001name" of every other person editing `target` (one per person). */
function editorsKey(s: Store, target: EditingRef): string {
  const seen = new Set<string>()
  const out: string[] = []
  for (const p of boardPeers(s)) {
    const e = p.state.editing
    if (!e || e.kind !== target.kind || e.id !== target.id || seen.has(p.personId)) continue
    seen.add(p.personId)
    out.push(`${p.color}\u0001${p.name}`)
  }
  return out.join("\u0000")
}

export function useEditors(target: EditingRef): { color: string; name: string }[] {
  const key = useStore((s) => editorsKey(s, target))
  return useMemo(() => (key ? key.split("\u0000").map((x) => ({ color: x.split("\u0001")[0], name: x.split("\u0001")[1] })) : []), [key])
}

function what(kind: EditingRef["kind"]): string {
  return kind === "proposal" ? "this proposal" : kind === "tokenSet" ? "this token set" : kind === "note" ? "this note" : "this thread"
}

export function EditingBadge({ target, variant = "panel" }: EditingBadgeProps) {
  const editors = useEditors(target)
  if (!editors.length) return null
  const first = editors[0]
  const label = editors.length === 1 ? `${first.name} is editing` : `${first.name} +${editors.length - 1} editing`
  const tip = `${editors.map((e) => e.name).join(", ")} ${editors.length === 1 ? "is" : "are"} editing ${what(target.kind)} right now`
  if (variant === "caption") {
    return (
      <span className="lp-badge lp-badge--peer" style={{ "--c": first.color, "--ink": inkOn(first.color) } as CSSProperties} title={tip}>
        <i />
        {label}
      </span>
    )
  }
  return (
    <div
      role="status"
      title={tip}
      className="mt-1 flex h-7 items-center gap-2 rounded-md px-2 text-2xs font-medium text-fg"
      style={{ background: `color-mix(in srgb, ${first.color} 16%, transparent)`, boxShadow: `inset 0 0 0 1px color-mix(in srgb, ${first.color} 35%, transparent)` }}
    >
      <span className="flex items-center">
        {editors.slice(0, 3).map((e, i) => (
          <Avatar key={e.name + e.color} name={e.name} color={e.color} size={16} className={i ? "-ml-1" : undefined} />
        ))}
      </span>
      <span className="min-w-0 truncate">
        {editors.length === 1 ? <b className="font-semibold">{first.name}</b> : <b className="font-semibold">{editors.map((e) => e.name).join(", ")}</b>} {editors.length === 1 ? "is" : "are"} editing {what(target.kind)}
      </span>
    </div>
  )
}
