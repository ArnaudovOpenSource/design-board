/**
 * Outlines over a frame/clip node, in frame-local px: the hovered element (1 px), the selected
 * element (2 px + "W × H" and component-name tags), flashed elements (a 1.6 s pulse, measured in the
 * live iframe) and, when the Design panel's compare toggle is on, the live capture screenshot at 50 %.
 *
 * The canvas renders this inside every frame/clip node in frame coordinates (for clips the host is
 * the whole frame box, scaled by k = node.w / rect.w and shifted), so rects are drawn as-is and every
 * stroke / tag is divided by zoom × k to stay 1–2 screen px at any zoom.
 */
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react"
import { useViewport } from "@xyflow/react"
import { DATA_URL } from "../../shared/types"
import type { Rect } from "../../shared/types"
import { useStore } from "../store"
import { fetchCensus } from "../lib/api"
import { liveElement, measureEls } from "../lib/inspect"

const BLUE = "#0d99ff"
const FLASH_MS = 1600
const TAG_H = 18

let keyframesInjected = false
function injectKeyframes() {
  if (keyframesInjected || typeof document === "undefined") return
  keyframesInjected = true
  const s = document.createElement("style")
  s.id = "loupe-element-overlay"
  s.textContent = `@keyframes loupe-flash{0%{opacity:0}10%{opacity:1}28%{opacity:.3}46%{opacity:1}64%{opacity:.3}82%{opacity:1}100%{opacity:0}}`
  document.head.appendChild(s)
}

/** Visible part of the frame inside this node (frame px), the node's extra scale, and whether it is a
 *  clip (its overlay is not clipped: boxes are clamped to the clip, tags may sit outside it). */
function useNodeGeometry(nodeId: string): { k: number; bounds: Rect | null; clip: boolean } {
  const node = useStore((s) => s.nodes.find((n) => n.id === nodeId))
  return useMemo(() => {
    if (node?.kind === "clip" && node.rect.w > 0) return { k: node.w / node.rect.w, bounds: node.rect, clip: true }
    // a live frame shows its story's box: the iframe is shifted by the box's offset (live/LiveStoryNode.tsx)
    if (node?.kind === "frame" && node.live) return { k: 1, bounds: { x: node.live.size.x, y: node.live.size.y, w: node.w, h: node.h }, clip: false }
    if (node) return { k: 1, bounds: { x: 0, y: 0, w: node.w, h: node.h }, clip: false }
    return { k: 1, bounds: null, clip: false }
  }, [node])
}

function clampTo(r: Rect, b: Rect | null): Rect {
  if (!b) return r
  const x = Math.max(r.x, b.x)
  const y = Math.max(r.y, b.y)
  return { x, y, w: Math.max(0, Math.min(r.x + r.w, b.x + b.w) - x), h: Math.max(0, Math.min(r.y + r.h, b.y + b.h) - y) }
}

/** Cheap gate rendered in every frame/clip node: only a node with something to draw subscribes to the
 *  camera (useViewport re-renders on every pan/zoom frame). */
export function ElementOverlay({ nodeId, frameId }: { nodeId: string; frameId: string }) {
  const active = useStore((s) => s.hoverEl?.node === nodeId || s.selectedEl?.node === nodeId || s.flash?.node === nodeId || !!s.flashes?.byNode[nodeId] || s.compare === nodeId)
  return active ? <OverlayContent nodeId={nodeId} frameId={frameId} /> : null
}

function OverlayContent({ nodeId, frameId }: { nodeId: string; frameId: string }) {
  const { zoom } = useViewport()
  const hover = useStore((s) => (s.hoverEl?.node === nodeId ? s.hoverEl : null))
  const selected = useStore((s) => (s.selectedEl?.node === nodeId ? s.selectedEl : null))
  const single = useStore((s) => (s.flash?.node === nodeId ? s.flash : null))
  const manyEls = useStore((s) => s.flashes?.byNode[nodeId])
  const manyAt = useStore((s) => s.flashes?.at)
  // the newer of a single flash and a multi-node flash that includes this node
  const flash = useMemo(() => {
    const many = manyEls && manyAt ? { node: nodeId, els: manyEls, at: manyAt } : null
    if (single && many) return single.at >= many.at ? single : many
    return single ?? many
  }, [single, manyEls, manyAt, nodeId])
  const compare = useStore((s) => s.compare === nodeId)
  const frame = useStore((s) => (compare ? s.manifest?.frames.find((f) => f.id === frameId) : undefined))
  const { k, bounds, clip } = useNodeGeometry(nodeId)
  /** one screen px in frame px */
  const px = 1 / Math.max(zoom * k, 0.0001)

  // component name of the selected element's closest instance root
  const cmp = useMemo(() => {
    if (!selected) return null
    const el = liveElement(selected)
    return el?.closest("[data-loupe-inst]")?.getAttribute("data-loupe-cmp") ?? null
  }, [selected])

  const flashRects = useFlashRects(nodeId, frameId, flash)

  if (!hover && !selected && !flashRects.length && !(compare && frame?.original)) return null
  const showHover = hover && !(selected && hover.el === selected.el)

  return (
    <div style={{ position: "absolute", inset: 0, pointerEvents: "none", zIndex: 5 }} aria-hidden>
      {compare && frame?.original ? (
        <img
          src={DATA_URL + frame.original}
          alt=""
          draggable={false}
          style={{ position: "absolute", left: 0, top: 0, width: frame.width, height: "auto", opacity: 0.5 }}
        />
      ) : null}
      {flashRects.map((r, i) => (
        <div
          key={`f${i}-${flash?.at}`}
          style={{
            position: "absolute",
            left: r.x - 3 * px,
            top: r.y - 3 * px,
            width: r.w + 6 * px,
            height: r.h + 6 * px,
            borderRadius: 3 * px,
            boxShadow: `0 0 0 ${2 * px}px ${BLUE}, 0 0 0 ${7 * px}px rgba(13,153,255,.25)`,
            background: "rgba(13,153,255,.10)",
            animation: `loupe-flash ${FLASH_MS}ms ease-out forwards`,
          }}
        />
      ))}
      {showHover ? <Box rect={clip ? clampTo(hover.rect, bounds) : hover.rect} width={px} /> : null}
      {selected ? <Selected rect={clip ? clampTo(selected.rect, bounds) : selected.rect} px={px} bounds={bounds} cmp={cmp} outside={clip} /> : null}
    </div>
  )
}

const fmt = (v: number) => (Math.abs(v - Math.round(v)) < 0.05 ? String(Math.round(v)) : v.toFixed(1))

function Box({ rect, width }: { rect: Rect; width: number }) {
  return (
    <div
      style={{
        position: "absolute",
        left: rect.x,
        top: rect.y,
        width: Math.max(rect.w, 0),
        height: Math.max(rect.h, 0),
        // centered stroke; box-shadow (unlike border/outline) is not rounded up to a whole px before
        // the canvas transform, so 1/zoom stays one screen px at any zoom
        boxShadow: `inset 0 0 0 ${width / 2}px ${BLUE}, 0 0 0 ${width / 2}px ${BLUE}`,
      }}
    />
  )
}

/**
 * Selected element: 2 px box, the component name above-left and "W × H" below-centre. The frame
 * surface clips its overflow, so near an edge the tags move: no room above → the name goes below-left
 * and the size below-right; no room below either → both sit inside the box — except in a clip
 * (`outside`), whose overlay is not clipped: there the tags go just below the clip instead of
 * covering the element being inspected.
 */
function Selected({ rect, px, bounds, cmp, outside }: { rect: Rect; px: number; bounds: Rect | null; cmp: string | null; outside?: boolean }) {
  const h = (TAG_H + 4) * px
  const top0 = bounds ? bounds.y : -Infinity
  const bottom0 = bounds ? bounds.y + bounds.h : Infinity
  const left0 = bounds ? bounds.x : -Infinity
  const right0 = bounds ? bounds.x + bounds.w : Infinity
  const above = rect.y - h >= top0
  const roomBelow = rect.y + rect.h + h <= bottom0
  // outside the clip: room below it is always there (the gap to the next row)
  const below = roomBelow || (!!outside && !above)
  const yBelow = roomBelow ? rect.y + rect.h + 4 * px : below ? bottom0 + 4 * px : Math.min(rect.y + rect.h, bottom0) - h + px
  const size = `${fmt(rect.w)} × ${fmt(rect.h)}`
  const xLeft = Math.max(rect.x, left0)
  const xRight = Math.min(rect.x + rect.w, right0)
  return (
    <>
      <Box rect={rect} width={2 * px} />
      {cmp ? (
        <Tag style={{ left: xLeft, top: above ? rect.y - h : yBelow }} px={px}>
          <span style={{ opacity: 0.8, marginRight: 3 }}>◆</span>
          {cmp}
        </Tag>
      ) : null}
      {cmp && !above ? (
        // side by side when the box is wide enough on screen, else stacked
        rect.w / px >= 190 ? (
          <Tag style={{ left: xRight, top: yBelow }} px={px} anchor="right">
            {size}
          </Tag>
        ) : (
          <Tag style={{ left: xLeft, top: below ? yBelow + h : yBelow - h }} px={px}>
            {size}
          </Tag>
        )
      ) : (
        <Tag style={{ left: rect.x + rect.w / 2, top: yBelow }} px={px} anchor="center">
          {size}
        </Tag>
      )}
    </>
  )
}

function Tag({ style, px, anchor = "left", children }: { style: CSSProperties; px: number; anchor?: "left" | "center" | "right"; children: ReactNode }) {
  const shift = anchor === "center" ? " translateX(-50%)" : anchor === "right" ? " translateX(-100%)" : ""
  return (
    <div
      style={{
        position: "absolute",
        ...style,
        transformOrigin: "0 0",
        transform: `scale(${px})${shift}`,
        whiteSpace: "nowrap",
        height: TAG_H,
        padding: "0 6px",
        borderRadius: 4,
        background: BLUE,
        color: "#fff",
        font: "500 11px/18px 'Inter Variable', Inter, system-ui, sans-serif",
        fontVariantNumeric: "tabular-nums",
        boxShadow: "0 1px 3px rgba(0,0,0,.28)",
      }}
    >
      {children}
    </div>
  )
}

/**
 * Rects of flashed elements for 1.6 s: measured in the live iframe (retried while it mounts/loads);
 * a frame that is not live uses the capture census instead (never a proposal: its DOM was edited).
 */
function useFlashRects(nodeId: string, frameId: string, flash: { node: string; els: string[]; at: number } | null): Rect[] {
  const [rects, setRects] = useState<Rect[]>([])
  const live = useStore((s) => s.liveFrames[nodeId])
  const isProposal = useStore((s) => {
    const n = s.nodes.find((x) => x.id === nodeId)
    return n?.kind === "frame" && !!n.proposal
  })
  const shown = useRef(0)
  useEffect(() => {
    injectKeyframes()
    if (!flash || !flash.els.length || Date.now() - flash.at > 6000) {
      setRects([])
      return
    }
    if (shown.current === flash.at) return // already pulsing for this flash
    let alive = true
    let timer: ReturnType<typeof setTimeout> | undefined
    let censusTried = false
    const show = (rs: Rect[]) => {
      if (!alive || shown.current === flash.at) return
      shown.current = flash.at
      setRects(rs)
    }
    const attempt = () => {
      const r = measureEls(nodeId, flash.els)
      const ok = r?.filter((x): x is Rect => !!x && (x.w > 0 || x.h > 0)) ?? []
      if (ok.length) return show(ok)
      if (!r && !isProposal && !censusTried) {
        censusTried = true
        void fetchCensus(frameId).then((c) => {
          if (!c || !alive) return
          const byId = new Map(c.rows.map((row) => [row.id, row]))
          const rs = flash.els.flatMap((id) => {
            const row = byId.get(id)
            return row && (row.r[2] > 0 || row.r[3] > 0) ? [{ x: row.r[0], y: row.r[1], w: row.r[2], h: row.r[3] }] : []
          })
          if (rs.length) show(rs)
        })
      }
      if (Date.now() - flash.at < 6000) timer = setTimeout(attempt, 150)
    }
    attempt()
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [nodeId, frameId, flash, live, isProposal])
  // the pulse ends on its own timer even when the effect re-runs (live frame mounted meanwhile)
  useEffect(() => {
    if (!rects.length) return
    const t = setTimeout(() => setRects([]), FLASH_MS + 80)
    return () => clearTimeout(t)
  }, [rects])
  return rects
}
