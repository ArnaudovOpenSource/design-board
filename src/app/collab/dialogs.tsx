/**
 * App-wide collaboration overlays rendered by <CollabRoot/>:
 *  - IdentityDialog — first visit: "What should we call you?" (name + colour). It cannot be skipped:
 *    until a name is picked the annotation layer would stamp the single-user default (docs/COLLAB.md §2).
 *  - PresentPrompt — "Mira is presenting — Follow · Dismiss" (bottom centre, toast style, §5).
 *  - ConflictDialog — a proposal save met someone else's newer version (§6): Load theirs · Keep mine ·
 *    Save mine as a copy. Nothing is overwritten without that choice.
 */
import { useEffect, useMemo, useRef, useState } from "react"
import { GitFork, Presentation, X } from "lucide-react"
import { DEFAULT_AGENT } from "../../shared/types"
import { useStore } from "../store"
import { useShell } from "../shell/state"
import { BoardMark, Spinner, cx } from "../shell/ui"
import { followFromPrompt } from "./follow"
import { legacyAuthor, nameProblem, pickColor } from "./identity"
import { inkOn } from "./peers"
import { Avatar, Swatches } from "./ui"

const primaryBtn =
  "inline-flex h-8 items-center justify-center gap-1.5 rounded-md bg-accent px-3 text-2xs font-semibold text-on-accent hover:bg-accent-hover disabled:pointer-events-none disabled:opacity-40"
const secondaryBtn = "inline-flex h-8 items-center justify-center gap-1.5 rounded-md bg-panel-2 px-3 text-2xs font-medium text-fg hover:bg-active disabled:pointer-events-none disabled:opacity-40"

// ── identity ─────────────────────────────────────────────────────────────────

export function IdentityDialog() {
  const project = useStore((s) => s.project?.name)
  const agent = useStore((s) => s.collabServer?.agent.name ?? DEFAULT_AGENT.name)
  const setIdentity = useStore((s) => s.setIdentity)
  const [name, setName] = useState(() => legacyAuthor() ?? "")
  const [color, setColor] = useState(() => pickColor())
  const [touched, setTouched] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const problem = nameProblem(name, agent)

  useEffect(() => {
    input.current?.focus()
    input.current?.select()
  }, [])

  const join = () => {
    setTouched(true)
    if (problem) {
      input.current?.focus()
      return
    }
    setIdentity({ name: name.trim(), color })
  }

  return (
    <div className="lp-anim-fade fixed inset-0 z-[90] grid place-items-center bg-black/45 p-6" data-collab-ui="">
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="lp-identity-title"
        onSubmit={(e) => {
          e.preventDefault()
          join()
        }}
        onKeyDown={(e) => e.stopPropagation()}
        className="lp-anim-in w-[372px] max-w-full rounded-xl bg-panel text-fg shadow-pop"
      >
        <div className="flex items-center gap-2 px-5 pt-5">
          <BoardMark size={20} />
          <span className="truncate text-2xs font-medium text-fg-3">{project ? `${project} board` : "Design Board"}</span>
        </div>
        <div className="px-5 pb-1 pt-3">
          <h2 id="lp-identity-title" className="text-[15px] font-semibold leading-5">
            What should we call you?
          </h2>
          <p className="mt-1 text-2xs leading-[17px] text-fg-2">Your name and colour show on your cursor, your comments and notes, and in everyone’s toolbar.</p>
        </div>
        <div className="space-y-4 px-5 pb-5 pt-4">
          <div className="flex items-center gap-3">
            <Avatar name={name || "?"} color={color} size={36} />
            <label className="min-w-0 flex-1">
              <span className="mb-1 block text-[10px] font-semibold uppercase tracking-[0.06em] text-fg-3">Name</span>
              <input
                ref={input}
                value={name}
                maxLength={40}
                autoComplete="name"
                spellCheck={false}
                placeholder="e.g. Mira"
                onChange={(e) => setName(e.target.value)}
                aria-invalid={touched && !!problem}
                aria-describedby="lp-identity-error"
                className={cx(
                  "h-8 w-full rounded-md bg-panel-2 px-2.5 text-xs text-fg outline-none placeholder:text-fg-3 focus:ring-1 focus:ring-accent",
                  touched && problem && "ring-1 ring-danger",
                )}
              />
            </label>
          </div>
          <div>
            <span className="mb-1.5 block text-[10px] font-semibold uppercase tracking-[0.06em] text-fg-3">Colour</span>
            <Swatches value={color} onPick={setColor} />
          </div>
          <div className="flex items-center justify-between gap-3">
            <span id="lp-identity-error" className="min-w-0 truncate text-2xs text-danger" role={touched && problem ? "alert" : undefined}>
              {touched && problem ? problem : ""}
            </span>
            <button type="submit" className={primaryBtn} disabled={!name.trim()}>
              Join board
            </button>
          </div>
        </div>
      </form>
    </div>
  )
}

// ── present prompt ───────────────────────────────────────────────────────────

export function PresentPrompt() {
  const id = useStore((s) => s.presentPrompt)
  const peer = useStore((s) => (s.presentPrompt ? s.peers[s.presentPrompt] : undefined))
  const dismiss = useStore((s) => s.dismissPresentPrompt)
  if (!id || !peer) return null
  return (
    <div className="pointer-events-none fixed bottom-16 left-1/2 z-[76] -translate-x-1/2" data-collab-ui="">
      <div role="alertdialog" aria-label={`${peer.name} is presenting`} className="lp-anim-in pointer-events-auto flex items-center gap-2.5 rounded-lg bg-[#1f1f1f] py-1.5 pl-2 pr-1.5 text-2xs font-medium text-white shadow-pop">
        <Avatar name={peer.name} color={peer.color} size={20} presenting />
        <span className="flex items-center gap-1.5">
          <Presentation size={13} className="text-white/60" />
          <span>
            <b className="font-semibold">{peer.name}</b> is presenting
          </span>
        </span>
        <button type="button" onClick={() => followFromPrompt(id)} className="rounded-md px-2 py-1 text-2xs font-semibold hover:brightness-110" style={{ background: peer.color, color: inkOn(peer.color) }}>
          Follow
        </button>
        <button type="button" aria-label="Dismiss" data-tip="Dismiss" onClick={dismiss} className="flex h-6 w-6 items-center justify-center rounded-md text-white/60 hover:bg-white/10 hover:text-white">
          <X size={12} />
        </button>
      </div>
    </div>
  )
}

// ── proposal conflict ────────────────────────────────────────────────────────

export function ConflictDialog() {
  const conflict = useStore((s) => s.proposalConflict)
  const proposal = useStore((s) => (s.proposalConflict ? s.board.proposals.find((p) => p.id === s.proposalConflict!.id) : undefined))
  const peers = useStore((s) => s.peers)
  const resolve = useStore((s) => s.resolveProposalConflict)
  const [busy, setBusy] = useState<null | "theirs" | "mine" | "copy">(null)
  // the one choice that loses nothing gets the focus
  const safe = useRef<HTMLButtonElement>(null)

  // their colour when the writer is online
  const who = conflict?.by
  const whoColor = useMemo(() => (who ? Object.values(peers).find((p) => p.name === who)?.color : undefined), [peers, who])

  useEffect(() => {
    if (conflict) safe.current?.focus({ preventScroll: true })
  }, [conflict?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!conflict) return null
  const title = proposal ? `“${proposal.title}”` : "this proposal"
  const run = async (choice: "theirs" | "mine" | "copy") => {
    setBusy(choice)
    try {
      await resolve(choice)
      if (choice === "copy") useShell.getState().toast("Your version is saved as a new proposal next to the original")
      else if (choice === "mine") useShell.getState().toast("Your version is saved")
    } catch (err) {
      useShell.getState().toast(`Couldn’t ${choice === "theirs" ? "load their version" : "save"}: ${err instanceof Error ? err.message : String(err)}`, "error")
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="lp-anim-fade fixed inset-0 z-[88] grid place-items-center bg-black/45 p-6" data-collab-ui="">
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="lp-conflict-title"
        aria-describedby="lp-conflict-body"
        onKeyDown={(e) => e.stopPropagation()}
        className="lp-anim-in w-[440px] max-w-full rounded-xl bg-panel text-fg shadow-pop"
      >
        <div className="flex items-start gap-3 px-5 pb-2 pt-5">
          {who ? <Avatar name={who} color={whoColor ?? "#7b61ff"} size={28} /> : <span className="grid h-7 w-7 place-items-center rounded-full bg-[var(--ui-proposal-fill)] text-white"><GitFork size={14} /></span>}
          <div className="min-w-0">
            <h2 id="lp-conflict-title" className="text-[13px] font-semibold leading-5">
              {who ?? "Someone"} saved {title} while you were editing it
            </h2>
            <p id="lp-conflict-body" className="mt-1 text-2xs leading-[17px] text-fg-2">
              Your last change is not saved yet. Choose what happens to it — nothing is overwritten until you do.
            </p>
          </div>
        </div>
        <ul className="mx-5 mt-2 space-y-1.5 text-2xs leading-[16px] text-fg-2">
          <li>
            <b className="font-semibold text-fg">Load theirs</b> — drop your change and show their version.
          </li>
          <li>
            <b className="font-semibold text-fg">Keep mine</b> — save yours over theirs.
          </li>
          <li>
            <b className="font-semibold text-fg">Save mine as a copy</b> — keep both: yours becomes a new proposal beside theirs.
          </li>
        </ul>
        <div className="mt-5 flex items-center justify-end gap-2 border-t border-line-soft px-5 py-3.5">
          <button type="button" className={secondaryBtn} disabled={!!busy} onClick={() => void run("theirs")}>
            {busy === "theirs" && <Spinner size={12} />}Load theirs
          </button>
          <button type="button" className={cx(secondaryBtn, "text-danger")} disabled={!!busy} onClick={() => void run("mine")}>
            {busy === "mine" && <Spinner size={12} />}Keep mine
          </button>
          <button ref={safe} type="button" className={primaryBtn} disabled={!!busy} onClick={() => void run("copy")}>
            {busy === "copy" && <Spinner size={12} />}Save mine as a copy
          </button>
        </div>
      </div>
    </div>
  )
}
