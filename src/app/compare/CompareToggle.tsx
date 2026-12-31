/**
 * Entry points of the Compare view (docs/COLLAB.md §8):
 *   - CompareToggle: the toolbar button next to the token-set picker (lucide Columns2, active while
 *     comparing) — it also owns the Shift+C shortcut (registerKeyHandler);
 *   - CompareSetsMenuItem: "Compare side by side" at the end of the toolbar's token-set menu.
 * Compare works on pages whose content is frames (screens, components, proposals); elsewhere the button
 * explains that instead of opening an empty comparison.
 */
import { useEffect } from "react"
import { Columns2 } from "lucide-react"
import { useStore } from "../store"
import { comparablePage } from "../store/slices/compare"
import { registerKeyHandler } from "../shell/keyboard"
import { useShell } from "../shell/state"
import { IconButton, MenuItem, cx } from "../shell/ui"
import { toggleCompare } from "./actions"

const NOT_HERE = "Compare works on pages with screens — open a Screens, Components or Proposals page"

function useCompareKeys(): void {
  useEffect(
    () =>
      registerKeyHandler((e, opts) => {
        if (opts.fromFrame || e.metaKey || e.ctrlKey || e.altKey) return false
        if (e.shiftKey && e.code === "KeyC") {
          toggleCompare()
          return true
        }
        // Esc leaves the Compare view once there is nothing else for it to do (selection, tool, follow)
        if (e.key === "Escape" && !e.shiftKey) {
          const s = useStore.getState()
          if (s.compareView && !s.selection.length && s.tool === "move" && !s.following && !s.openThread && !useShell.getState().shortcutsOpen) {
            s.closeCompare()
            return true
          }
        }
        return false
      }),
    [],
  )
}

export function CompareToggle() {
  const comparing = useStore((s) => !!s.compareView)
  const comparable = useStore((s) => comparablePage(s))
  useCompareKeys()
  const label = comparing ? "Close compare" : comparable ? "Compare token sets side by side" : NOT_HERE
  return (
    <IconButton
      label={label}
      kbd="⇧C"
      active={comparing}
      size={28}
      className={cx(!comparing && !comparable && "opacity-50")}
      onClick={() => {
        if (!comparing && !comparable) useShell.getState().toast(NOT_HERE)
        else toggleCompare()
      }}
    >
      <Columns2 size={15} strokeWidth={1.75} />
    </IconButton>
  )
}

/** "Compare side by side" in the toolbar's token-set menu (closes the menu). */
export function CompareSetsMenuItem({ close }: { close: () => void }) {
  const comparing = useStore((s) => !!s.compareView)
  const comparable = useStore((s) => comparablePage(s))
  return (
    <MenuItem
      icon={<Columns2 size={13} strokeWidth={1.75} />}
      shortcut="⇧C"
      disabled={!comparing && !comparable}
      onSelect={() => {
        close()
        toggleCompare()
      }}
    >
      {comparing ? "Close compare" : "Compare side by side"}
    </MenuItem>
  )
}
