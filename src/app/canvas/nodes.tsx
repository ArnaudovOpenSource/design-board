/**
 * React Flow node views, one per CanvasNode kind. Node sizes are world px (the RF node has the same
 * width/height); labels above frames keep a constant on-screen size through the --z CSS variable.
 * Inside a Compare pane (compare/pane.ts) frame and clip views show the pane's token set: its
 * re-rendered thumbnails (compare/renders.ts, veiled while they are on their way) and its live slots.
 */
import { Component, memo, useCallback, useState, type CSSProperties, type ErrorInfo, type MouseEvent as ReactMouseEvent, type ReactNode } from "react"
import { ViewportPortal, useStore as useFlowStore, type Node, type NodeProps, type ReactFlowState } from "@xyflow/react"
import { AlertTriangle, ImageOff } from "lucide-react"
import { pictureKey } from "../../shared/ids"
import { drawingGrew, useSavedCount } from "../designs/saved"
import type { CaptureError, Manifest } from "../../shared/types"
import { useStore } from "../store"
import type { CanvasNode, ClipNodeData, FrameNodeData, ImageNodeData, LabelNodeData, NativeNodeData, NoteNodeData, SectionNodeData } from "../store/contract"
import { nativeRegistry } from "../pages/registry"
import { columnHeadersShown } from "../pages/native/screen-columns"
import { dataUrl, frameUrl, proposalUrl, stampedUrl } from "../lib/api"
import { ChangeMarks } from "../designs/ChangeMarks"
import { ElementOverlay } from "./ElementOverlay"
import { NoteNodeView } from "./NoteNode"
import { LiveFrame } from "./LiveFrame"
// collaboration mount point (docs/COLLAB.md §4): "Mira is editing" on proposal frames
import { EditingBadge } from "../collab/EditingBadge"
import { devicePixelRatio, frameIndex, useLod, useScreenWidthAtLeast, useZoomBelow } from "./lod"
import { useIsLive, useLayerHover } from "./live"
// Compare view pane support (docs/COLLAB.md §8)
import { paneRenderKey, usePane, type PaneInfo } from "../compare/pane"
import { RENDER_MIN_SCREEN_W, useCompareRenders } from "../compare/renders"
import { CompareWithSourceChip } from "../compare/CompareWithSource"
// tweak: frames and sections bound to a token set
import { BoundFrameBadge, BoundSectionBar, BoundSectionChip, useBoundThumb } from "../tweak/bound-ui"
import { LiveStoryNodeView } from "../live/LiveStoryNode"

export type LoupeNodeData = { n: CanvasNode }
export type LoupeRFNode = Node<LoupeNodeData>
type Props = NodeProps<LoupeRFNode>

const attr = (on: boolean) => (on ? "" : undefined)

function errorFor(m: Manifest | null, frame: string): CaptureError | undefined {
  if (!m) return undefined
  const exact = m.errors.find((e) => e.frame === frame)
  if (exact) return exact
  const [target, state] = frame.split("--")
  return m.errors.find((e) => !e.frame && e.target === target && (!e.state || e.state === state))
}

/** Constant-size label row above a node. */
function Caption({ name, meta, children }: { name?: string; meta?: string; children?: ReactNode }) {
  return (
    <div className="lp-caption">
      <div className="lp-caption-row">
        {name && <span className="lp-caption-name">{name}</span>}
        {children}
        {meta && <span className="lp-caption-meta">{meta}</span>}
      </div>
    </div>
  )
}

/** The full-resolution thumbnail, faded in over the small one once decoded. */
function HiResImage({ src }: { src: string }) {
  const [loaded, setLoaded] = useState<string | null>(null)
  return (
    <img
      className="lp-thumb lp-thumb--hi"
      src={src}
      alt=""
      draggable={false}
      decoding="async"
      data-loaded={loaded === src ? "" : undefined}
      onLoad={() => setLoaded(src)}
    />
  )
}

/**
 * The re-rendered thumbnail a frame/clip node shows (`renderKey`: frame id or `proposal:<id>`): under my
 * active set on the canvas (TokensSlice.renderedThumbs), under the pane's set in a Compare pane. `pending`
 * = a Compare pane still waits for it (its set's look is not on screen yet — the node is veiled).
 */
function useRenderedThumb(renderKey: string, pane: PaneInfo | null, boundSet?: string): { url: string | undefined; pending: boolean } {
  const key = pane ? paneRenderKey(renderKey, pane.setId) : ""
  const fromStore = useStore((s) => (pane || boundSet ? undefined : s.renderedThumbs[renderKey]))
  const fromPane = useCompareRenders((s) => (pane ? s.thumbs[key] : undefined))
  const failed = useCompareRenders((s) => (pane ? !!s.failed[key] : false))
  // tweak: on the canvas a bound frame shows its own set's render, never the active set's
  const bound = useBoundThumb(renderKey, pane ? undefined : boundSet)
  if (!pane && bound) return bound
  if (!pane) return { url: fromStore, pending: false }
  // captured frames need no render (their capture thumbnail is right); proposals always do
  const needs = pane.setId !== null || renderKey.startsWith("proposal:")
  return { url: fromPane, pending: needs && !fromPane && !failed }
}

/** Over a thumbnail that does not show the pane's token set yet (under the live iframe, if any). */
const PendingVeil = memo(function PendingVeil({ label, worldW }: { label: string; worldW: number }) {
  const tag = useScreenWidthAtLeast(worldW, 150)
  return <div className="lp-cmp-pending">{tag && <span className="lp-cmp-pending-tag">Rendering · {label}</span>}</div>
})

// ── frame ────────────────────────────────────────────────────────────────────

/** Opens the frame's audit findings: selects the node and switches the right panel to Audit. */
function openAudit(e: ReactMouseEvent, nodeId: string): void {
  e.stopPropagation()
  const s = useStore.getState()
  s.select([nodeId])
  s.setRightTab("audit")
  if (s.rightCollapsed) s.toggleRight()
}

export const FrameNodeView = memo(function FrameNodeView(props: Props) {
  const n = props.data.n as FrameNodeData
  // live components (additive): a workbench story instead of a captured frame
  if (n.live) return <LiveStoryNodeView id={props.id} n={n} selected={!!props.selected} />
  return <CapturedFrameNodeView {...props} />
})

const CapturedFrameNodeView = memo(function CapturedFrameNodeView({ id, data, selected }: Props) {
  const n = data.n as FrameNodeData
  const meta = useStore((s) => frameIndex(s.manifest).get(n.frame))
  const scheme = useStore((s) => (meta ? s.manifest?.themes[meta.theme]?.colorScheme : undefined))
  const proposal = useStore((s) => (n.proposal ? s.board.proposals.find((p) => p.id === n.proposal) : undefined))
  const version = useStore((s) => (n.proposal ? s.proposalVersion[n.proposal] : undefined))
  const pane = usePane()
  const { url: rendered, pending } = useRenderedThumb(pictureKey(n), pane, n.proposal ? undefined : n.tokenSet)
  const renderable = useScreenWidthAtLeast(n.w, RENDER_MIN_SCREEN_W)
  const entered = useStore((s) => s.entered === id)
  const saved = useSavedCount(n.proposal, entered)
  const issues = useStore((s) => s.audit?.perFrame[n.frame])
  const error = useStore((s) => (meta || n.proposal ? undefined : errorFor(s.manifest, n.frame)))
  const live = useIsLive(id, pane?.id ?? null)
  const hovered = useLayerHover((s) => s.id === id)
  const lod = useLod(n.w, n.captionSpace, meta ? Math.min(480, meta.width) : undefined)
  // the "1440 × 1031 · 99%" meta goes before the name gets cut ("Desktop · Lig…")
  const roomyCaption = useScreenWidthAtLeast(n.w, 200)
  // zoomed out, the section's column headers name this frame (screens.columns)
  const headersShown = useFlowStore(useCallback((s: ReactFlowState) => columnHeadersShown(s.transform[2]), []))
  const headed = headersShown && !!n.columnHeaded && !selected && !entered

  const missing = !meta || (!!n.proposal && !proposal)
  const bg = scheme === "dark" ? "#111214" : "#ffffff"
  const style = { "--w": n.w, "--frame-bg": missing ? "transparent" : bg } as CSSProperties
  const small = meta ? stampedUrl(meta.thumbSmall, meta.capturedAt) : undefined
  const full = meta ? stampedUrl(meta.thumb, meta.capturedAt) : undefined
  const liveSrc = n.proposal ? (proposal ? proposalUrl(proposal.file, (version ?? 0) + saved * 10_000) : null) : frameUrl(n.frame, meta?.capturedAt)
  const contrast = issues?.contrast ?? 0
  const offToken = issues?.offToken ?? 0
  const fold = meta && meta.fullPage && meta.height > meta.viewportHeight + 8 && lod.detail
  const cut = meta?.documentHeight && meta.documentHeight > meta.height ? meta.documentHeight : 0

  return (
    <div className="lp-node" data-selected={attr(selected)} data-entered={attr(entered)} data-hover={attr(hovered)} style={style} title={meta ? `${meta.title} — ${n.label}` : n.label}>
      {lod.caption && !headed && (
        // while inspecting, the pill replaces the caption (a narrow frame has no room for both)
        <Caption name={entered ? undefined : n.label} meta={entered || !roomyCaption ? undefined : n.sublabel}>
          {n.proposal && !proposal?.sizes && !entered && <span className="lp-badge lp-badge--proposal">Proposal</span>}
          {n.proposal && <EditingBadge target={{ kind: "proposal", id: n.proposal }} variant="caption" />}
          {n.proposal && !proposal?.sizes && !entered && lod.detail && roomyCaption && <CompareWithSourceChip proposalId={n.proposal} />}
          {entered && <span className="lp-badge lp-badge--inspect">Inspecting · Esc to exit</span>}
          {n.tokenSet && !pane && !entered && lod.detail && roomyCaption && <BoundFrameBadge setId={n.tokenSet} />}
          {!entered && !n.proposal && !n.change && lod.detail && contrast > 0 && (
            <span className="lp-badge lp-badge--fail" role="button" title={`${contrast} text contrast failure${contrast === 1 ? "" : "s"} (WCAG AA) — open in Audit`} onClick={(e) => openAudit(e, id)}>
              <AlertTriangle size={10} strokeWidth={2.5} />
              {contrast}
            </span>
          )}
          {!entered && !n.proposal && !n.change && lod.detail && offToken > 0 && (
            <span className="lp-badge lp-badge--warn" role="button" title={`${offToken} color use${offToken === 1 ? "" : "s"} that match no token — open in Audit`} onClick={(e) => openAudit(e, id)}>
              {offToken} off-token
            </span>
          )}
        </Caption>
      )}
      <div className="lp-surface">
        {missing ? (
          <NotCaptured w={n.w} frame={n.frame} message={n.proposal ? "This proposal is no longer on the board." : error?.message} proposal={!!n.proposal} />
        ) : (
          <>
            {rendered ? (
              <img className="lp-thumb" src={rendered} alt="" draggable={false} decoding="async" onLoad={proposal?.sizes ? (e) => drawingGrew(proposal.id, n.w, (e.currentTarget.naturalHeight / e.currentTarget.naturalWidth) * n.w) : undefined} />
            ) : (
              <>
                <img className="lp-thumb" src={small} alt="" draggable={false} decoding="async" />
                {/* stays under the live iframe so its fade-in never reveals the blurry small thumb */}
                {lod.level === "full" && full && <HiResImage src={full} />}
              </>
            )}
            {pending && renderable && (pane || n.tokenSet) && <PendingVeil label={pane ? pane.label : "colours"} worldW={n.w} />}
            {live && liveSrc && meta && (
              <LiveFrame nodeId={id} frameId={n.frame} src={liveSrc} width={n.w} height={n.h} entered={entered} colorScheme={scheme} tokenSet={n.proposal ? undefined : n.tokenSet} />
            )}
          </>
        )}
        <div className="lp-overlay-host">
          {n.change && <ChangeMarks change={n.change} w={n.w} />}
          <ElementOverlay nodeId={id} frameId={n.frame} />
        </div>
        {fold && !n.change && (
          <div className="lp-fold" style={{ top: meta.viewportHeight }}>
            <span className="lp-fold-tag">Fold · {meta.viewportHeight}</span>
          </div>
        )}
        {cut > 0 && lod.detail && (
          <div className="lp-cut" title={`The page is ${cut} px tall: the frame stops at ${meta?.height} px (defaults.maxFrameHeight)`}>
            <span className="lp-cut-tag">
              Cut at {meta?.height} of {cut} px
            </span>
          </div>
        )}
      </div>
      <div className="lp-ring" />
    </div>
  )
})

function NotCaptured({ w, frame, message, proposal }: { w: number; frame: string; message?: string; proposal?: boolean }) {
  const fs = Math.max(13, Math.min(34, w / 34))
  return (
    <div className="lp-missing" style={{ fontSize: fs }}>
      <ImageOff size={fs * 1.6} strokeWidth={1.5} />
      <div className="lp-missing-title">{proposal ? "Proposal missing" : "Not captured"}</div>
      {message && <div className="lp-missing-msg">{message}</div>}
      <div className="lp-missing-id" style={{ fontSize: fs * 0.72 }}>
        {frame}
      </div>
    </div>
  )
}

// ── clip ─────────────────────────────────────────────────────────────────────

export const ClipNodeView = memo(function ClipNodeView({ id, data, selected }: Props) {
  const n = data.n as ClipNodeData
  const meta = useStore((s) => frameIndex(s.manifest).get(n.frame))
  const scheme = useStore((s) => (meta ? s.manifest?.themes[meta.theme]?.colorScheme : undefined))
  const pane = usePane()
  const { url: rendered, pending } = useRenderedThumb(n.frame, pane)
  const renderable = useScreenWidthAtLeast(n.w, RENDER_MIN_SCREEN_W)
  const entered = useStore((s) => s.entered === id)
  const live = useIsLive(id, pane?.id ?? null)
  const hovered = useLayerHover((s) => s.id === id)
  const lod = useLod(n.w, n.captionSpace)
  const k = n.w / Math.max(1, n.rect.w)
  // the small thumb is ≤ 480 px wide: use it while it still has enough pixels for the clip on screen
  // (judged in device pixels — retina screens need twice as many)
  const smallPx = meta ? (Math.min(480, meta.width) / meta.width) * n.rect.w : 0
  const needFull = useScreenWidthAtLeast(n.w, meta ? (smallPx * 1.05) / devicePixelRatio() : 0)
  const thumb = meta ? (rendered ?? dataUrl(needFull ? meta.thumb : meta.thumbSmall)) : undefined
  const bg = scheme === "dark" ? "#111214" : "#ffffff"

  const frameBox: CSSProperties | undefined = meta
    ? { width: meta.width, height: meta.height, transform: `scale(${k}) translate(${-n.rect.x}px, ${-n.rect.y}px)` }
    : undefined

  return (
    <div className="lp-node" data-selected={attr(selected)} data-entered={attr(entered)} data-hover={attr(hovered)} style={{ "--w": n.w } as CSSProperties} title={n.label}>
      {lod.caption && (n.label || n.sublabel || entered) && (
        // while inspecting, the pill replaces name and size (a 77 px chip has room for one of them)
        <Caption name={entered ? undefined : n.label} meta={entered ? undefined : n.sublabel}>
          {entered && <span className="lp-badge lp-badge--inspect">Inspecting · Esc to exit</span>}
        </Caption>
      )}
      <div className="lp-surface" style={{ "--frame-bg": meta ? bg : "transparent" } as CSSProperties}>
        {meta ? (
          <>
            <div
              className="lp-clip-bg"
              style={{
                backgroundImage: `url("${thumb}")`,
                backgroundSize: `${meta.width * k}px ${meta.height * k}px`,
                backgroundPosition: `${-n.rect.x * k}px ${-n.rect.y * k}px`,
              }}
            />
            {pending && renderable && pane && <PendingVeil label={pane.label} worldW={n.w} />}
            {live && (
              <div className="lp-clip-frame" style={frameBox}>
                <LiveFrame nodeId={id} frameId={n.frame} src={frameUrl(n.frame)} width={meta.width} height={meta.height} entered={entered} colorScheme={scheme} />
              </div>
            )}
          </>
        ) : (
          <NotCaptured w={n.w} frame={n.frame} />
        )}
      </div>
      {meta ? (
        // outside the clipped surface: the element's name/size tags may sit below the clip when the
        // selected element fills it (they would cover the very element being inspected)
        <div className="lp-clip-overlay">
          <div className="lp-clip-frame" style={{ ...frameBox, pointerEvents: "none" }}>
            <ElementOverlay nodeId={id} frameId={n.frame} />
          </div>
        </div>
      ) : null}
      <div className="lp-ring" />
    </div>
  )
})

// ── image ────────────────────────────────────────────────────────────────────

export const ImageNodeView = memo(function ImageNodeView({ id, data, selected }: Props) {
  const n = data.n as ImageNodeData
  const hovered = useLayerHover((s) => s.id === id)
  const lod = useLod(n.w)
  const big = useScreenWidthAtLeast(n.w, 300)
  const src = dataUrl(!big && n.srcSmall ? n.srcSmall : n.src)
  return (
    <div className="lp-node" data-selected={attr(selected)} data-hover={attr(hovered)} style={{ "--w": n.w } as CSSProperties}>
      {lod.caption && n.label && <Caption name={n.label} />}
      <div className="lp-image">
        <img className="lp-thumb" src={src} alt={n.label ?? ""} draggable={false} decoding="async" loading="lazy" />
      </div>
      <div className="lp-ring" />
    </div>
  )
})

// ── native (React board content) ─────────────────────────────────────────────

class NodeErrorBoundary extends Component<{ name: string; children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null }
  static getDerivedStateFromError(error: Error) {
    return { error }
  }
  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`[design-board] board widget "${this.props.name}" crashed`, error, info.componentStack)
  }
  render() {
    if (this.state.error) {
      return (
        <div className="lp-native-missing">
          <div>
            “{this.props.name}” failed to render
            <br />
            <span style={{ opacity: 0.7 }}>{this.state.error.message}</span>
          </div>
        </div>
      )
    }
    return this.props.children
  }
}

export const NativeNodeView = memo(function NativeNodeView({ id, data, selected }: Props) {
  const n = data.n as NativeNodeData
  const hovered = useLayerHover((s) => s.id === id)
  const Comp = nativeRegistry[n.render]
  return (
    <div className="lp-node" data-selected={attr(selected)} data-hover={attr(hovered)}>
      {Comp ? (
        <NodeErrorBoundary name={n.render}>
          <Comp node={n} {...(n.props ?? {})} />
        </NodeErrorBoundary>
      ) : (
        <div className="lp-native-missing">Unknown board widget “{n.render}”</div>
      )}
      <div className="lp-ring" />
    </div>
  )
})

// ── section ──────────────────────────────────────────────────────────────────

/** Below this zoom the 56 px title is unreadable: a constant-size chip replaces it. */
const SECTION_CHIP_ZOOM = 0.2
/** Below this zoom row labels switch to a constant-size compact title. */
const LABEL_COMPACT_ZOOM = 0.42

export const SectionNodeView = memo(function SectionNodeView({ id, data, selected }: Props) {
  const n = data.n as SectionNodeData
  const far = useZoomBelow(SECTION_CHIP_ZOOM)
  // tiny sections get no chip: in dense packings (components page) their chips pile up. A section with
  // no room above it (stacked right under another one in a column) gets its chip inside its top-left
  // corner instead — every section that is wide enough on screen stays named at the fit zoom
  const roomy = useScreenWidthAtLeast(n.w, 44)
  const fits = useFlowStore(useCallback((s: ReactFlowState) => n.captionSpace === undefined || n.captionSpace * s.transform[2] >= 26, [n.captionSpace]))
  const hovered = useLayerHover((s) => s.id === id)
  return (
    <div className="lp-section" data-selected={attr(selected)} data-hover={attr(hovered)} style={{ "--w": n.w } as CSSProperties}>
      <div className="lp-section-head" style={{ visibility: far ? "hidden" : undefined }}>
        {n.eyebrow && <div className="lp-section-eyebrow">{n.eyebrow}</div>}
        <div className="lp-section-title">{n.title}</div>
        {n.description && <div className="lp-section-desc">{n.description}</div>}
        {n.tokenSet && <BoundSectionBar nodeId={id} setId={n.tokenSet} mirrorOf={n.mirrorOf} />}
      </div>
      {far && roomy && (
        // drawn in the viewport portal (above every node): inside the section node it sat under the
        // frames/clips of the section above, which crossed it out in dense packings
        <ViewportPortal>
          <div className="lp-section-chip-anchor" data-inside={attr(!fits)} style={{ left: n.x, top: n.y, "--w": n.w } as CSSProperties}>
            <div
              className="lp-section-chip"
              title={n.eyebrow ? `${n.title} · ${n.eyebrow}` : n.title}
              onClick={(e) => useStore.getState().select([id], e.shiftKey)}
              onDoubleClick={() => useStore.getState().focusNode(id)}
            >
              <b>{n.title}</b>
              {n.eyebrow && <span>{n.eyebrow}</span>}
              {n.tokenSet && <BoundSectionChip setId={n.tokenSet} />}
            </div>
          </div>
        </ViewportPortal>
      )}
    </div>
  )
})

// ── row label ────────────────────────────────────────────────────────────────

export const LabelNodeView = memo(function LabelNodeView({ id, data, selected }: Props) {
  const n = data.n as LabelNodeData
  const hovered = useLayerHover((s) => s.id === id)
  const far = useZoomBelow(LABEL_COMPACT_ZOOM)
  // the compact title extends left into the empty canvas when the label column is narrow on screen,
  // so the row names stay readable at the fit zoom; only at a far overview zoom do they go
  // (in flowed columns — n.roomLeft — only while it has room to say something, not "D…")
  const open = !useZoomBelow(0.025)
  const hasRoom = useScreenWidthAtLeast(n.w + (n.roomLeft ?? Infinity), 72)
  const roomy = open && hasRoom
  return (
    <div className="lp-node" data-selected={attr(selected)} data-hover={attr(hovered)} style={{ "--w": n.w } as CSSProperties}>
      <div className="lp-rowlabel" style={{ visibility: far ? "hidden" : undefined }}>
        {n.eyebrow && <div className="lp-rowlabel-eyebrow">{n.eyebrow}</div>}
        <div className="lp-rowlabel-title">{n.title}</div>
        {n.description && <div className="lp-rowlabel-desc">{n.description}</div>}
      </div>
      {far && roomy && (
        <div className="lp-rowlabel-compact" style={n.roomLeft !== undefined ? ({ "--room": n.roomLeft } as CSSProperties) : undefined}>
          {n.eyebrow && <div className="lp-rowlabel-compact-eyebrow">{n.eyebrow}</div>}
          <div className="lp-rowlabel-compact-title">{n.title}</div>
        </div>
      )}
      <div className="lp-ring" />
    </div>
  )
})

// ── note (annotate's view) ───────────────────────────────────────────────────

export const NoteNodeHost = memo(function NoteNodeHost({ data, selected }: Props) {
  return <NoteNodeView node={data.n as NoteNodeData} selected={selected} />
})

export const nodeTypes = {
  frame: FrameNodeView,
  clip: ClipNodeView,
  image: ImageNodeView,
  native: NativeNodeView,
  section: SectionNodeView,
  label: LabelNodeView,
  note: NoteNodeHost,
}
