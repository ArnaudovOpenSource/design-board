/**
 * A live frame on the canvas: one workbench story (the live components page, pages/live.ts).
 *
 * Level of detail as for captured frames: zoomed out it shows the server's thumbnail of the story (the
 * small one, then the full one), and once that bitmap would be magnified — or the frame is selected /
 * entered — it mounts the story itself: a same-origin iframe of the proxied workbench (/__loupe/live/…),
 * scripts on (it is the real component, hot-reloading as the workbench code changes). The iframe has
 * the story's measuring viewport (vw × vh, so media queries match the workbench) and is shifted so the
 * story's own box fills the node.
 *
 * Inside the document: every element gets a data-loupe-id (the inspector's handle; new elements too),
 * <html data-loupe-frame> carries the frame id (token-set CSS is scoped by it), the active token set is
 * injected, and the story's reports — natural size, ready, design alternatives — feed live/store.ts.
 * Variant choices (story, alternatives, args) reach a mounted frame through Storybook's channel: no reload.
 */
import { memo, useCallback, useEffect, useRef, useState, type CSSProperties } from "react"
import { AlertTriangle, Loader2 } from "lucide-react"
import type { LiveThumbRequest } from "../../shared/types"
import { liveSizeKey, liveStoryUrl, measureStory, stableRecord } from "../../shared/live"
import { useStore } from "../store"
import type { FrameNodeData } from "../store/contract"
import { useFrameInspector } from "../lib/inspect"
import { handleKeyDown } from "../shell/keyboard"
import { ElementOverlay } from "../canvas/ElementOverlay"
import { applyOverrides, forwardWheel } from "../canvas/LiveFrame"
import { useIsLive, useLayerHover } from "../canvas/live"
import { useLod, useScreenWidthAtLeast } from "../canvas/lod"
import { usePane } from "../compare/pane"
import { readStoryState, type StorybookWindow } from "./storybook"
import { requestThumb, thumbKey, useLiveStore } from "./store"
import "./live.css"
import { acquireBootSlot } from "./queue"

const attr = (on: boolean) => (on ? "" : undefined)

export const LiveStoryNodeView = memo(function LiveStoryNodeView({ id, n, selected }: { id: string; n: FrameNodeData; selected: boolean }) {
  const ref = n.live!
  const req: LiveThumbRequest = { story: ref.story, viewport: ref.viewport, theme: ref.theme, locale: ref.locale, ...(Object.keys(ref.alts).length ? { alts: ref.alts } : {}), ...(ref.args ? { args: ref.args } : {}) }
  const key = thumbKey(req)
  const thumb = useLiveStore((s) => s.thumbs[key])
  const version = useLiveStore((s) => s.version)
  const error = useLiveStore((s) => s.thumbErrors[key])
  const worth = useScreenWidthAtLeast(n.w, 28)
  const stale = !thumb || thumb.version !== version
  useEffect(() => {
    if (worth && stale) requestThumb(req)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, worth, stale])

  const pane = usePane()
  const live = useIsLive(id, pane?.id ?? null)
  const entered = useStore((s) => s.entered === id)
  const hovered = useLayerHover((s) => s.id === id)
  const lod = useLod(n.w, n.captionSpace, thumb ? Math.min(480, thumb.size.w) : undefined)
  const roomyCaption = useScreenWidthAtLeast(n.w, 200)
  const [ready, setReady] = useState(false)
  // one story document boots at a time (live/queue.ts); the entered / selected frame goes first
  const [booted, setBooted] = useState(false)
  const releaseRef = useRef<(() => void) | null>(null)
  useEffect(() => {
    if (!live) {
      setReady(false)
      setBooted(false)
      return
    }
    const release = acquireBootSlot(() => setBooted(true), entered || selected)
    releaseRef.current = release
    return () => {
      release()
      releaseRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live])
  const onReady = useCallback((r: boolean) => {
    setReady(r)
    if (r) releaseRef.current?.()
  }, [])

  const dark = ref.theme === "dark" || /dark/i.test(ref.theme)
  const style = { "--w": n.w, "--frame-bg": dark ? "#111214" : "#ffffff" } as CSSProperties
  const s = ref.size
  const showFull = lod.level === "full"

  return (
    <div className="lp-node lp-live-node" data-selected={attr(selected)} data-entered={attr(entered)} data-hover={attr(hovered)} style={style} title={`${ref.story} — ${n.label}`}>
      {lod.caption && (
        <div className="lp-caption">
          <div className="lp-caption-row">
            {!entered && <span className="lp-caption-name">{n.label}</span>}
            {!entered && <span className="lp-badge lp-badge--live">Live</span>}
            {entered && <span className="lp-badge lp-badge--inspect">Inspecting · Esc to exit</span>}
            {!entered && roomyCaption && n.sublabel && <span className="lp-caption-meta">{n.sublabel}</span>}
          </div>
        </div>
      )}
      <div className="lp-surface">
        {thumb ? (
          <img className="lp-thumb lp-live-thumb" src={showFull ? thumb.url : thumb.small} alt="" draggable={false} decoding="async" />
        ) : worth ? (
          <Placeholder w={n.w} h={n.h} error={error} name={n.label} detail={lod.detail} />
        ) : (
          <div className="lp-live-placeholder" />
        )}
        {live && booted && (
          <div className="lp-live-shift" style={{ left: -s.x, top: -s.y, width: s.vw, height: s.vh }}>
            <LiveStoryFrame nodeId={id} n={n} entered={entered} onReady={onReady} />
            <div className="lp-overlay-host">
              <ElementOverlay nodeId={id} frameId={n.frame} />
            </div>
          </div>
        )}
        {live && !ready && thumb && <div className="lp-live-loading" />}
      </div>
      <div className="lp-ring" />
    </div>
  )
})

function Placeholder({ w, h, error, name, detail }: { w: number; h: number; error?: string; name: string; detail: boolean }) {
  const fs = Math.max(11, Math.min(28, Math.min(w, h * 2) / 18))
  if (!detail) return <div className="lp-live-placeholder" />
  return (
    <div className="lp-live-placeholder" style={{ fontSize: fs }}>
      {error ? <AlertTriangle size={fs * 1.4} strokeWidth={1.75} /> : <Loader2 size={fs * 1.4} strokeWidth={1.75} className="lp-spin" />}
      <div className="lp-live-placeholder-name">{name}</div>
      <div className="lp-live-placeholder-msg">{error ? `Could not render: ${error}` : "Rendering…"}</div>
    </div>
  )
}

// ── the story document ─────────────────────────────────────────────────────────────────────────────

let tagSeq = 0

/** data-loupe-id on every element (the inspector's handle), now and for every element added later. */
function tagElements(doc: Document): () => void {
  const tag = (root: Element) => {
    if (!root.hasAttribute("data-loupe-id") && !root.hasAttribute("data-loupe-editor")) root.setAttribute("data-loupe-id", `l${(++tagSeq).toString(36)}`)
    root.querySelectorAll(":not([data-loupe-id])").forEach((el) => {
      if (!el.hasAttribute("data-loupe-editor") && el.id !== "loupe-inspect-shield") el.setAttribute("data-loupe-id", `l${(++tagSeq).toString(36)}`)
    })
  }
  if (doc.body) tag(doc.body)
  const mo = new MutationObserver((records) => {
    for (const r of records) r.addedNodes.forEach((nd) => nd.nodeType === 1 && tag(nd as Element))
  })
  mo.observe(doc.documentElement, { childList: true, subtree: true })
  return () => mo.disconnect()
}

function LiveStoryFrame({ nodeId, n, entered, onReady }: { nodeId: string; n: FrameNodeData; entered: boolean; onReady(ready: boolean): void }) {
  const ref = n.live!
  const iframeRef = useRef<HTMLIFrameElement>(null)
  const [doc, setDoc] = useState<HTMLIFrameElement | null>(null)
  const overrideCss = useStore((s) => s.overrideCss)
  const registerLiveFrame = useStore((s) => s.registerLiveFrame)
  const info = useLiveStore((s) => s.info)
  const sbTheme = info?.themes[ref.theme] ?? ref.theme
  const sbLocale = info?.locales[ref.locale] ?? ref.locale
  // the document loads once with the state at mount; later choices go through the channel (no reload)
  const [src] = useState(() => liveStoryUrl(ref.story, { theme: sbTheme, locale: sbLocale, alts: ref.alts }, info?.base))
  const applied = useRef({ story: ref.story, globals: JSON.stringify({ theme: sbTheme, locale: sbLocale, alts: ref.alts }), args: stableRecord(undefined) })
  const want = useRef(ref)
  want.current = ref

  useFrameInspector(nodeId, n.frame, doc, entered)

  // measure the story's box in its document and tell the layout (sizes keyed by story, viewport, locale
  // and the alternatives in effect: another look may have another size)
  const measure = useCallback(() => {
    const iframe = iframeRef.current
    const d = iframe?.contentDocument
    const w = iframe?.contentWindow
    if (!d || !w || d.documentElement.dataset.storyReady !== "1") return
    const r = want.current
    const m = measureStory({ doc: d, win: w })
    const altsKey = stableRecord(r.alts)
    const key = liveSizeKey(r.story, r.viewport, r.locale) + (altsKey !== "{}" ? `|${altsKey}` : "")
    if (r.args) return // a frame with its own args keeps the slot's size
    let size = { w: Math.round(m.w), h: Math.round(m.h), x: Math.round(m.x), y: Math.round(m.y), vw: m.vw, vh: m.vh, fit: m.fit }
    if (m.fit === "f") size = { ...size, x: 0, y: 0, w: m.vw, h: Math.min(8000, Math.max(m.vh, m.h)), vh: Math.min(8000, Math.max(m.vh, m.h)) }
    else if (m.fit === "c") {
      if (size.w < 1 || size.h < 1) size = { ...size, w: 240, h: 64, x: 0, y: 0 }
      // the box outgrew the viewport (a centred story re-centres): give the document more height
      if (size.y + size.h > m.vh) size = { ...size, vh: Math.min(8000, size.y + size.h + 32) }
    }
    useLiveStore.getState().measure(key, size)
  }, [])

  const readDocState = useCallback(() => {
    const w = iframeRef.current?.contentWindow as StorybookWindow | null | undefined
    if (!w) return
    useLiveStore.getState().setDoc(nodeId, readStoryState(w))
  }, [nodeId])

  const onLoad = useCallback(() => {
    const iframe = iframeRef.current
    const d = iframe?.contentDocument
    if (!iframe || !d || d.URL === "about:blank") return
    d.documentElement.setAttribute("data-loupe-frame", n.frame)
    applyOverrides(d, overrideCssRef.current)
    registerLiveFrame(nodeId, iframe)
    setDoc(iframe)
    // a fresh document starts from the URL's state
    applied.current = { story: want.current.story, globals: JSON.stringify({ theme: sbTheme, locale: sbLocale, alts: want.current.alts }), args: stableRecord(undefined) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nodeId, n.frame, registerLiveFrame])
  const overrideCssRef = useRef(overrideCss)
  overrideCssRef.current = overrideCss

  useEffect(() => {
    if (doc) applyOverrides(doc.contentDocument, overrideCss)
  }, [doc, overrideCss])

  // ids for the inspector + the story's messages (size, ready, alternatives)
  useEffect(() => {
    if (!doc) return
    const d = doc.contentDocument
    const w = doc.contentWindow
    if (!d || !w) return
    const untag = tagElements(d)
    let readyNow = d.documentElement.dataset.storyReady === "1"
    const markReady = () => {
      if (!readyNow && d.documentElement.dataset.storyReady !== "1") return
      readyNow = true
      onReady(true)
      measure()
      readDocState()
      // a full reload (Vite full-reload) loses the attribute; keep it (only when it differs: setting it
      // queues a mutation record even for the same value, and the observer below would loop)
      if (d.documentElement.getAttribute("data-loupe-frame") !== n.frame) d.documentElement.setAttribute("data-loupe-frame", n.frame)
    }
    const onMessage = (e: MessageEvent) => {
      if (e.source !== w || !e.data || typeof e.data !== "object") return
      const t = (e.data as { type?: unknown }).type
      if (t === "ds-story-ready") {
        readyNow = true
        markReady()
      } else if (t === "ds-story-size") {
        requestAnimationFrame(measure)
      } else if (t === "ds-alternatives") readDocState()
    }
    window.addEventListener("message", onMessage)
    let wasReady = readyNow
    const attrs = new MutationObserver(() => {
      const isReady = d.documentElement.dataset.storyReady === "1"
      if (isReady && !wasReady) markReady()
      wasReady = isReady
      if (d.documentElement.getAttribute("data-loupe-frame") !== n.frame) d.documentElement.setAttribute("data-loupe-frame", n.frame)
    })
    attrs.observe(d.documentElement, { attributes: true, attributeFilter: ["data-story-ready", "data-loupe-frame"] })
    if (readyNow) markReady()
    // story args / argTypes change as the story is prepared: read them when Storybook says so
    const ch = (w as StorybookWindow).__STORYBOOK_ADDONS_CHANNEL__
    const onPrepared = () => setTimeout(readDocState, 0)
    ch?.on("storyPrepared", onPrepared)
    ch?.on("storyArgsUpdated", onPrepared)
    ch?.on("globalsUpdated", onPrepared)
    return () => {
      untag()
      window.removeEventListener("message", onMessage)
      attrs.disconnect()
      ch?.off("storyPrepared", onPrepared)
      ch?.off("storyArgsUpdated", onPrepared)
      ch?.off("globalsUpdated", onPrepared)
    }
  }, [doc, measure, readDocState, onReady, n.frame])

  // choices made later (here or by a teammate): through Storybook's channel
  const altsKey = stableRecord(ref.alts)
  const argsKey = stableRecord(ref.args)
  useEffect(() => {
    const w = doc?.contentWindow as StorybookWindow | null | undefined
    const ch = w?.__STORYBOOK_ADDONS_CHANNEL__
    if (!ch) return
    const globals = JSON.stringify({ theme: sbTheme, locale: sbLocale, alts: ref.alts })
    if (globals !== applied.current.globals) {
      ch.emit("updateGlobals", { globals: { theme: sbTheme, locale: sbLocale, alts: ref.alts } })
      applied.current.globals = globals
    }
    if (ref.story !== applied.current.story) {
      ch.emit("setCurrentStory", { storyId: ref.story, viewMode: "story" })
      applied.current.story = ref.story
      applied.current.args = stableRecord(undefined)
    }
    if (argsKey !== applied.current.args) {
      if (ref.args && Object.keys(ref.args).length) ch.emit("updateStoryArgs", { storyId: ref.story, updatedArgs: ref.args })
      else ch.emit("resetStoryArgs", { storyId: ref.story })
      applied.current.args = argsKey
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc, ref.story, altsKey, argsKey, sbTheme, sbLocale])

  useEffect(
    () => () => {
      useStore.getState().registerLiveFrame(nodeId, null)
      useLiveStore.getState().setDoc(nodeId, null)
      onReady(false)
    },
    [nodeId, onReady],
  )

  // entered: keys (Esc, tools) and wheel gestures the story does not use go to the board
  useEffect(() => {
    if (!doc || !entered) return
    const win = doc.contentWindow
    if (!win) return
    const onKey = (e: KeyboardEvent) => handleKeyDown(e, { fromFrame: true })
    const onWheel = (e: WheelEvent) => forwardWheel(e, doc)
    win.addEventListener("keydown", onKey)
    win.addEventListener("wheel", onWheel, { passive: false })
    return () => {
      win.removeEventListener("keydown", onKey)
      win.removeEventListener("wheel", onWheel)
      if (document.activeElement === doc) {
        doc.blur()
        window.focus()
      }
    }
  }, [doc, entered])

  const s = ref.size
  return (
    <iframe
      ref={iframeRef}
      className="lp-live lp-live-story"
      src={src}
      // the workbench's own code runs here (it is the component); it may not navigate the board
      sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-popups allow-downloads"
      title={`Live story ${ref.story}`}
      onLoad={onLoad}
      data-loaded={useLiveReady(doc) ? "" : undefined}
      tabIndex={entered ? 0 : -1}
      aria-hidden={entered ? undefined : true}
      style={{ width: s.vw, height: s.vh, pointerEvents: entered ? "auto" : "none", colorScheme: ref.theme === "dark" ? "dark" : "light" }}
    />
  )
}

/** The iframe fades in once its story has settled (the thumbnail stays underneath until then). */
function useLiveReady(iframe: HTMLIFrameElement | null): boolean {
  const [ready, setReady] = useState(false)
  useEffect(() => {
    setReady(false)
    const d = iframe?.contentDocument
    if (!d) return
    const check = () => {
      if (d.documentElement.dataset.storyReady === "1") setReady(true)
    }
    check()
    const mo = new MutationObserver(check)
    mo.observe(d.documentElement, { attributes: true, attributeFilter: ["data-story-ready"] })
    // never stay invisible: a story without the ready signal shows after 30 s
    const t = setTimeout(() => setReady(true), 30000)
    return () => {
      mo.disconnect()
      clearTimeout(t)
    }
  }, [iframe])
  return ready
}
