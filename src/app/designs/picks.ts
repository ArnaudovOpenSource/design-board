/** Choose page, client side: the verdicts are board edits (undo with ⌘Z like any other). */
import type { PickGroup } from "../../shared/types"
import { nodeId } from "../../shared/ids"
import { PICKS_PAGE } from "../../shared/board-pages"
import { chosenOf, judge, openOf, pickName, say } from "../../shared/picks"
import { workAfterChoice } from "../../shared/work"
import { boundsOf, fitCamera, getCanvas, onCanvasReady } from "../canvas/controller"
import { useStore } from "../store"

export const pickNode = (group: string, option: string, i: number | "bar") => `pick:${group}:${option}:${i}`

export function parsePickNode(id: string | undefined): { group: string; option: string } | null {
  if (!id?.startsWith("pick:")) return null
  const [, group, option] = id.split(":")
  return group && option ? { group, option } : null
}

const me = () => useStore.getState().author || "Unknown"

export function giveVerdict(group: string, option: string, verdict: "yes" | "no" | null): void {
  const s = useStore.getState()
  s.updateBoard(
    (d) => {
      const g = d.picks?.find((x) => x.id === group)
      if (!g) return
      const had = chosenOf(g)
      judge(g, option, verdict, me())
      if (verdict === "yes" || (had && !chosenOf(g))) workAfterChoice(d, g.screen, verdict, me())
    },
    { label: verdict === "yes" ? "This one" : verdict === "no" ? "Not this" : "Take back the choice" },
  )
}

export function giveWords(group: string, option: string, words: string): void {
  useStore.getState().updateBoard(
    (d) => {
      const g = d.picks?.find((x) => x.id === group)
      if (g) say(g, option, words, me())
    },
    { label: "Words about an option" },
  )
}

export function removePick(group: string): void {
  useStore.getState().updateBoard((d) => void (d.picks = (d.picks ?? []).filter((x) => x.id !== group)), { label: "Remove a group of options" })
}

export function pickState(g: PickGroup): string {
  const yes = chosenOf(g)
  if (yes) return `Chosen: ${pickName(yes)}`
  const open = openOf(g).length
  if (!open) return "None of them"
  return open === g.options.length ? `${open} to choose from` : `${open} of ${g.options.length} still open`
}

/** One option whole: both widths side by side, from the top. */
export function showOption(group: string, option: string): void {
  const s = useStore.getState()
  s.select([pickNode(group, option, 0)])
  onCanvasReady(() => {
    const ctl = getCanvas()
    const b = boundsOf(useStore.getState().nodes.filter((n) => n.id.startsWith(`pick:${group}:${option}:`) && n.kind === "frame"))
    if (!ctl || !b) return
    const size = ctl.size()
    const z = size.w / (b.w + 160)
    const h = Math.min(b.h, size.h / z - 60 / z)
    void ctl.setViewport(fitCamera({ x: b.x, y: b.y - 72 / z, w: b.w, h: h + 72 / z }, size, { padding: 40, maxZoom: 1 }), { duration: 300 })
  })
}

/** All options of a group in view. */
export function showGroup(group: string): void {
  const s = useStore.getState()
  s.select([nodeId.section(PICKS_PAGE, group)])
  onCanvasReady(() => {
    const ctl = getCanvas()
    const b = boundsOf(useStore.getState().nodes.filter((n) => n.id.startsWith(`pick:${group}:`)))
    if (ctl && b) void ctl.setViewport(fitCamera(b, ctl.size(), { padding: 64, maxZoom: 1 }), { duration: 300 })
  })
}
