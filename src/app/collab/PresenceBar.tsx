/**
 * Toolbar presence (mounted by Toolbar.tsx left of the token-set picker), docs/COLLAB.md §2, §4, §5:
 *  - everyone else online, one avatar per person (max 4, then "+N" with the full list); tooltip
 *    "Mira · Planner"; idle at 50 %; a presenting person pulses; click = follow (again = stop);
 *  - the agent as a sparkle avatar in its colour ("Claude · watching the inbox" / "working on …");
 *    click opens the thread it works on, else the Comments panel;
 *  - my own avatar last: name, colour, and Sign out on a board with a password;
 *  - Present (ask everyone to follow me) while connected; "Offline" while the channel is down.
 * Re-renders only when what it shows changes (one string key), not on every camera tick of a peer.
 */
import { memo, useCallback, useMemo, useRef, useState } from "react"
import { LogOut, Presentation, WifiOff } from "lucide-react"
import { LOGIN_URL } from "../../shared/types"
import { useStore } from "../store"
import type { Store } from "../store/contract"
import { logout } from "../lib/api"
import { focusThread } from "../panels/comments/thread-utils"
import { Divider, IconButton, cx } from "../shell/ui"
import { nameProblem } from "./identity"
import { agentInfo, pageTitle, people, personLabel } from "./peers"
import { Avatar, Popover, Swatches } from "./ui"

const MAX_AVATARS = 4

interface PersonView {
  personId: string
  id: string
  name: string
  color: string
  agent: boolean
  idle: boolean
  presenting: boolean
  following: boolean
  label: string
  page: string | null
}

function viewKey(s: Store): string {
  const list: PersonView[] = people(s).map((p) => ({
    personId: p.personId,
    id: p.peer.id,
    name: p.peer.name,
    color: p.peer.color,
    agent: p.agent,
    idle: !!p.peer.state.idle,
    presenting: !!p.peer.state.presenting,
    following: !!s.following && p.tabs.some((t) => t.id === s.following),
    label: personLabel(s, p),
    page: p.agent ? null : pageTitle(s, p.peer.state.page),
  }))
  return JSON.stringify(list)
}

function onAgentClick(): void {
  const s = useStore.getState()
  const agent = Object.values(s.peers).find((p) => p.kind === "agent")
  const e = agent?.state.editing
  const thread = e?.kind === "thread" ? s.board.comments.find((t) => t.id === e.id) : undefined
  if (thread) {
    focusThread(thread)
    return
  }
  s.setRightTab("comments")
  if (s.rightCollapsed) s.toggleRight()
}

const PersonButton = memo(function PersonButton({ p, offline }: { p: PersonView; offline: boolean }) {
  return (
    <button
      type="button"
      className="lp-av-btn"
      data-tip={offline ? `${p.name} · offline — reconnecting` : p.label}
      aria-label={p.label}
      aria-pressed={p.agent ? undefined : p.following}
      onClick={() => {
        if (p.agent) return onAgentClick()
        const s = useStore.getState()
        s.follow(p.following ? null : p.id)
      }}
    >
      <Avatar name={p.name} color={p.color} agent={p.agent} idle={p.idle} presenting={p.presenting && !offline} ring={p.following} offline={offline} />
    </button>
  )
})

function MoreButton({ list, offline }: { list: PersonView[]; offline: boolean }) {
  const ref = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  return (
    <>
      <button ref={ref} type="button" className="lp-av-btn" data-tip={`${list.length} more online`} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span className="lp-av-more">+{list.length}</span>
      </button>
      <Popover anchor={ref.current} open={open} onClose={close} label="Everyone online" width={248}>
        <PeopleList list={list} offline={offline} onPick={close} />
      </Popover>
    </>
  )
}

function PeopleList({ list, offline, onPick }: { list: PersonView[]; offline: boolean; onPick(): void }) {
  return (
    <div className="max-h-[320px] overflow-y-auto lp-scroll">
      <div className="px-2 pb-1 pt-1.5 text-[10px] font-semibold uppercase tracking-[0.06em] text-fg-3">Online</div>
      {list.map((p) => (
        <button
          key={p.personId}
          type="button"
          className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-2xs hover:bg-hover"
          onClick={() => {
            onPick()
            if (p.agent) onAgentClick()
            else useStore.getState().follow(p.following ? null : p.id)
          }}
        >
          <Avatar name={p.name} color={p.color} agent={p.agent} idle={p.idle} size={20} offline={offline} />
          <span className="min-w-0 flex-1 truncate font-medium text-fg">{p.name}</span>
          <span className="max-w-[96px] truncate text-fg-3">{p.agent ? "agent" : p.following ? "following" : p.idle ? "idle" : (p.page ?? "")}</span>
        </button>
      ))}
    </div>
  )
}

function MeButton() {
  const me = useStore((s) => s.me)
  const auth = useStore((s) => !!s.collabServer?.auth)
  const followers = useStore((s) => (s.selfId ? Object.values(s.peers).filter((p) => p.state.following === s.selfId).length : 0))
  const presenting = useStore((s) => s.presenting)
  const ref = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  if (!me) return null
  const tip = [`You · ${me.name}`, followers ? `${followers} following you` : "", "Name and colour"].filter(Boolean).join(" · ")
  return (
    <>
      <button ref={ref} type="button" className="lp-av-btn" data-tip={open ? undefined : tip} aria-label={`You (${me.name}) — name and colour`} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <Avatar name={me.name} color={me.color} presenting={presenting} />
      </button>
      <Popover anchor={ref.current} open={open} onClose={close} label="Your name and colour" width={284}>
        <IdentityEditor auth={auth} onDone={close} />
      </Popover>
    </>
  )
}

function IdentityEditor({ auth, onDone }: { auth: boolean; onDone(): void }) {
  const me = useStore((s) => s.me)
  const agent = useStore((s) => agentInfo(s).name)
  const taken = useStore((s) => Object.values(s.peers).filter((p) => p.personId !== s.me?.personId).map((p) => p.color).join(","))
  const setIdentity = useStore((s) => s.setIdentity)
  const [name, setName] = useState(me?.name ?? "")
  const [signingOut, setSigningOut] = useState(false)
  if (!me) return null
  const problem = nameProblem(name, agent)
  const commit = () => {
    if (!problem && name.trim() !== me.name) setIdentity({ name: name.trim() })
  }
  return (
    <div className="p-1.5">
      <div className="px-0.5 pb-2 text-[10px] font-semibold uppercase tracking-[0.06em] text-fg-3">You</div>
      <div className="flex items-center gap-2.5">
        <Avatar name={name || me.name} color={me.color} size={30} />
        <input
          value={name}
          maxLength={40}
          spellCheck={false}
          aria-label="Your name"
          aria-invalid={!!problem}
          onChange={(e) => setName(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              commit()
              if (!problem) onDone()
            }
          }}
          className={cx("h-7 min-w-0 flex-1 rounded-[5px] bg-panel-2 px-2 text-xs text-fg outline-none focus:ring-1 focus:ring-accent", problem && "ring-1 ring-danger")}
        />
      </div>
      {problem && <div className="mt-1 pl-[40px] text-2xs text-danger">{problem}</div>}
      <div className="mt-3 px-0.5">
        <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-[0.06em] text-fg-3">Colour</div>
        <Swatches value={me.color} size={20} surface="var(--ui-raised)" taken={taken ? taken.split(",") : []} onPick={(color) => setIdentity({ color })} />
      </div>
      <p className="mt-3 px-0.5 text-[10.5px] leading-[15px] text-fg-3">Shown on your cursor, comments and notes. Saved in this browser.</p>
      {auth && (
        <>
          <div className="mx-0.5 my-2 h-px bg-line-soft" />
          <button
            type="button"
            disabled={signingOut}
            onClick={() => {
              setSigningOut(true)
              void logout()
                .catch(() => {})
                .finally(() => location.assign(LOGIN_URL))
            }}
            className="flex h-7 w-full items-center gap-2 rounded-md px-1.5 text-left text-2xs text-fg hover:bg-hover disabled:opacity-50"
          >
            <LogOut size={13} className="text-fg-3" />
            Sign out
          </button>
        </>
      )}
    </div>
  )
}

function PresentButton() {
  const presenting = useStore((s) => s.presenting)
  const others = useStore((s) => Object.values(s.peers).some((p) => p.kind === "board" && p.personId !== s.me?.personId))
  return (
    <IconButton
      label={presenting ? "Stop presenting" : others ? "Present — ask everyone to follow you" : "Present — ask everyone who joins to follow you"}
      active={presenting}
      size={28}
      onClick={() => useStore.getState().setPresenting(!presenting)}
    >
      <Presentation size={15} strokeWidth={1.75} />
    </IconButton>
  )
}

export function PresenceBar() {
  const connection = useStore((s) => s.connection)
  const key = useStore(viewKey)
  const list = useMemo(() => JSON.parse(key) as PersonView[], [key])
  const offline = connection === "closed"
  // people stack (max 4 incl. "+N"); the agent always shows — its "working on …" matters
  const humans = list.filter((p) => !p.agent)
  const agents = list.filter((p) => p.agent)
  const shown = humans.length > MAX_AVATARS ? humans.slice(0, MAX_AVATARS - 1) : humans
  const more = humans.length > MAX_AVATARS ? humans.slice(MAX_AVATARS - 1) : []
  return (
    <div className="flex items-center gap-2" data-collab-ui="">
      {offline && (
        <span
          className="flex h-6 items-center gap-1 rounded-md px-1.5 text-2xs font-medium text-warn"
          data-tip="Not connected to the board server — reconnecting. Your edits still save; changes from others arrive every few seconds."
          role="status"
        >
          <WifiOff size={13} strokeWidth={1.75} />
          Offline
        </span>
      )}
      {humans.length > 0 && (
        <div className="lp-av-stack" role="group" aria-label="People on this board">
          {shown.map((p) => (
            <PersonButton key={p.personId} p={p} offline={offline} />
          ))}
          {more.length > 0 && <MoreButton list={more} offline={offline} />}
        </div>
      )}
      {agents.map((p) => (
        <PersonButton key={p.personId} p={p} offline={offline} />
      ))}
      <MeButton />
      {connection === "open" && <PresentButton />}
      <Divider className="ml-0.5 mr-0" />
    </div>
  )
}
