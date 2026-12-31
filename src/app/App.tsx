/**
 * App shell: toolbar on top, pages/layers left, canvas centre, inspector right (Figma UI3 layout).
 * Also wires the global keyboard, deep links (#page=…&node=…) and browser-zoom suppression.
 */
import { useEffect } from "react"
import { ReactFlowProvider } from "@xyflow/react"
import { useStore } from "./store"
import { parseHash, registerLayout } from "./store/slices/view"
import { layoutPage } from "./pages"
import { Canvas } from "./canvas/Canvas"
import { Toolbar } from "./panels/Toolbar"
import { LeftPanel } from "./panels/LeftPanel"
import { RightPanel } from "./panels/RightPanel"
import { handleKeyDown } from "./shell/keyboard"
import { TooltipLayer } from "./shell/ui"
import { Boundary } from "./shell/Boundary"
import { EmptyPageHint, ErrorState, LoadingState, NoCapturesState, ShortcutsSheet, Toasts } from "./shell/Overlays"
import { focusThread } from "./panels/comments/thread-utils"
import { PanelEdgeHandles, SidePanel, usePanelEffects } from "./shell/panels"
// collaboration mount points (docs/COLLAB.md)
import { CollabRoot } from "./collab/CollabRoot"
import { FollowOverlay } from "./collab/FollowOverlay"
import { CompareView } from "./compare/CompareView"
// tweak mount point: sections bound to a token set + the Tweak panel
import { TweakRoot } from "./tweak/TweakPanel"

registerLayout(layoutPage)

/** "#page=app&node=frame:board--default--desktop--light--en" (":" kept readable). */
function hashFor(page: string, node?: string): string {
  const q = new URLSearchParams()
  if (page) q.set("page", page)
  if (node) q.set("node", node)
  return "#" + q.toString().replace(/%3A/gi, ":")
}

function useGlobalInput(): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => handleKeyDown(e)
    // pinch / ctrl+wheel outside the canvas would zoom the whole board UI
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey && !(e.target as Element | null)?.closest?.(".react-flow")) e.preventDefault()
    }
    const onGesture = (e: Event) => e.preventDefault()
    // a toolbar toggle clicked with the pointer must not keep focus: the next Space (pan, a Figma
    // habit) would toggle it again. Keyboard users (Tab) keep focus and Space activation.
    const onPointerUp = (e: PointerEvent) => {
      const btn = (e.target as Element | null)?.closest?.("header button, header [role=button]") as HTMLElement | null
      if (btn) setTimeout(() => btn.blur(), 0)
    }
    window.addEventListener("keydown", onKey)
    window.addEventListener("wheel", onWheel, { passive: false })
    document.addEventListener("gesturestart", onGesture)
    document.addEventListener("pointerup", onPointerUp, true)
    return () => {
      window.removeEventListener("keydown", onKey)
      window.removeEventListener("wheel", onWheel)
      document.removeEventListener("gesturestart", onGesture)
      document.removeEventListener("pointerup", onPointerUp, true)
    }
  }, [])
}

function useDeepLinks(): void {
  const status = useStore((s) => s.status)
  useEffect(() => {
    if (status !== "ready") return
    const st = useStore.getState()
    const { node } = parseHash()
    // "#…&thread=<id>" (agent inbox links): open that comment thread
    const threadId = new URLSearchParams(location.hash.replace(/^#/, "")).get("thread")
    const thread = threadId ? st.board.comments.find((t) => t.id === threadId) : undefined
    if (thread) focusThread(thread)
    else if (node) st.focusNode(node)
    else st.setPage(st.page) // same page → restores its saved camera (or fits it)

    let last = location.hash
    const write = () => {
      const s = useStore.getState()
      const h = hashFor(s.page, s.selection.length === 1 ? s.selection[0] : undefined)
      if (h === last) return
      last = h
      history.replaceState(history.state, "", `${location.pathname}${location.search}${h}`)
    }
    const unsub = useStore.subscribe((s, p) => {
      if (s.page !== p.page || s.selection !== p.selection) write()
    })
    const onHash = () => {
      if (location.hash === last) return
      last = location.hash
      const h = parseHash()
      const s = useStore.getState()
      const threadId = new URLSearchParams(location.hash.replace(/^#/, "")).get("thread")
      const thread = threadId ? s.board.comments.find((t) => t.id === threadId) : undefined
      if (thread) focusThread(thread)
      else if (h.node) s.focusNode(h.node)
      else if (h.page) s.setPage(h.page)
    }
    window.addEventListener("hashchange", onHash)
    return () => {
      unsub()
      window.removeEventListener("hashchange", onHash)
    }
  }, [status])
}

function CanvasArea() {
  const status = useStore((s) => s.status)
  const error = useStore((s) => s.error)
  const hasManifest = useStore((s) => !!s.manifest)
  const comparing = useStore((s) => !!s.compareView)
  if (status === "loading") return <LoadingState />
  if (status === "error") return <ErrorState error={error} />
  if (!hasManifest) return <NoCapturesState />
  return (
    <Boundary name="The canvas">
      {comparing ? (
        <Boundary name="The compare view">
          <CompareView />
        </Boundary>
      ) : (
        <Canvas />
      )}
      <EmptyPageHint />
      <Boundary name="Follow overlay" silent>
        <FollowOverlay />
      </Boundary>
    </Boundary>
  )
}

export function App() {
  const projectName = useStore((s) => s.project?.name)
  const pageTitle = useStore((s) => s.manifest?.pages.find((p) => p.id === s.page)?.title)

  useEffect(() => {
    void useStore.getState().load()
  }, [])
  useEffect(() => {
    document.title = projectName ? `${pageTitle ? `${pageTitle} · ` : ""}${projectName} — Design Board` : "Design Board"
  }, [projectName, pageTitle])
  useGlobalInput()
  useDeepLinks()
  usePanelEffects()

  return (
    <ReactFlowProvider>
      <div className="flex h-full flex-col bg-canvas text-fg">
        <Boundary name="The toolbar" className="flex h-11 items-center px-3">
          <Toolbar />
        </Boundary>
        <div className="flex min-h-0 flex-1">
          <SidePanel side="left" name="The pages panel">
            <LeftPanel />
          </SidePanel>
          <main className="relative min-w-0 flex-1 overflow-hidden" aria-label="Canvas">
            <CanvasArea />
            <Boundary name="The Tweak panel">
              <TweakRoot />
            </Boundary>
            <PanelEdgeHandles />
          </main>
          <SidePanel side="right" name="The inspector panel">
            <RightPanel />
          </SidePanel>
        </div>
      </div>
      <TooltipLayer />
      <ShortcutsSheet />
      <Toasts />
      <Boundary name="Collaboration" silent>
        <CollabRoot />
      </Boundary>
    </ReactFlowProvider>
  )
}
