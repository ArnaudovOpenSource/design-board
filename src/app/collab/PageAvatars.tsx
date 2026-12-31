/**
 * Small avatar dots of the people currently on a page, for the page list in the left panel
 * (docs/COLLAB.md §4). At most 3 dots + "+N"; nothing when nobody else is there. The agent shows on
 * the page of the request it is working on. One string key per row: a peer's camera ticks never
 * re-render the page list.
 */
import { useMemo, type CSSProperties } from "react"
import { useStore } from "../store"
import type { Store } from "../store/contract"
import { people } from "./peers"
import "./collab.css"

const MAX_DOTS = 3

function keyFor(s: Store, page: string): string {
  const here: string[] = []
  for (const p of people(s)) {
    const st = p.peer.state
    if (p.agent ? st.editing && st.page === page : st.page === page) here.push(`${p.peer.color}\u0001${p.peer.name}${st.idle ? " (idle)" : ""}`)
  }
  return here.join("\u0000")
}

export function PageAvatars({ page }: { page: string }) {
  const key = useStore((s) => keyFor(s, page))
  const dots = useMemo(() => (key ? key.split("\u0000").map((x) => x.split("\u0001") as [string, string]) : []), [key])
  if (!dots.length) return null
  const names = dots.map(([, n]) => n)
  const tip = names.length === 1 ? `${names[0]} is here` : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]} are here`
  return (
    <span className="lp-page-dots" data-tip={tip} aria-label={tip}>
      {dots.slice(0, MAX_DOTS).map(([color, name]) => (
        <span key={name + color} className="lp-page-dot" style={{ "--c": color } as CSSProperties} />
      ))}
      {dots.length > MAX_DOTS && <span className="lp-page-dot-more">+{dots.length - MAX_DOTS}</span>}
    </span>
  )
}
