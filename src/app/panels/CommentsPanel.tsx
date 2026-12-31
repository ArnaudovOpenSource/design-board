/**
 * Comments tab: every thread (open / resolved / all, this page / all pages), click → focus its pin
 * and open it; your display name; "Export Markdown" copies and downloads the listed threads grouped
 * by page and frame, with element info from the census.
 * Collab (docs/COLLAB.md §7): rows show the agent's status ("Waiting for Claude", "Claude working",
 * "Claude replied"); the "Claude" toggle lists only what is assigned to the agent — its threads and
 * its notes — with the number of requests still waiting on it.
 */
import { memo, useEffect, useMemo, useState } from "react"
import { Check, FileDown, MessageSquarePlus, RotateCcw, Sparkles, StickyNote } from "lucide-react"
import { nodeId } from "../../shared/ids"
import { isAgentMessage, noteAgentStatus, noteAssigned, threadAgentStatus, threadAssigned } from "../../shared/inbox"
import type { CommentThread, Note } from "../../shared/types"
import { useStore } from "../store"
import { useAnnoUi } from "./comments/ui-state"
import { anchorLabel, anchorShort, focusThread, threadsMarkdown } from "./comments/thread-utils"
import { Avatar } from "./comments/ThreadCard"
import { AgentStatusTag } from "./comments/agent"
import { MentionText } from "./comments/mentions"
import { personColor, useAgent, useMentionNames, usePeople, type People } from "./comments/people"
import { loadCensus, useCensusVersion } from "../pages/native/frame-data"
import { relTime } from "../pages/native/format"
import "./comments/annotate.css"

const lastActivity = (t: CommentThread) => t.messages[t.messages.length - 1]?.createdAt ?? t.createdAt

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/markdown;charset=utf-8" }))
  const a = document.createElement("a")
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

async function copy(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    const ta = document.createElement("textarea")
    ta.value = text
    ta.style.position = "fixed"
    ta.style.opacity = "0"
    document.body.appendChild(ta)
    ta.select()
    let ok = false
    try {
      ok = document.execCommand("copy")
    } catch {
      ok = false
    }
    ta.remove()
    return ok
  }
}

/** Who you comment as. The name and colour are the identity (set in the first-visit dialog and
 *  changed from your avatar in the toolbar), so this only shows them — no second name field. */
function AuthorField() {
  const me = useStore((s) => s.me)
  const author = useStore((s) => s.author)
  const name = me?.name ?? author
  return (
    <div className="lp-row" style={{ gap: 6 }} data-tip="Change your name and colour from your avatar in the toolbar">
      <span className="lp-panel-sub" style={{ whiteSpace: "nowrap" }}>
        Commenting as
      </span>
      <Avatar name={name} size={16} color={me?.color} />
      <span style={{ fontSize: 12, fontWeight: 500, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{name}</span>
    </div>
  )
}

const ThreadRow = memo(function ThreadRow({ t, pageTitle, open, agent, people, names }: { t: CommentThread; pageTitle?: string; open: boolean; agent: string; people: People; names: readonly string[] }) {
  const manifest = useStore((s) => s.manifest)
  const first = t.messages[0]
  const replies = t.messages.length - 1
  const status = threadAgentStatus(t, agent)
  return (
    <div className={`lp-thread${open ? " is-open" : ""}${t.resolved ? " is-resolved" : ""}`} role="button" tabIndex={0} onClick={() => focusThread(t)} onKeyDown={(e) => e.key === "Enter" && focusThread(t)}>
      <Avatar name={first?.author ?? "?"} agent={!!first && isAgentMessage(first, agent)} color={first ? personColor(first.author, first.authorColor, people) : undefined} />
      <div className="lp-thread-main">
        <div className="lp-thread-meta">
          <span className="lp-msg-author">{first?.author ?? "?"}</span>
          <span className="lp-msg-time" title={new Date(lastActivity(t)).toLocaleString()}>
            {relTime(lastActivity(t))}
          </span>
        </div>
        <div className="lp-thread-text">{first ? <MentionText text={first.text} names={names} agent={agent} /> : null}</div>
        <div className="lp-thread-where" title={anchorLabel(manifest, t.anchor)}>
          {pageTitle ? <b style={{ fontWeight: 600, flex: "none" }}>{pageTitle} ·</b> : null}
          <span>{anchorShort(manifest, t.anchor)}</span>
        </div>
        <div className="lp-thread-foot">
          {replies > 0 ? <span>{replies === 1 ? "1 reply" : `${replies} replies`}</span> : t.resolved || status === "none" ? <span>No replies</span> : null}
          {t.resolved ? <span className="lp-tag is-ok">Resolved</span> : <AgentStatusTag status={status} />}
          <button
            type="button"
            className="lp-link"
            style={{ marginLeft: "auto", display: "inline-flex", alignItems: "center", gap: 3 }}
            onClick={(e) => {
              e.stopPropagation()
              useStore.getState().resolveComment(t.id, !t.resolved)
            }}
          >
            {t.resolved ? <RotateCcw size={11} /> : <Check size={12} />}
            {t.resolved ? "Reopen" : "Resolve"}
          </button>
        </div>
      </div>
    </div>
  )
})

/** A note assigned to the agent (the "Claude" view). Click → focus the note. */
const NoteRow = memo(function NoteRow({ n, pageTitle, agent, people, names }: { n: Note; pageTitle?: string; agent: string; people: People; names: readonly string[] }) {
  const author = n.author?.trim() || "Anonymous"
  const status = noteAgentStatus(n, agent)
  const focus = () => {
    const s = useStore.getState()
    s.focusNode(nodeId.note(n.id))
    s.select([nodeId.note(n.id)])
  }
  return (
    <div className="lp-thread lp-thread-note" role="button" tabIndex={0} onClick={focus} onKeyDown={(e) => e.key === "Enter" && focus()}>
      <Avatar name={author} color={personColor(author, n.authorColor, people)} />
      <div className="lp-thread-main">
        <div className="lp-thread-meta">
          <span className="lp-msg-author">{author}</span>
          <span className="lp-msg-time" title={new Date(n.updatedAt).toLocaleString()}>
            {relTime(n.updatedAt)}
          </span>
        </div>
        <div className="lp-thread-text">
          <MentionText text={n.text} names={names} agent={agent} />
        </div>
        <div className="lp-thread-where">
          {pageTitle ? <b style={{ fontWeight: 600, flex: "none" }}>{pageTitle} ·</b> : null}
          <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
            <StickyNote size={11} /> Sticky note
          </span>
        </div>
        <div className="lp-thread-foot">
          <AgentStatusTag status={status} />
          {status === "answered" && n.agentDone?.text ? <span className="lp-thread-reply">{n.agentDone.text}</span> : null}
        </div>
      </div>
    </div>
  )
})

export function CommentsPanel() {
  const comments = useStore((s) => s.board.comments)
  const notes = useStore((s) => s.board.notes)
  const page = useStore((s) => s.page)
  const manifest = useStore((s) => s.manifest)
  const openId = useStore((s) => s.openThread)
  const project = useStore((s) => s.project)
  const filter = useAnnoUi((s) => s.filter)
  const scope = useAnnoUi((s) => s.scope)
  const showResolved = useAnnoUi((s) => s.showResolved)
  const agentOnly = useAnnoUi((s) => s.agentOnly)
  const agent = useAgent()
  const people = usePeople()
  const names = useMentionNames(true)
  const [toast, setToast] = useState<string | null>(null)
  useCensusVersion()

  const pageTitle = (id: string) => manifest?.pages.find((p) => p.id === id)?.title ?? id
  const pageThreads = useMemo(() => comments.filter((t) => scope === "all" || t.page === page), [comments, scope, page])
  const pageNotes = useMemo(() => notes.filter((n) => (scope === "all" || n.page === page) && noteAssigned(n, agent.name)), [notes, scope, page, agent.name])
  const inScope = useMemo(() => (agentOnly ? pageThreads.filter((t) => threadAssigned(t, agent.name)) : pageThreads), [pageThreads, agentOnly, agent.name])
  const list = useMemo(
    () => inScope.filter((t) => (filter === "all" ? true : filter === "open" ? !t.resolved : t.resolved)).sort((a, b) => lastActivity(b).localeCompare(lastActivity(a))),
    [inScope, filter],
  )
  // the agent view lists its notes too: open = still waiting on it, resolved = it answered
  const noteList = useMemo(() => {
    if (!agentOnly) return []
    return pageNotes
      .filter((n) => {
        const st = noteAgentStatus(n, agent.name)
        return filter === "all" ? true : filter === "open" ? st === "open" || st === "working" : st === "answered"
      })
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }, [agentOnly, pageNotes, filter, agent.name])
  const noteDone = (n: Note) => noteAgentStatus(n, agent.name) === "answered"
  const counts = {
    open: inScope.filter((t) => !t.resolved).length + (agentOnly ? pageNotes.filter((n) => !noteDone(n)).length : 0),
    resolved: inScope.filter((t) => t.resolved).length + (agentOnly ? pageNotes.filter(noteDone).length : 0),
  }
  // requests still waiting on the agent (open + working) in this scope — the toggle's badge
  const waiting = useMemo(() => {
    let n = 0
    for (const t of pageThreads) {
      const st = threadAgentStatus(t, agent.name)
      if (st === "open" || st === "working") n++
    }
    for (const nn of pageNotes) {
      const st = noteAgentStatus(nn, agent.name)
      if (st === "open" || st === "working") n++
    }
    return n
  }, [pageThreads, pageNotes, agent.name])

  // element descriptions come from the census of the frames threads are pinned to
  useEffect(() => {
    const frames = new Set<string>()
    for (const t of list) if (t.anchor.kind === "frame" && t.anchor.el) frames.add(t.anchor.frame)
    for (const f of frames) void loadCensus(f)
  }, [list])

  useEffect(() => {
    if (!toast) return
    const id = setTimeout(() => setToast(null), 2400)
    return () => clearTimeout(id)
  }, [toast])

  const exportMd = async () => {
    const md = await threadsMarkdown(list)
    const d = new Date()
    const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
    const name = `comments-${(manifest?.project ?? project?.name ?? "board").toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${date}.md`
    const copied = await copy(md)
    download(name, md)
    setToast(copied ? `Copied and saved ${name}` : `Saved ${name}`)
  }

  const empty = !list.length && !noteList.length
  return (
    <div className="lp-panel">
      <div className="lp-panel-sec" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <div className="lp-panel-title">
          Comments <span className="lp-panel-count">{inScope.length + (agentOnly ? pageNotes.length : 0)}</span>
          <button
            type="button"
            className={`lp-agent-filter lp-panel-act${agentOnly ? " is-on" : ""}`}
            aria-pressed={agentOnly}
            style={{ ["--agent" as string]: agent.color }}
            data-tip={agentOnly ? "Show every thread" : `Only what is assigned to ${agent.name}`}
            onClick={() => useAnnoUi.getState().setAgentOnly(!agentOnly)}
          >
            <Sparkles size={11} strokeWidth={2.5} />
            {agentOnly ? `Assigned to ${agent.name}` : agent.name}
            {waiting ? <span className="lp-agent-filter-n">{waiting}</span> : null}
          </button>
        </div>
        <div className="lp-seg" role="tablist" aria-label="Thread status">
          {(
            [
              ["open", `Open ${counts.open}`],
              ["resolved", agentOnly ? `Done ${counts.resolved}` : `Resolved ${counts.resolved}`],
              ["all", "All"],
            ] as const
          ).map(([k, label]) => (
            <button key={k} type="button" role="tab" aria-selected={filter === k} className={filter === k ? "is-on" : ""} onClick={() => useAnnoUi.getState().setFilter(k)}>
              {label}
            </button>
          ))}
        </div>
        <div className="lp-seg" role="tablist" aria-label="Scope">
          {(
            [
              ["page", "This page"],
              ["all", "All pages"],
            ] as const
          ).map(([k, label]) => (
            <button key={k} type="button" role="tab" aria-selected={scope === k} className={scope === k ? "is-on" : ""} onClick={() => useAnnoUi.getState().setScope(k)}>
              {label}
            </button>
          ))}
        </div>
        <label className="lp-check">
          <input type="checkbox" checked={showResolved} onChange={(e) => useAnnoUi.getState().setShowResolved(e.target.checked)} />
          Show resolved pins on the canvas
        </label>
        <AuthorField />
      </div>
      <div className="lp-panel-scroll lp-scroll">
        {list.map((t) => (
          <ThreadRow key={t.id} t={t} open={t.id === openId} pageTitle={scope === "all" ? pageTitle(t.page) : undefined} agent={agent.name} people={people} names={names} />
        ))}
        {noteList.map((n) => (
          <NoteRow key={n.id} n={n} pageTitle={scope === "all" ? pageTitle(n.page) : undefined} agent={agent.name} people={people} names={names} />
        ))}
        {empty ? (
          agentOnly ? (
            <div className="lp-empty">
              <Sparkles size={22} strokeWidth={1.5} style={{ margin: "0 auto 8px", display: "block", color: agent.color }} />
              <b>{inScope.length || pageNotes.length ? `Nothing ${filter === "resolved" ? "done" : filter} for ${agent.name}` : `Nothing assigned to ${agent.name}${scope === "page" ? " on this page" : ""}`}</b>
              Write <span className="lp-mention is-agent">@{agent.name}</span> in a comment or a note to ask the agent — it works on it from <kbd>design-board inbox --watch</kbd>.
            </div>
          ) : (
            <div className="lp-empty">
              <MessageSquarePlus size={22} strokeWidth={1.5} style={{ margin: "0 auto 8px", display: "block" }} />
              <b>{inScope.length ? `No ${filter} threads` : scope === "page" ? "No comments on this page" : "No comments yet"}</b>
              Press <kbd>C</kbd> and click the canvas — on a frame to pin the comment to it.
            </div>
          )
        ) : null}
      </div>
      <div className="lp-panel-foot">
        <button type="button" className="lp-btn is-primary" disabled={!list.length} onClick={() => void exportMd()} title="Copy to the clipboard and download a .md file">
          <FileDown size={13} /> Export Markdown{list.length ? ` (${list.length})` : ""}
        </button>
      </div>
      {toast ? <div className="lp-toast">{toast}</div> : null}
    </div>
  )
}
