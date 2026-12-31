/** Right panel (resizable, collapsible — shell/panels.tsx): Design · Tokens · Audit · Comments tabs
 *  hosting the panels. */
import type { ReactNode } from "react"
import { useStore } from "../store"
import type { RightTab } from "../store/contract"
import { AuditPanel } from "./AuditPanel"
import { CommentsPanel } from "./CommentsPanel"
import { DesignPanel } from "./DesignPanel"
import { TokensPanel } from "./TokensPanel"
import { cx } from "../shell/ui"
import { PanelCollapseButton } from "../shell/panels"

const TABS: { id: RightTab; label: string }[] = [
  { id: "design", label: "Design" },
  { id: "tokens", label: "Tokens" },
  { id: "audit", label: "Audit" },
  { id: "comments", label: "Comments" },
]

function TabCount({ tab }: { tab: RightTab }) {
  const n = useStore((s) => {
    if (tab === "comments") return s.board.comments.filter((c) => !c.resolved).length
    if (tab === "tokens") return s.activeSet ? -1 : 0
    return 0
  })
  if (n === -1) return <span className="ml-1 inline-block h-1.5 w-1.5 rounded-full bg-accent align-middle" aria-label="token set active" />
  if (!n) return null
  return <span className="ml-1 rounded-full bg-hover px-1.5 text-[10px] font-medium text-fg-2 tabular-nums">{n}</span>
}

function Panel({ tab }: { tab: RightTab }): ReactNode {
  switch (tab) {
    case "design":
      return <DesignPanel />
    case "tokens":
      return <TokensPanel />
    case "audit":
      return <AuditPanel />
    case "comments":
      return <CommentsPanel />
  }
}

export function RightPanel() {
  const tab = useStore((s) => s.rightTab)
  const setTab = useStore((s) => s.setRightTab)
  const ready = useStore((s) => s.status === "ready" && !!s.manifest)
  return (
    <aside aria-label="Inspector" className="relative z-10 flex h-full w-full min-w-0 shrink-0 flex-col border-l border-line bg-panel">
      <div className="flex h-11 shrink-0 select-none items-center gap-1 border-b border-line pl-2 pr-1.5">
        <div role="tablist" aria-label="Inspector tabs" className="flex min-w-0 flex-1 items-center gap-0.5 overflow-hidden">
          {TABS.map((t) => {
            const active = t.id === tab
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                id={`tab-${t.id}`}
                aria-selected={active}
                aria-controls="right-panel"
                onClick={() => setTab(t.id)}
                className={cx(
                  "flex h-7 items-center rounded-md px-2 text-2xs transition-colors duration-100",
                  active ? "bg-active font-semibold text-fg" : "font-medium text-fg-3 hover:text-fg-2",
                )}
              >
                {t.label}
                <TabCount tab={t.id} />
              </button>
            )
          })}
        </div>
        <PanelCollapseButton side="right" />
      </div>
      <div id="right-panel" role="tabpanel" aria-labelledby={`tab-${tab}`} className="lp-scroll flex min-h-0 flex-1 flex-col overflow-y-auto">
        {ready ? <Panel tab={tab} /> : null}
      </div>
    </aside>
  )
}
