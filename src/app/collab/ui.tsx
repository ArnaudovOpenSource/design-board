/**
 * Small presence UI pieces: the avatar (initial on the person's colour; the agent with a sparkle) and
 * an anchored popover for the identity editor and the people list. The shell's Menu is for menu
 * items (it takes Home / End / arrows), so a popover with a text field needs its own.
 */
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react"
import { createPortal } from "react-dom"
import { Sparkles } from "lucide-react"
import { IDENTITY_COLORS } from "./identity"
import { initial, inkOn } from "./peers"
import "./collab.css"

export function Avatar({
  name,
  color,
  size = 24,
  agent,
  idle,
  presenting,
  ring,
  offline,
  className,
}: {
  name: string
  color: string
  size?: number
  agent?: boolean
  idle?: boolean
  presenting?: boolean
  /** a ring in their colour (I follow them) */
  ring?: boolean
  offline?: boolean
  className?: string
}) {
  const style = { "--c": color, "--ink": inkOn(color), "--s": `${size}px` } as CSSProperties
  return (
    <span
      className={`lp-av${agent ? " lp-av-agent" : ""}${className ? ` ${className}` : ""}`}
      style={style}
      data-idle={idle ? "" : undefined}
      data-presenting={presenting ? "" : undefined}
      data-ring={ring ? "" : undefined}
      data-offline={offline ? "" : undefined}
      aria-hidden
    >
      {agent ? <Sparkles size={Math.round(size * 0.55)} strokeWidth={2} /> : initial(name)}
    </span>
  )
}

/** A row of colour swatches (the multiplayer palette). */
export function Swatches({
  value,
  onPick,
  taken = [],
  size = 22,
  surface = "var(--ui-panel)",
}: {
  value: string
  onPick(color: string): void
  taken?: readonly string[]
  size?: number
  /** the background behind the swatches (the gap of the selected ring) */
  surface?: string
}) {
  const used = new Set(taken.map((c) => c.toLowerCase()))
  return (
    <div role="radiogroup" aria-label="Colour" className="flex flex-wrap" style={{ gap: size < 22 ? 5 : 6 }}>
      {IDENTITY_COLORS.map((c) => {
        const on = c.toLowerCase() === value.toLowerCase()
        return (
          <button
            key={c}
            type="button"
            role="radio"
            aria-checked={on}
            aria-label={`Colour ${c}${used.has(c) && !on ? " (someone online uses it)" : ""}`}
            data-tip={used.has(c) && !on ? "Someone online uses this colour" : undefined}
            onClick={() => onPick(c)}
            className="relative grid place-items-center rounded-full transition-transform duration-100 hover:scale-110"
            style={{ width: size, height: size, background: c, boxShadow: on ? `0 0 0 2px ${surface}, 0 0 0 4px ${c}` : undefined }}
          >
            {used.has(c) && !on && <span className="h-1.5 w-1.5 rounded-full" style={{ background: inkOn(c), opacity: 0.7 }} />}
          </button>
        )
      })}
    </div>
  )
}

/** A popover under `anchor` (right-aligned by default); closes on outside pointerdown, Esc, blur, resize. */
export function Popover({
  anchor,
  open,
  onClose,
  children,
  align = "end",
  width = 260,
  label,
}: {
  anchor: HTMLElement | null
  open: boolean
  onClose(): void
  children: ReactNode
  align?: "start" | "end"
  width?: number
  label: string
}) {
  const box = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ left: -9999, top: -9999 })

  useLayoutEffect(() => {
    if (!open || !anchor || !box.current) return
    const r = anchor.getBoundingClientRect()
    const m = box.current.getBoundingClientRect()
    let left = align === "end" ? r.right - m.width : r.left
    left = Math.max(8, Math.min(left, window.innerWidth - m.width - 8))
    let top = r.bottom + 8
    if (top + m.height > window.innerHeight - 8) top = Math.max(8, r.top - m.height - 8)
    setPos({ left, top })
  }, [open, anchor, align])

  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node
      if (box.current?.contains(t) || anchor?.contains(t)) return
      onClose()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return
      e.stopPropagation()
      onClose()
      anchor?.focus({ preventScroll: true })
    }
    document.addEventListener("pointerdown", onDown, true)
    window.addEventListener("keydown", onKey, true)
    window.addEventListener("resize", onClose)
    window.addEventListener("blur", onClose)
    return () => {
      document.removeEventListener("pointerdown", onDown, true)
      window.removeEventListener("keydown", onKey, true)
      window.removeEventListener("resize", onClose)
      window.removeEventListener("blur", onClose)
    }
  }, [open, anchor, onClose])

  if (!open) return null
  return createPortal(
    <div
      ref={box}
      role="dialog"
      aria-label={label}
      data-collab-ui=""
      className="lp-anim-in fixed z-50 rounded-lg bg-raised p-1 text-fg shadow-pop"
      style={{ left: pos.left, top: pos.top, width }}
    >
      {children}
    </div>,
    document.body,
  )
}
