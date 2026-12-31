/**
 * Comment pins + thread popovers for the active page, rendered by the canvas in WORLD coordinates
 * (inside React Flow's <ViewportPortal>). Pins and popovers keep a constant screen size by scaling
 * with 1 / --z (the camera zoom the canvas sets on .lp-canvas). Frame-anchored pins follow their
 * frame node. Also handles the "comment" tool's click-to-create: the click is anchored to the
 * frame (or clip) under it in frame-local px — to the selected element when it is in that frame —
 * else to the canvas.
 * Collab (docs/COLLAB.md §2, §7): pin avatars use the author's identity colour; a thread assigned to
 * the agent gets a small agent badge (pulsing while the agent works on it).
 */
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { useReactFlow, useStore as useFlowStore } from "@xyflow/react"
import { Sparkles } from "lucide-react"
import type { AgentStatus, CommentAnchor, CommentThread } from "../../shared/types"
import { frameId, nodeId, parseFrameId } from "../../shared/ids"
import { isAgentMessage, threadAgentStatus } from "../../shared/inbox"
import { useStore } from "../store"
import type { CanvasNode } from "../store/contract"
import { useAnnoUi } from "../panels/comments/ui-state"
import { anchorWorld, avatarColor, frameIndex, initialOf, threadAuthor } from "../panels/comments/thread-utils"
import { DraftCard, ThreadCard } from "../panels/comments/ThreadCard"
import { PinAgentBadge } from "../panels/comments/agent"
import { personColor, useAgent, usePeople } from "../panels/comments/people"
import { elementBox, loadCensus, useCensusVersion } from "../pages/native/frame-data"
import { relTime } from "../pages/native/format"
import "../panels/comments/annotate.css"

const POP_W = 320
const PIN = 30
const GAP = 12

/** Topmost frame/clip node under a world point. */
function nodeAt(nodes: readonly CanvasNode[], x: number, y: number): CanvasNode | null {
  let hit: CanvasNode | null = null
  let best = -Infinity
  nodes.forEach((n, i) => {
    if (n.kind !== "frame" && n.kind !== "clip") return
    if (x < n.x || y < n.y || x > n.x + n.w || y > n.y + n.h) return
    const rank = (n.z ?? 1) * 1e6 + i
    if (rank > best) {
      best = rank
      hit = n
    }
  })
  return hit
}

/**
 * The element selected in the entered frame when the comment tool was picked. Picking the tool
 * leaves the frame (and the inspector then clears its selection), so it is remembered here for the
 * next click on that frame.
 */
let rememberedEl: { node: string; el: string } | null = null

/** World point → anchor (frame-local px for frames and clips). */
function anchorFor(nodes: readonly CanvasNode[], x: number, y: number): CommentAnchor {
  const s = useStore.getState()
  const n = nodeAt(nodes, x, y)
  if (!n || (n.kind !== "frame" && n.kind !== "clip")) return { kind: "canvas", x, y }
  let fx: number
  let fy: number
  if (n.kind === "clip") {
    const k = n.w / Math.max(1, n.rect.w)
    fx = n.rect.x + (x - n.x) / k
    fy = n.rect.y + (y - n.y) / k
  } else {
    const meta = s.manifest?.frames.find((f) => f.id === n.frame)
    const k = meta ? n.w / Math.max(1, meta.width) : 1
    fx = (x - n.x) / k
    fy = (y - n.y) / k
  }
  const sel = s.selectedEl && s.selectedEl.node === n.id ? s.selectedEl : rememberedEl && rememberedEl.node === n.id ? rememberedEl : null
  const el = sel?.el
  return { kind: "frame", node: n.id, frame: n.frame, x: fx, y: fy, ...(el ? { el } : {}) }
}

const Pin = memo(function Pin({
  thread,
  x,
  y,
  open,
  pulseAt,
  ghost,
  color,
  byAgent,
  agentStatus,
  agentColor,
  agentName,
}: {
  thread: CommentThread
  x: number
  y: number
  open: boolean
  pulseAt: number | null
  ghost?: string
  /** avatar colour of the thread's author */
  color: string
  /** the thread was started by the agent */
  byAgent: boolean
  agentStatus: AgentStatus
  agentColor: string
  agentName: string
}) {
  const author = threadAuthor(thread)
  const last = thread.messages[thread.messages.length - 1]
  const statusLabel = agentStatus === "open" ? ` · waiting for ${agentName}` : agentStatus === "working" ? ` · ${agentName} is working on it` : agentStatus === "answered" ? ` · ${agentName} replied` : ""
  return (
    <div className={`lp-pin-anchor${open ? " is-front" : ""}`} style={{ left: x, top: y }} data-anno-ui="">
      <div className="lp-pin-scale">
        <button
          type="button"
          className={`lp-pin nodrag nopan${open ? " is-open" : ""}${thread.resolved ? " is-resolved" : ""}${ghost ? " is-ghost" : ""}`}
          aria-label={ghost ? `Comment by ${author} on the ${ghost.toUpperCase()} version of this frame` : `Comment by ${author}${statusLabel}`}
          title={ghost ? `This comment is on the ${ghost.toUpperCase()} version of this frame — click to go there` : undefined}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation()
            useAnnoUi.getState().setDraft(null)
            if (ghost && thread.anchor.kind === "frame") {
              // the thread lives on another locale's frame: show that frame, then open it
              const s = useStore.getState()
              s.focusNode(thread.anchor.node)
              setTimeout(() => useStore.getState().setOpenThread(thread.id), 450)
              return
            }
            useStore.getState().setOpenThread(open ? null : thread.id)
          }}
        >
          {ghost ? <span className="lp-pin-ghost">{ghost.toUpperCase()}</span> : null}
          <span className="lp-pin-avatar" style={{ background: byAgent ? agentColor : color }}>
            {byAgent ? <Sparkles size={12} strokeWidth={2.5} /> : initialOf(author)}
          </span>
          {thread.messages.length > 1 ? <span className="lp-pin-count">{thread.messages.length}</span> : null}
          {thread.resolved || (byAgent && agentStatus === "answered") ? null : <PinAgentBadge status={agentStatus} color={agentColor} />}
          {pulseAt ? <span key={pulseAt} className="lp-pin-pulse" /> : null}
        </button>
        {!open && last ? (
          <div className="lp-pin-peek">
            <b>{last.author}</b> <span>{relTime(last.createdAt)}</span>
            <p>{last.text}</p>
            {agentStatus === "open" || agentStatus === "working" ? (
              <div className={`lp-pin-peek-agent is-${agentStatus}`} style={{ ["--agent" as string]: agentColor }}>
                {agentStatus === "working" ? <span className="lp-agent-pulse is-sm" aria-hidden /> : <Sparkles size={10} strokeWidth={2.5} />}
                {agentStatus === "working" ? `${agentName} is working on it…` : `Waiting for ${agentName}`}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  )
})

/** Popover at a pin: to the right (flips left / shifts up near the canvas edges). */
function Popover({ x, y, children }: { x: number; y: number; children: ReactNode }) {
  const tx = useFlowStore((s) => s.transform[0])
  const ty = useFlowStore((s) => s.transform[1])
  const z = useFlowStore((s) => s.transform[2])
  const W = useFlowStore((s) => s.width)
  const H = useFlowStore((s) => s.height)
  const ref = useRef<HTMLDivElement>(null)
  const [h, setH] = useState(220)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(() => setH(el.offsetHeight))
    ro.observe(el)
    setH(el.offsetHeight)
    return () => ro.disconnect()
  }, [])
  const sx = x * z + tx
  const sy = y * z + ty
  const right = sx + GAP + PIN + POP_W <= W - 8 || sx - GAP - POP_W < 8
  const left = right ? GAP + PIN - 4 : -(POP_W + GAP)
  let top = -PIN
  if (sy + top + h > H - 8) top = Math.max(H - 8 - h - sy, 8 - sy)
  return (
    <div className="lp-pop-anchor" style={{ left: x, top: y }} data-anno-ui="">
      <div className="lp-pop-scale">
        <div
          ref={ref}
          className="lp-pop nodrag nopan nowheel"
          style={{ left, top }}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          onWheel={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
        >
          {children}
        </div>
      </div>
    </div>
  )
}

/** Dashed outline of the element an open thread is pinned to. */
function ElementOutline({ thread, nodes, frames }: { thread: CommentThread; nodes: Map<string, CanvasNode>; frames: ReturnType<typeof frameIndex> }) {
  useCensusVersion()
  const a = thread.anchor
  const frame = a.kind === "frame" ? a.frame : null
  const el = a.kind === "frame" ? a.el : undefined
  useEffect(() => {
    if (frame && el) void loadCensus(frame)
  }, [frame, el])
  if (a.kind !== "frame" || !a.el) return null
  const box = elementBox(a.frame, a.el)
  const n = nodes.get(a.node)
  if (!box || !n) return null
  let k = 1
  let ox = n.x
  let oy = n.y
  if (n.kind === "clip") {
    k = n.w / Math.max(1, n.rect.w)
    ox = n.x - n.rect.x * k
    oy = n.y - n.rect.y * k
  } else if (n.kind === "frame") {
    const meta = frames.get(n.frame)
    k = meta ? n.w / Math.max(1, meta.width) : 1
  }
  return <div className="lp-comment-el" style={{ left: ox + box.x * k, top: oy + box.y * k, width: box.w * k, height: box.h * k }} />
}

export function CommentLayer() {
  const page = useStore((s) => s.page)
  const comments = useStore((s) => s.board.comments)
  const nodes = useStore((s) => s.nodes)
  const manifest = useStore((s) => s.manifest)
  const openId = useStore((s) => s.openThread)
  const showResolved = useAnnoUi((s) => s.showResolved)
  const draft = useAnnoUi((s) => s.draft)
  const pulse = useAnnoUi((s) => s.pulse)
  const rf = useReactFlow()
  const root = useRef<HTMLDivElement>(null)

  const byId = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes])
  const frames = useMemo(() => frameIndex(manifest), [manifest])

  const locale = useStore((s) => s.filters.locale)
  const placed = useMemo(() => {
    const out: { t: CommentThread; x: number; y: number; ghost?: string }[] = []
    for (const t of comments) {
      if (t.page !== page) continue
      if (t.resolved && !showResolved && t.id !== openId) continue
      const p = anchorWorld(t.anchor, byId, frames, nodes)
      if (p) out.push({ t, x: p.x, y: p.y })
      else if (t.anchor.kind === "frame") {
        // its frame is in another locale than the one shown: a ghost pin on the shown twin
        const k = parseFrameId(t.anchor.frame)
        if (k && k.locale !== locale) {
          const twin = frameId({ ...k, locale })
          const g = anchorWorld({ ...t.anchor, node: nodeId.frame(twin), frame: twin }, byId, frames, nodes)
          if (g) out.push({ t, x: g.x, y: g.y, ghost: k.locale })
        }
      }
    }
    return out
  }, [comments, page, showResolved, openId, byId, frames, nodes, locale])

  const open = openId ? placed.find((p) => p.t.id === openId && !p.ghost) : undefined
  const draftPos = draft && draft.page === page ? anchorWorld(draft.anchor, byId, frames, nodes) : null

  // close the popover when its thread disappears (deleted elsewhere, other page)
  useEffect(() => {
    if (openId && !comments.some((c) => c.id === openId)) useStore.getState().setOpenThread(null)
  }, [openId, comments])

  // remember the inspected element when the comment tool is picked (see rememberedEl)
  useEffect(
    () =>
      useStore.subscribe((s, prev) => {
        if (s.tool === "comment" && prev.tool !== "comment") {
          const sel = s.selectedEl ?? prev.selectedEl
          rememberedEl = sel ? { node: sel.node, el: sel.el } : null
        } else if (s.tool !== "comment" && prev.tool === "comment") rememberedEl = null
      }),
    [],
  )

  // leaving the comment tool drops an empty draft
  const tool = useStore((s) => s.tool)
  useEffect(() => {
    if (tool !== "comment" && useAnnoUi.getState().draft) useAnnoUi.getState().setDraft(null)
  }, [tool])

  // Esc closes the popover / composer
  useEffect(() => {
    if (!openId && !draft) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return
      useAnnoUi.getState().setDraft(null)
      useStore.getState().setOpenThread(null)
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [openId, draft])

  // comment tool: click on the canvas → draft pin + composer; any click outside closes the popover
  useEffect(() => {
    const flow = root.current?.closest(".react-flow") as HTMLElement | null
    if (!flow) return
    let down: { x: number; y: number } | null = null
    const onDown = (e: PointerEvent) => {
      down = e.button === 0 ? { x: e.clientX, y: e.clientY } : null
    }
    const onClick = (e: MouseEvent) => {
      const target = e.target as Element | null
      if (target?.closest("[data-anno-ui]")) return
      if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4) return
      const s = useStore.getState()
      const ui = useAnnoUi.getState()
      if (s.openThread || ui.draft) {
        // first click outside only closes (Figma); a draft with text is kept
        const typed = document.activeElement instanceof HTMLTextAreaElement && document.activeElement.value.trim() && document.activeElement.closest(".lp-pop")
        if (typed) return
        ui.setDraft(null)
        s.setOpenThread(null)
        if (s.tool === "comment") e.stopPropagation()
        return
      }
      if (s.tool !== "comment" || !s.page) return
      e.stopPropagation()
      const w = rf.screenToFlowPosition({ x: e.clientX, y: e.clientY })
      const anchor = anchorFor(s.nodes, w.x, w.y)
      if (anchor.kind === "frame" && anchor.el) rememberedEl = null
      ui.setDraft({ page: s.page, anchor })
    }
    flow.addEventListener("pointerdown", onDown, true)
    flow.addEventListener("click", onClick, true)
    return () => {
      flow.removeEventListener("pointerdown", onDown, true)
      flow.removeEventListener("click", onClick, true)
    }
  }, [rf])

  const author = useStore((s) => s.author)
  const myColor = useStore((s) => s.me?.color)
  const agent = useAgent()
  const people = usePeople()
  return (
    <div ref={root} className="lp-comments">
      {open ? <ElementOutline thread={open.t} nodes={byId} frames={frames} /> : null}
      {placed.map((p) => {
        const first = p.t.messages[0]
        return (
          <Pin
            key={p.t.id}
            thread={p.t}
            x={p.x}
            y={p.y}
            open={p.t.id === openId && !p.ghost}
            ghost={p.ghost}
            pulseAt={pulse && pulse.thread === p.t.id && Date.now() - pulse.at < 4000 ? pulse.at : null}
            color={first ? personColor(first.author, first.authorColor, people) : avatarColor("?")}
            byAgent={!!first && isAgentMessage(first, agent.name)}
            agentStatus={threadAgentStatus(p.t, agent.name)}
            agentColor={agent.color}
            agentName={agent.name}
          />
        )
      })}
      {draft && draftPos ? (
        <div className="lp-pin-anchor is-front" style={{ left: draftPos.x, top: draftPos.y }} data-anno-ui="">
          <div className="lp-pin-scale">
            <span className="lp-pin is-draft">
              <span className="lp-pin-avatar" style={{ background: myColor ?? avatarColor(author) }}>
                {initialOf(author)}
              </span>
            </span>
          </div>
        </div>
      ) : null}
      {draft && draftPos ? (
        <Popover x={draftPos.x} y={draftPos.y}>
          <DraftCard
            anchor={draft.anchor}
            page={draft.page}
            onDone={(id) => {
              useAnnoUi.getState().setDraft(null)
              if (id) useStore.getState().setOpenThread(id)
            }}
          />
        </Popover>
      ) : open ? (
        <Popover x={open.x} y={open.y}>
          <ThreadCard thread={open.t} onClose={() => useStore.getState().setOpenThread(null)} />
        </Popover>
      ) : null}
    </div>
  )
}
