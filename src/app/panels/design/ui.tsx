/** Small Figma-style building blocks shared by the Design and Tokens panels (chrome tokens from styles.css). */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { createPortal } from "react-dom"
import { ChevronDown, ChevronRight } from "lucide-react"
import { normalizeColor, parseColor } from "../../../shared/color"

export function cx(...c: (string | false | null | undefined)[]) {
  return c.filter(Boolean).join(" ")
}

/** "12" / "12.5" / "0.33" — trims float noise. */
export function num(v: number, d = 2): string {
  if (!Number.isFinite(v)) return "–"
  const s = v.toFixed(d)
  return s.includes(".") ? s.replace(/0+$/, "").replace(/\.$/, "") : s
}

export function px(v: string | number | null | undefined): string {
  if (v == null || v === "") return "–"
  const n = typeof v === "number" ? v : parseFloat(v)
  return Number.isFinite(n) ? num(n) : String(v)
}

export function PanelScroll({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx("lp-scroll min-h-0 flex-1 overflow-y-auto overflow-x-hidden", className)}>{children}</div>
}

export function Section({
  title,
  right,
  children,
  collapsible = false,
  defaultOpen = true,
  className,
  count,
}: {
  title: ReactNode
  right?: ReactNode
  children?: ReactNode
  collapsible?: boolean
  defaultOpen?: boolean
  className?: string
  count?: number
}) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <section className={cx("border-b border-line-soft py-2", className)}>
      <header className="flex h-7 items-center gap-1 pl-4 pr-2">
        {collapsible ? (
          <button type="button" onClick={() => setOpen(!open)} className="-ml-2 flex h-6 min-w-0 flex-1 items-center gap-1 rounded px-1 text-left hover:bg-hover">
            {open ? <ChevronDown size={12} className="shrink-0 text-fg-3" /> : <ChevronRight size={12} className="shrink-0 text-fg-3" />}
            <span className="truncate text-2xs font-semibold text-fg">{title}</span>
            {count != null ? <span className="text-2xs text-fg-3">{count}</span> : null}
          </button>
        ) : (
          <h3 className="flex min-w-0 flex-1 items-center gap-1.5 truncate text-2xs font-semibold text-fg">
            {title}
            {count != null ? <span className="font-normal text-fg-3">{count}</span> : null}
          </h3>
        )}
        {right ? <div className="flex shrink-0 items-center gap-0.5">{right}</div> : null}
      </header>
      {!collapsible || open ? <div className="px-4 pt-1">{children}</div> : null}
    </section>
  )
}

export function Row({ label, children, className, title }: { label?: ReactNode; children: ReactNode; className?: string; title?: string }) {
  return (
    <div className={cx("flex min-h-7 items-center gap-2 text-2xs", className)} title={title}>
      {label != null ? <div className="w-[72px] shrink-0 truncate text-fg-3">{label}</div> : null}
      <div className="flex min-w-0 flex-1 items-center gap-1.5">{children}</div>
    </div>
  )
}

/** Read-only value box (Figma property field look). */
export function Field({ icon, children, title, mono, className, onClick }: { icon?: ReactNode; children: ReactNode; title?: string; mono?: boolean; className?: string; onClick?: () => void }) {
  const Tag = onClick ? "button" : "div"
  return (
    <Tag
      type={onClick ? "button" : undefined}
      onClick={onClick}
      title={title}
      className={cx(
        "flex h-6 min-w-0 items-center gap-1.5 rounded-[5px] bg-panel-2 px-1.5 text-left text-2xs text-fg",
        mono && "font-mono text-[10.5px]",
        onClick && "hover:bg-active",
        className,
      )}
    >
      {icon != null ? <span className="flex shrink-0 items-center text-fg-3">{icon}</span> : null}
      <span className="min-w-0 flex-1 truncate tabular-nums">{children}</span>
    </Tag>
  )
}

const CHECKER = "repeating-conic-gradient(#8a8a8a 0 25%, #cfcfcf 0 50%) 0 0 / 6px 6px"

export function Swatch({ color, size = 14, title, className, split }: { color: string | null | undefined; size?: number; title?: string; className?: string; split?: string | null }) {
  const c = color ?? ""
  const translucent = !!c && (parseColor(c)?.a ?? 1) < 1
  return (
    <span
      title={title}
      className={cx("relative inline-block shrink-0 overflow-hidden rounded-[3px]", className)}
      style={{ width: size, height: size, boxShadow: "inset 0 0 0 1px rgb(127 127 127 / 0.35)", background: translucent || !c ? CHECKER : undefined }}
    >
      {c ? <span className="absolute inset-0" style={{ background: c }} /> : <span className="absolute inset-0 flex items-center justify-center text-[8px] text-fg-3">?</span>}
      {split ? <span className="absolute inset-y-0 right-0 w-1/2" style={{ background: split, boxShadow: "inset 1px 0 0 rgb(127 127 127 / 0.5)" }} /> : null}
      <span className="pointer-events-none absolute inset-0 rounded-[3px]" style={{ boxShadow: "inset 0 0 0 1px rgb(127 127 127 / 0.35)" }} />
    </span>
  )
}

export function IconBtn({
  children,
  label,
  onClick,
  active,
  disabled,
  className,
  tone,
  ref,
}: {
  children: ReactNode
  label: string
  onClick?: (e: React.MouseEvent) => void
  active?: boolean
  disabled?: boolean
  className?: string
  tone?: "danger"
  ref?: React.Ref<HTMLButtonElement>
}) {
  return (
    <button
      ref={ref}
      type="button"
      title={label}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className={cx(
        "inline-flex h-6 min-w-6 items-center justify-center rounded-[5px] px-1 text-fg-2 hover:bg-hover hover:text-fg disabled:pointer-events-none disabled:opacity-35",
        active && "bg-accent-soft text-accent-fg hover:bg-accent-soft",
        tone === "danger" && "hover:text-danger",
        className,
      )}
    >
      {children}
    </button>
  )
}

export function Button({ children, onClick, primary, disabled, className, title, tone }: { children: ReactNode; onClick?: () => void; primary?: boolean; disabled?: boolean; className?: string; title?: string; tone?: "danger" | "proposal" }) {
  return (
    <button
      type="button"
      title={title}
      disabled={disabled}
      onClick={onClick}
      className={cx(
        "inline-flex h-7 items-center justify-center gap-1.5 rounded-[5px] px-2.5 text-2xs font-medium disabled:pointer-events-none disabled:opacity-40",
        primary ? "bg-accent text-on-accent hover:bg-accent-hover" : "bg-panel-2 text-fg hover:bg-active",
        tone === "danger" && !primary && "text-danger",
        tone === "proposal" && "bg-[var(--ui-proposal-fill)] text-white hover:brightness-110",
        className,
      )}
    >
      {children}
    </button>
  )
}

export function Badge({ tone = "muted", children, title }: { tone?: "ok" | "warn" | "fail" | "muted" | "accent" | "proposal"; children: ReactNode; title?: string }) {
  const cls = {
    ok: "text-ok bg-[color-mix(in_srgb,var(--ui-ok)_16%,transparent)]",
    warn: "text-warn bg-[color-mix(in_srgb,var(--ui-warn)_16%,transparent)]",
    fail: "text-danger bg-[color-mix(in_srgb,var(--ui-danger)_16%,transparent)]",
    muted: "text-fg-2 bg-hover",
    accent: "text-accent-fg bg-accent-soft",
    proposal: "text-white bg-[var(--ui-proposal-fill)]",
  }[tone]
  return (
    <span title={title} className={cx("inline-flex h-4 shrink-0 items-center rounded px-1 text-[10px] font-semibold leading-4 tracking-[0.01em]", cls)}>
      {children}
    </span>
  )
}

export function Hint({ children, className }: { children: ReactNode; className?: string }) {
  return <p className={cx("text-2xs leading-4 text-fg-3", className)}>{children}</p>
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="lp-kbd">{children}</kbd>
}

/** A floating box anchored to an element (portal, clamped to the window). */
export function Floating({ anchor, children, onClose, width = 280, placement = "left" }: { anchor: HTMLElement | null; children: ReactNode; onClose?: () => void; width?: number; placement?: "left" | "below" }) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)
  useLayoutEffect(() => {
    if (!anchor) return
    const place = () => {
      const r = anchor.getBoundingClientRect()
      const h = ref.current?.offsetHeight ?? 200
      const vw = window.innerWidth
      const vh = window.innerHeight
      let left: number
      let top: number
      if (placement === "left") {
        left = r.left - width - 8
        if (left < 8) left = Math.min(vw - width - 8, r.right + 8)
        top = Math.min(Math.max(8, r.top - 8), vh - h - 8)
      } else {
        left = Math.min(Math.max(8, r.left), vw - width - 8)
        top = r.bottom + 4
        if (top + h > vh - 8) top = Math.max(8, r.top - h - 4)
      }
      setPos({ left, top })
    }
    place()
    const ro = new ResizeObserver(place)
    if (ref.current) ro.observe(ref.current)
    window.addEventListener("resize", place)
    return () => {
      ro.disconnect()
      window.removeEventListener("resize", place)
    }
  }, [anchor, width, placement])
  useEffect(() => {
    if (!onClose) return
    const down = (e: PointerEvent) => {
      const t = e.target as Node
      if (ref.current?.contains(t) || anchor?.contains(t)) return
      onClose()
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener("pointerdown", down, true)
    window.addEventListener("keydown", key, true)
    return () => {
      window.removeEventListener("pointerdown", down, true)
      window.removeEventListener("keydown", key, true)
    }
  }, [anchor, onClose])
  if (!anchor) return null
  return createPortal(
    <div
      ref={ref}
      className="lp-pop fixed z-[1000] rounded-lg bg-raised text-2xs text-fg shadow-pop"
      style={{ left: pos?.left ?? -9999, top: pos?.top ?? -9999, width }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {children}
    </div>,
    document.body,
  )
}

/** Hover card: shows `content` next to the trigger after a short delay. */
export function HoverCard({ children, content, width = 300, className }: { children: ReactNode; content: () => ReactNode; width?: number; className?: string }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const ref = useRef<HTMLSpanElement>(null)
  useEffect(() => () => clearTimeout(timer.current), [])
  return (
    <span
      ref={ref}
      className={className}
      onMouseEnter={() => {
        clearTimeout(timer.current)
        timer.current = setTimeout(() => setAnchor(ref.current), 250)
      }}
      onMouseLeave={() => {
        clearTimeout(timer.current)
        timer.current = setTimeout(() => setAnchor(null), 120)
      }}
    >
      {children}
      {anchor ? (
        <Floating anchor={anchor} width={width}>
          <div
            onMouseEnter={() => clearTimeout(timer.current)}
            onMouseLeave={() => {
              clearTimeout(timer.current)
              timer.current = setTimeout(() => setAnchor(null), 120)
            }}
          >
            {content()}
          </div>
        </Floating>
      ) : null}
    </span>
  )
}

export interface MenuItem {
  label: ReactNode
  onSelect?: () => void
  icon?: ReactNode
  hint?: ReactNode
  checked?: boolean
  danger?: boolean
  disabled?: boolean
  separator?: boolean
}

export function Menu({ anchor, items, onClose, width = 220 }: { anchor: HTMLElement | null; items: MenuItem[]; onClose: () => void; width?: number }) {
  return (
    <Floating anchor={anchor} onClose={onClose} width={width} placement="below">
      <div className="py-1" role="menu">
        {items.map((it, i) =>
          it.separator ? (
            <div key={i} className="my-1 h-px bg-line-soft" />
          ) : (
            <button
              key={i}
              type="button"
              role="menuitem"
              disabled={it.disabled}
              onClick={() => {
                onClose()
                it.onSelect?.()
              }}
              className={cx(
                "flex h-7 w-full items-center gap-2 px-3 text-left text-2xs hover:bg-accent hover:text-on-accent disabled:pointer-events-none disabled:opacity-40",
                it.danger && "text-danger",
              )}
            >
              <span className="flex w-3.5 shrink-0 items-center justify-center">{it.checked ? "✓" : it.icon}</span>
              <span className="min-w-0 flex-1 truncate">{it.label}</span>
              {it.hint ? <span className="shrink-0 opacity-60">{it.hint}</span> : null}
            </button>
          ),
        )}
      </div>
    </Floating>
  )
}

/** Small transient message at the bottom of the panel. */
export function useToast(): [ReactNode, (msg: string) => void] {
  const [msg, setMsg] = useState<string | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  const show = (m: string) => {
    setMsg(m)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setMsg(null), 2200)
  }
  const node = msg ? (
    <div className="lp-fade pointer-events-none absolute bottom-3 left-1/2 z-10 -translate-x-1/2 whitespace-nowrap rounded-md bg-raised px-2.5 py-1.5 text-2xs text-fg shadow-pop">{msg}</div>
  ) : null
  return [node, show]
}

// ── color helpers for display ────────────────────────────────────────────────────────────────────

let probe: HTMLElement | null = null
const probeCache = new Map<string, string | null>()

/** Any CSS color expression (incl. color-mix(), relative colors) → "#rrggbb[aa]" via the browser, null if not a color. */
export function cssColorHex(value: string | null | undefined): string | null {
  if (!value) return null
  const v = value.trim()
  const fast = normalizeColor(v)
  if (fast) return fast
  if (v.includes("var(")) return null
  if (probeCache.has(v)) return probeCache.get(v)!
  let out: string | null = null
  try {
    if (!probe) {
      probe = document.createElement("span")
      probe.style.display = "none"
      document.body.appendChild(probe)
    }
    probe.style.color = ""
    probe.style.color = v
    if (probe.style.color) out = normalizeColor(getComputedStyle(probe).color)
  } catch {
    out = null
  }
  if (probeCache.size > 2000) probeCache.clear()
  probeCache.set(v, out)
  return out
}
