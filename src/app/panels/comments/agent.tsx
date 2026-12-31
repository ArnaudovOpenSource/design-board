/**
 * The agent in threads, pins and notes (docs/COLLAB.md §7): its avatar, "Assigned to Claude" (× to
 * unassign), the request status between the messages and the composer ("Waiting for Claude",
 * "Claude is working on it…" — with "picked up 2 h ago, not connected" when no `design-board inbox --watch`
 * is online), the badge on assigned pins and the chip / reply footer on notes. Statuses come from
 * src/shared/inbox.ts, the same rules the CLI inbox uses.
 */
import { Sparkles, X } from "lucide-react"
import { noteAgentStatus, threadAgentStatus, threadAssigned } from "../../../shared/inbox"
import type { AgentStatus, CommentThread, Note } from "../../../shared/types"
import { useStore } from "../../store"
import { relTime } from "../../pages/native/format"
import { useAgent, useAgentOnline } from "./people"

export function AgentAvatar({ size = 24, color, className }: { size?: number; color?: string; className?: string }) {
  const agent = useAgent()
  return (
    <span className={`lp-avatar lp-agent-av${className ? ` ${className}` : ""}`} style={{ width: size, height: size, background: color ?? agent.color }} title={agent.name} aria-label={agent.name}>
      <Sparkles size={Math.round(size * 0.56)} strokeWidth={2.25} />
    </span>
  )
}

/** "Assigned to Claude ×" under the thread header — or to whoever `assignee` names. */
export function ThreadAssignRow({ thread }: { thread: CommentThread }) {
  const agent = useAgent()
  const toAgent = threadAssigned(thread, agent.name)
  const other = !toAgent && typeof thread.assignee === "string" && thread.assignee.trim() ? thread.assignee.trim() : null
  if (thread.resolved || (!toAgent && !other)) return null
  return (
    <div className="lp-assign-row">
      <span className={`lp-assign-chip${toAgent ? " is-agent" : ""}`}>
        {toAgent ? <AgentAvatar size={16} /> : null}
        <span>
          Assigned to <b>{toAgent ? agent.name : other}</b>
        </span>
        <button
          type="button"
          className="lp-assign-x"
          aria-label={`Unassign ${toAgent ? agent.name : other}`}
          data-tip={`Unassign ${toAgent ? agent.name : other}`}
          onClick={() => useStore.getState().assignThread(thread.id, null)}
        >
          <X size={11} strokeWidth={2.5} />
        </button>
      </span>
    </div>
  )
}

/** Between the messages and the composer of an assigned thread: waiting / working. */
export function ThreadAgentStatus({ thread }: { thread: CommentThread }) {
  const agent = useAgent()
  const online = useAgentOnline()
  const status = threadAgentStatus(thread, agent.name)
  if (status !== "open" && status !== "working") return null
  if (status === "open") {
    return (
      <div className="lp-agent-status is-open" role="status">
        <AgentAvatar size={16} />
        <span>
          Waiting for {agent.name}
          {online === false ? <span className="lp-agent-status-dim"> · not connected right now</span> : null}
        </span>
      </div>
    )
  }
  const at = thread.agentAck?.at
  return (
    <div className="lp-agent-status is-working" role="status" style={{ ["--agent" as string]: agent.color }}>
      <span className="lp-agent-pulse" aria-hidden />
      <span>
        {agent.name} is working on it…
        {online === false ? <span className="lp-agent-status-dim">{` · picked up ${at ? relTime(at) : "earlier"}, not connected`}</span> : null}
      </span>
    </div>
  )
}

/** Thread-list tag: "Waiting for Claude" / "Claude working" / "Claude replied". */
export function AgentStatusTag({ status }: { status: AgentStatus }) {
  const agent = useAgent()
  if (status === "none") return null
  const label = status === "open" ? `Waiting for ${agent.name}` : status === "working" ? `${agent.name} working` : `${agent.name} replied`
  return (
    <span className={`lp-tag lp-agent-tag is-${status}`} style={{ ["--agent" as string]: agent.color }}>
      {status === "working" ? <span className="lp-agent-pulse is-sm" aria-hidden /> : <Sparkles size={10} strokeWidth={2.5} />}
      {label}
    </span>
  )
}

/** Small agent badge on a comment pin: static while waiting, pulsing while the agent works. */
export function PinAgentBadge({ status, color }: { status: AgentStatus; color: string }) {
  if (status === "none") return null
  return (
    <span className={`lp-pin-agent is-${status}`} style={{ background: color, ["--agent" as string]: color }} aria-hidden>
      <Sparkles size={9} strokeWidth={2.75} />
    </span>
  )
}

/** The agent's chip on a note (inside the note, scaled with it): waiting / working, and its reply once done. */
export function NoteAgentChip({ note }: { note: Note }) {
  const agent = useAgent()
  const online = useAgentOnline()
  const status = noteAgentStatus(note, agent.name)
  if (status === "none") return null
  if (status === "answered") {
    const reply = note.agentDone?.text?.trim()
    return (
      <div className="lp-note-agent is-done" style={{ ["--agent" as string]: agent.color }}>
        <span className="lp-note-agent-av">
          <Sparkles size={11} strokeWidth={2.5} />
        </span>
        <span className="lp-note-agent-text">
          <b>{note.agentDone?.by || agent.name}</b>
          {reply ? ` · ${reply}` : " · done"}
        </span>
      </div>
    )
  }
  return (
    <div className={`lp-note-agent is-${status}`} style={{ ["--agent" as string]: agent.color }}>
      {status === "working" ? <span className="lp-agent-pulse" aria-hidden /> : <span className="lp-note-agent-av"><Sparkles size={11} strokeWidth={2.5} /></span>}
      <span className="lp-note-agent-text">
        {status === "working" ? `${agent.name} is working on it…` : `Waiting for ${agent.name}`}
        {online === false && status === "working" ? " · not connected" : ""}
      </span>
    </div>
  )
}
