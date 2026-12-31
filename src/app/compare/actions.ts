/** Compare view actions shared by the toolbar, the panes and the keyboard (docs/COLLAB.md §8). */
import { useStore } from "../store"
import { comparablePage } from "../store/slices/compare"

/** Shift+C / the toolbar button: open the Compare view, or close it. */
export function toggleCompare(): void {
  const s = useStore.getState()
  if (s.compareView) s.closeCompare()
  else s.openCompare()
}

/** Whether the current page can be compared (its content is frames). */
export function canCompare(): boolean {
  return comparablePage(useStore.getState())
}

/**
 * "Open in canvas with <set>": close the Compare view, make the pane's set this person's active set,
 * and (when a node is given) focus and enter that frame — frames are inspected on the canvas.
 */
export function openInCanvas(node: string | null, setId: string | null): void {
  const s = useStore.getState()
  s.closeCompare()
  s.activateTokenSet(setId)
  if (node) s.focusNode(node, { enter: true })
}
