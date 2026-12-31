/**
 * Thread popover content (messages, reply, resolve / reopen, delete) and the new-thread composer.
 * Collab (docs/COLLAB.md §7): the composers autocomplete @mentions (the agent first); a thread
 * assigned to the agent shows "Assigned to Claude" (× unassigns) and, above the composer, "Waiting
 * for Claude" / "Claude is working on it…"; the agent's messages carry its avatar. Avatars use the
 * author's identity colour.
 */
import { useEffect, useRef, useState, type KeyboardEvent } from "react"
import { Check, CornerDownLeft, MoreHorizontal, RotateCcw, Sparkles, Trash2, UserX, X } from "lucide-react"
import { isAgentMessage, threadAssigned } from "../../../shared/inbox"
import type { CommentAnchor, CommentThread } from "../../../shared/types"
import { useStore } from "../../store"
import { relTime } from "../../pages/native/format"
import { anchorLabel, avatarColor, initialOf } from "./thread-utils"
import { useCensusVersion } from "../../pages/native/frame-data"
import { AgentAvatar, ThreadAgentStatus, ThreadAssignRow } from "./agent"
import { MentionText, useMentions } from "./mentions"
import { personColor, useAgent, useMentionNames, usePeople } from "./people"

export function Avatar({ name, size = 24, color, agent }: { name: string; size?: number; color?: string; agent?: boolean }) {
  if (agent) return <AgentAvatar size={size} />
  return (
    <span className="lp-avatar" style={{ width: size, height: size, background: color ?? avatarColor(name), fontSize: Math.round(size * 0.46) }} title={name}>
      {initialOf(name)}
    </span>
  )
}

/** Textarea that grows with its content; Enter submits, Shift+Enter breaks the line, Esc cancels; "@" mentions. */
function ComposeBox({ placeholder, onSubmit, onCancel, autoFocus, first, label = "Send" }: { placeholder: string; onSubmit: (text: string) => void; onCancel?: () => void; autoFocus?: boolean; first?: boolean; label?: string }) {
  const [text, setText] = useState("")
  const ref = useRef<HTMLTextAreaElement>(null)
  const mentions = useMentions(ref, setText)
  useEffect(() => {
    if (autoFocus) ref.current?.focus({ preventScroll: true })
  }, [autoFocus])
  useEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.height = "0px"
    el.style.height = `${Math.min(160, Math.max(32, el.scrollHeight + 2))}px`
  }, [text])
  const submit = () => {
    if (!text.trim()) return
    onSubmit(text)
    setText("")
  }
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    e.stopPropagation()
    if (mentions.onKeyDown(e)) return
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      submit()
    } else if (e.key === "Escape") {
      e.preventDefault()
      onCancel?.()
    }
  }
  return (
    <div className={`lp-compose${first ? " is-first" : ""}`}>
      <textarea
        ref={ref}
        rows={1}
        value={text}
        placeholder={placeholder}
        {...mentions.inputProps}
        onChange={(e) => {
          setText(e.target.value)
          mentions.sync()
        }}
        onSelect={mentions.sync}
        onBlur={mentions.sync}
        onKeyDown={onKey}
      />
      <button type="button" className="lp-send" disabled={!text.trim()} onClick={submit} title={`${label} (Enter)`}>
        {label === "Send" ? <CornerDownLeft size={14} strokeWidth={2.25} /> : label}
      </button>
      {mentions.menu}
    </div>
  )
}

export function ThreadCard({ thread, onClose }: { thread: CommentThread; onClose: () => void }) {
  const manifest = useStore((s) => s.manifest)
  const agent = useAgent()
  const people = usePeople()
  const names = useMentionNames(true)
  const [menu, setMenu] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const msgs = useRef<HTMLDivElement>(null)
  useCensusVersion()
  useEffect(() => {
    msgs.current?.scrollTo({ top: msgs.current.scrollHeight })
  }, [thread.messages.length])
  const s = useStore.getState
  const assigned = threadAssigned(thread, agent.name)
  return (
    <div className="lp-pop-card">
      <div className="lp-pop-head">
        <span className="lp-pop-ctx" title={anchorLabel(manifest, thread.anchor)}>
          {anchorLabel(manifest, thread.anchor)}
        </span>
        <button
          type="button"
          className={`lp-icon-btn${thread.resolved ? " is-on" : ""}`}
          title={thread.resolved ? "Reopen" : "Resolve"}
          aria-label={thread.resolved ? "Reopen thread" : "Resolve thread"}
          onClick={() => s().resolveComment(thread.id, !thread.resolved)}
        >
          <Check size={15} strokeWidth={2.25} />
        </button>
        <button type="button" className="lp-icon-btn" title="More" aria-label="More actions" onClick={() => setMenu((v) => !v)}>
          <MoreHorizontal size={15} />
        </button>
        <button type="button" className="lp-icon-btn" title="Close (Esc)" aria-label="Close" onClick={onClose}>
          <X size={15} />
        </button>
        {menu ? (
          <div className="lp-menu" onMouseLeave={() => setMenu(false)}>
            {thread.resolved ? null : assigned ? (
              <button
                type="button"
                onClick={() => {
                  setMenu(false)
                  s().assignThread(thread.id, null)
                }}
              >
                <UserX size={13} /> Unassign {agent.name}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setMenu(false)
                  s().assignThread(thread.id, agent.name)
                }}
              >
                <Sparkles size={13} /> Assign to {agent.name}
              </button>
            )}
            {thread.resolved ? (
              <button type="button" onClick={() => s().resolveComment(thread.id, false)}>
                <RotateCcw size={13} /> Reopen thread
              </button>
            ) : (
              <button type="button" onClick={() => s().resolveComment(thread.id, true)}>
                <Check size={13} /> Resolve thread
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setMenu(false)
                setConfirmDelete(true)
              }}
            >
              <Trash2 size={13} /> Delete thread…
            </button>
          </div>
        ) : null}
      </div>
      {confirmDelete ? (
        <div className="lp-pop-confirm" role="alertdialog" aria-label="Delete this thread?">
          <span>
            Delete this thread{thread.messages.length > 1 ? ` and its ${thread.messages.length} messages` : ""}?
          </span>
          <button
            type="button"
            className="lp-pop-confirm-danger"
            autoFocus
            onClick={() => {
              setConfirmDelete(false)
              s().deleteComment(thread.id)
              onClose()
            }}
          >
            Delete
          </button>
          <button type="button" onClick={() => setConfirmDelete(false)}>
            Keep
          </button>
        </div>
      ) : null}
      {thread.resolved ? (
        <div className="lp-pop-resolved">
          <Check size={13} strokeWidth={2.5} /> Resolved
          <button type="button" onClick={() => s().resolveComment(thread.id, false)}>
            Reopen
          </button>
        </div>
      ) : null}
      <ThreadAssignRow thread={thread} />
      <div className="lp-msgs lp-scroll" ref={msgs}>
        {thread.messages.map((m) => {
          const fromAgent = isAgentMessage(m, agent.name)
          return (
            <div key={m.id} className={`lp-msg${fromAgent ? " is-agent" : ""}`}>
              <Avatar name={m.author} agent={fromAgent} color={personColor(m.author, m.authorColor, people)} />
              <div className="lp-msg-main">
                <div className="lp-msg-meta">
                  <span className="lp-msg-author">{m.author}</span>
                  {fromAgent ? <span className="lp-agent-badge">Agent</span> : null}
                  <span className="lp-msg-time" title={new Date(m.createdAt).toLocaleString()}>
                    {relTime(m.createdAt)}
                  </span>
                </div>
                <div className="lp-msg-text">
                  <MentionText text={m.text} names={names} agent={agent.name} />
                </div>
              </div>
            </div>
          )
        })}
      </div>
      {thread.resolved ? null : <ThreadAgentStatus thread={thread} />}
      <ComposeBox placeholder={assigned ? `Reply… (${agent.name} sees it)` : "Reply… (@ to mention)"} onSubmit={(t) => s().replyComment(thread.id, t)} onCancel={onClose} autoFocus />
    </div>
  )
}

export function DraftCard({ anchor, page, onDone }: { anchor: CommentAnchor; page: string; onDone: (thread: string | null) => void }) {
  const manifest = useStore((s) => s.manifest)
  const author = useStore((s) => s.author)
  const myColor = useStore((s) => s.me?.color)
  const agent = useAgent()
  useCensusVersion()
  return (
    <div className="lp-pop-card">
      <div className="lp-pop-head">
        <Avatar name={author} size={22} color={myColor} />
        <span className="lp-pop-ctx">
          <b>{author}</b> · {anchorLabel(manifest, anchor)}
        </span>
        <button type="button" className="lp-icon-btn" title="Cancel (Esc)" aria-label="Cancel" onClick={() => onDone(null)}>
          <X size={15} />
        </button>
      </div>
      <ComposeBox
        first
        label="Post"
        placeholder="Add a comment…"
        autoFocus
        onCancel={() => onDone(null)}
        onSubmit={(text) => {
          const id = useStore.getState().addComment(page, anchor, text)
          onDone(id)
        }}
      />
      <div className="lp-pop-hint">
        Enter to post · Esc to cancel · <span className="lp-pop-hint-agent">@{agent.name}</span> asks the agent
      </div>
    </div>
  )
}
