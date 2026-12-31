/** Full-canvas states (loading / error / no captures / empty page), the shortcuts sheet and toasts. */
import { workLabel } from "../../shared/work"
import { useWorkFilter } from "../designs/work"
import type { ReactNode } from "react"
import { AlertTriangle, Keyboard, RefreshCw, Terminal, X } from "lucide-react"
import { useStore } from "../store"
import { useShell } from "./state"
import { IS_MAC, Kbd, MOD, Spinner, cx } from "./ui"
import { PANEL_KEYS } from "./panels"

function Center({ children }: { children: ReactNode }) {
  return <div className="lp-anim-fade absolute inset-0 grid place-items-center p-8">{children}</div>
}

export function LoadingState() {
  return (
    <Center>
      <div className="flex flex-col items-center gap-3 text-fg-3">
        <Spinner size={22} className="text-accent" />
        <div className="text-xs">Loading board…</div>
      </div>
    </Center>
  )
}

export function ErrorState({ error }: { error?: string }) {
  const load = useStore((s) => s.load)
  return (
    <Center>
      <div className="w-[420px] max-w-full rounded-xl border border-line bg-panel p-6 shadow-pop">
        <div className="flex items-center gap-2 text-xs font-semibold text-fg">
          <AlertTriangle size={16} className="text-danger" />
          Couldn’t load the board
        </div>
        <p className="mt-2 text-2xs leading-[18px] text-fg-2">
          {error?.startsWith("network error") ? (
            <>
              The Design Board server did not answer. Is <code className="font-mono">design-board serve</code> still running?
            </>
          ) : (
            "The Design Board server could not provide the board state:"
          )}
        </p>
        {error && <pre className="mt-3 max-h-40 overflow-auto whitespace-pre-wrap rounded-md bg-panel-2 p-3 font-mono text-[11px] leading-[16px] text-fg-2">{error}</pre>}
        <button
          type="button"
          onClick={() => void load()}
          className="mt-4 inline-flex h-8 items-center gap-1.5 rounded-md bg-accent px-3 text-2xs font-semibold text-on-accent hover:bg-accent-hover"
        >
          <RefreshCw size={13} />
          Try again
        </button>
      </div>
    </Center>
  )
}

export function NoCapturesState() {
  const project = useStore((s) => s.project)
  return (
    <Center>
      <div className="w-[460px] max-w-full rounded-xl border border-line bg-panel p-6 shadow-pop">
        <div className="text-[13px] font-semibold text-fg">No captures yet — run design-board capture</div>
        <p className="mt-2 text-2xs leading-[18px] text-fg-2">
          {project?.name ?? "This project"} has a Design Board config but nothing has been captured. Start the app, then capture every screen, state, theme and locale:
        </p>
        <div className="mt-3 flex items-center gap-2 rounded-md bg-panel-2 px-3 py-2.5 font-mono text-[11px] text-fg shadow-[inset_0_0_0_1px_var(--ui-line-soft)]">
          <Terminal size={13} className="shrink-0 text-fg-3" />
          <span className="select-all">design-board capture</span>
        </div>
        <p className="mt-3 text-2xs leading-[18px] text-fg-3">The board reloads its data when you refresh this page.</p>
      </div>
    </Center>
  )
}

/** Shown over the canvas when the active page has no nodes — with the next step. */
export function EmptyPageHint() {
  const page = useStore((s) => s.manifest?.pages.find((p) => p.id === s.page))
  const empty = useStore((s) => s.status === "ready" && s.nodes.length === 0)
  const workOnly = useWorkFilter((s) => s.only)
  if (!empty || !page) return null
  const snippet =
    page.kind === "screens" && !workOnly
      ? `// design-board.config.mjs → targets\n{ id: "my-screen", page: "${page.id}", section: "…",\n  title: "…", path: "/route" }`
      : page.kind === "references"
        ? `// design-board.config.mjs → references\n{ id: "refs", title: "…", dir: "path/to/images",\n  groupBy: "folder", page: "${page.id}" }`
        : null
  const text =
    page.kind === "screens" && workOnly
      ? `No screen of this page is “${workLabel(workOnly)}”. The filter in the bar above shows the others.`
    : page.kind === "screens"
      ? "No targets are assigned to this page yet. Add one to the config, then capture it:"
      : page.kind === "proposals"
        ? "No proposals yet. A proposal is an editable copy of a captured screen: select a frame on a screens page and choose “Fork as proposal” in the Design panel. It appears here next to its source — double-click it to edit text, classes and styles; changes save automatically."
        : page.kind === "references"
          ? "No reference images on this page yet. Point a references entry at a folder, then:"
          : page.kind === "picks"
            ? "Nothing to choose from yet. When there are several designs of one screen, they stand here side by side, each one whole on computer and phone, and you say which one."
          : page.kind === "drawn"
            ? "Nothing is drawn yet. Ask Claude for a new frame and it appears here, ready to be changed by hand."
          : page.kind === "beside"
            ? "No page of another site yet. Give an address in the panel on the right: it is frozen here as a real frame beside one of your screens, and the two are measured against each other."
          : page.kind === "changes"
            ? "Nothing has changed yet. When the screens are captured again, every screen that looks different is kept as it was and shown here: before beside after, with what changed in words. To photograph them again:"
            : "Nothing on this page yet."
  return (
    <div className="pointer-events-none absolute inset-0 grid place-items-center p-6">
      <div className="max-w-[420px] text-center">
        <div className="text-xs font-semibold text-fg-2">{page.title}</div>
        <div className="mt-1 text-2xs leading-[17px] text-fg-3">{text}</div>
        {page.kind === "changes" ? (
          <div className="pointer-events-auto mx-auto mt-3 flex w-max items-center gap-2 rounded-md bg-panel-2 px-3 py-2 font-mono text-[10.5px] text-fg shadow-[inset_0_0_0_1px_var(--ui-line-soft)]">
            <Terminal size={12} className="shrink-0 text-fg-3" />
            <span className="select-all">design-board capture</span>
          </div>
        ) : null}
        {snippet ? (
          <div className="pointer-events-auto mt-3 space-y-1.5 text-left">
            <pre className="select-all overflow-x-auto rounded-md bg-panel-2 px-3 py-2 font-mono text-[10.5px] leading-[15px] text-fg-2 shadow-[inset_0_0_0_1px_var(--ui-line-soft)]">{snippet}</pre>
            <div className="flex items-center gap-2 rounded-md bg-panel-2 px-3 py-2 font-mono text-[10.5px] text-fg shadow-[inset_0_0_0_1px_var(--ui-line-soft)]">
              <Terminal size={12} className="shrink-0 text-fg-3" />
              <span className="select-all">{page.kind === "references" ? "design-board references" : `design-board capture --only my-screen`}</span>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  )
}

const SHORTCUTS: { title: string; items: [string, string[]][] }[] = [
  {
    title: "Tools",
    items: [
      ["Move", ["V"]],
      ["Hand", ["H"]],
      ["Comment", ["C"]],
      ["Sticky note", ["N"]],
      ["Pan", ["Space", "drag"]],
    ],
  },
  {
    title: "View",
    items: [
      ["Zoom in / out", [`${MOD}+`, `${MOD}−`]],
      ["Zoom with the wheel", [IS_MAC ? "⌘" : "Ctrl", "scroll"]],
      ["Zoom to fit", ["⇧", "1"]],
      ["Zoom to selection", ["⇧", "2"]],
      ["Zoom to 100%", ["⇧", "0"]],
      ["Show / hide both panels", [PANEL_KEYS.both]],
      ["Pages and layers panel", [PANEL_KEYS.left]],
      ["Inspector panel", [PANEL_KEYS.right]],
    ],
  },
  {
    title: "Frames",
    items: [
      ["Inspect a frame", ["Double-click"]],
      ["Leave the frame / clear selection", ["Esc"]],
      ["Add to selection", ["⇧", "click"]],
      ["Marquee select", ["Drag"]],
    ],
  },
  {
    title: "Notes",
    items: [
      ["Nudge selected", ["←↑→↓"]],
      ["Nudge 10 px", ["⇧", "←↑→↓"]],
      ["Delete selected notes", ["⌫"]],
      ["This sheet", ["?"]],
    ],
  },
]

export function ShortcutsSheet() {
  const open = useShell((s) => s.shortcutsOpen)
  const setOpen = useShell((s) => s.setShortcutsOpen)
  if (!open) return null
  return (
    <div className="lp-anim-fade fixed inset-0 z-[80] grid place-items-center bg-black/40 p-6" onPointerDown={() => setOpen(false)}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Keyboard shortcuts"
        tabIndex={-1}
        ref={(el) => el?.focus({ preventScroll: true })}
        onPointerDown={(e) => e.stopPropagation()}
        className="lp-anim-in w-[780px] max-w-full rounded-xl bg-panel text-fg shadow-pop outline-none"
      >
        <div className="flex h-12 items-center gap-2 border-b border-line px-5">
          <Keyboard size={15} className="text-fg-3" />
          <div className="flex-1 text-xs font-semibold">Keyboard shortcuts</div>
          <button type="button" aria-label="Close" onClick={() => setOpen(false)} className="flex h-7 w-7 items-center justify-center rounded-md text-fg-3 hover:bg-hover hover:text-fg">
            <X size={15} />
          </button>
        </div>
        <div className="grid grid-cols-2 gap-x-10 gap-y-6 px-6 pb-6 pt-5">
          {SHORTCUTS.map((g) => (
            <section key={g.title}>
              <h3 className="mb-1.5 text-[10px] font-semibold uppercase tracking-[0.06em] text-fg-3">{g.title}</h3>
              <ul>
                {g.items.map(([label, keys]) => (
                  <li key={label} className="flex h-8 items-center justify-between gap-4 border-b border-line-soft text-2xs text-fg-2 last:border-0">
                    <span className="min-w-0 truncate">{label}</span>
                    <span className="flex shrink-0 items-center gap-1">
                      {keys.map((k) => (
                        <Kbd key={k}>{k}</Kbd>
                      ))}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </div>
    </div>
  )
}

export function Toasts() {
  const toasts = useShell((s) => s.toasts)
  const dismiss = useShell((s) => s.dismissToast)
  if (!toasts.length) return null
  return (
    <div className="pointer-events-none fixed bottom-5 left-1/2 z-[75] flex -translate-x-1/2 flex-col items-center gap-2" role="status" aria-live="polite">
      {toasts.map((t) =>
        t.action ? (
          <div key={t.id} className={cx("lp-anim-in pointer-events-auto flex items-center gap-3 rounded-lg py-1.5 pl-3 pr-1.5 text-2xs font-medium shadow-pop", t.tone === "error" ? "bg-danger text-white" : "bg-[#1f1f1f] text-white")}>
            <span>{t.text}</span>
            <button
              type="button"
              onClick={() => {
                dismiss(t.id)
                t.action?.run()
              }}
              className="rounded-md px-2 py-1 text-2xs font-semibold text-[#7cc4ff] hover:bg-white/10"
            >
              {t.action.label}
            </button>
            <button type="button" aria-label="Dismiss" onClick={() => dismiss(t.id)} className="flex h-6 w-6 items-center justify-center rounded-md text-white/60 hover:bg-white/10 hover:text-white">
              <X size={12} />
            </button>
          </div>
        ) : (
          <button
            key={t.id}
            type="button"
            onClick={() => dismiss(t.id)}
            className={cx(
              "lp-anim-in pointer-events-auto rounded-lg px-3 py-2 text-2xs font-medium shadow-pop",
              t.tone === "error" ? "bg-danger text-white" : "bg-[#1f1f1f] text-white",
            )}
          >
            {t.text}
          </button>
        ),
      )}
    </div>
  )
}
