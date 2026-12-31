/**
 * Chrome primitives shared by the toolbar and panels: icon buttons, toggle chips, menus, tooltips.
 * Tooltips are attribute-driven: any element with data-tip="Label" (and optional data-tip-kbd="⇧1")
 * gets one from the single <TooltipLayer/>, so every panel can use them for free.
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type Ref,
} from "react"
import { createPortal } from "react-dom"
import { Check } from "lucide-react"

export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ")
}

export const IS_MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)
export const MOD = IS_MAC ? "⌘" : "Ctrl+"

// ── buttons ──────────────────────────────────────────────────────────────────

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { ref?: Ref<HTMLButtonElement> }

export function IconButton({
  label,
  kbd,
  active,
  size = 32,
  className,
  children,
  ref,
  ...rest
}: ButtonProps & { label: string; kbd?: string; active?: boolean; size?: number }) {
  return (
    <button
      ref={ref}
      type="button"
      aria-label={label}
      aria-pressed={active === undefined ? undefined : active}
      data-tip={label}
      data-tip-kbd={kbd}
      className={cx(
        "inline-flex shrink-0 items-center justify-center rounded-md transition-colors duration-100",
        active ? "bg-accent text-on-accent" : "text-fg-2 hover:bg-hover hover:text-fg",
        "disabled:pointer-events-none disabled:opacity-40",
        className,
      )}
      style={{ width: size, height: size }}
      {...rest}
    >
      {children}
    </button>
  )
}

/** A small toggle used in filter groups (theme, viewport). */
export function Chip({
  active,
  className,
  children,
  ref,
  ...rest
}: ButtonProps & { active: boolean }) {
  return (
    <button
      ref={ref}
      type="button"
      aria-pressed={active}
      className={cx(
        "inline-flex h-6 items-center gap-1.5 rounded-[5px] px-2 text-2xs font-medium transition-colors duration-100",
        active ? "bg-raised text-fg shadow-[0_0_0_1px_var(--ui-line-soft),0_1px_2px_rgb(0_0_0/0.12)]" : "text-fg-3 hover:text-fg-2",
        className,
      )}
      {...rest}
    >
      {children}
    </button>
  )
}

export function ChipGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} className="flex h-7 items-center gap-0.5 rounded-md bg-panel-2 p-0.5">
      {children}
    </div>
  )
}

export function Divider({ vertical = true, className }: { vertical?: boolean; className?: string }) {
  return vertical ? <div className={cx("mx-1 h-5 w-px shrink-0 bg-line", className)} /> : <div className={cx("my-1 h-px w-full bg-line-soft", className)} />
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="lp-kbd">{children}</kbd>
}

export function Spinner({ size = 16, className }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" className={className} style={{ animation: "lp-spin 0.8s linear infinite" }} aria-hidden>
      <circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" strokeOpacity="0.2" strokeWidth="1.75" />
      <path d="M14.5 8A6.5 6.5 0 0 0 8 1.5" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
    </svg>
  )
}

// ── menu ─────────────────────────────────────────────────────────────────────

export interface MenuTriggerProps {
  ref: Ref<HTMLButtonElement>
  onClick: () => void
  "aria-haspopup": "menu"
  "aria-expanded": boolean
  "data-open"?: ""
}

const ITEM_SELECTOR = '[role^="menuitem"]:not([disabled])'

export function Menu({
  trigger,
  children,
  align = "start",
  minWidth = 200,
  label,
}: {
  trigger: (p: MenuTriggerProps) => ReactNode
  children: (close: () => void) => ReactNode
  align?: "start" | "end"
  minWidth?: number
  label?: string
}) {
  const [open, setOpen] = useState(false)
  const btn = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ left: -9999, top: -9999 })

  const close = useCallback((refocus = true) => {
    setOpen(false)
    if (refocus) btn.current?.focus({ preventScroll: true })
  }, [])

  useLayoutEffect(() => {
    if (!open || !btn.current || !menu.current) return
    const r = btn.current.getBoundingClientRect()
    const m = menu.current.getBoundingClientRect()
    let left = align === "end" ? r.right - m.width : r.left
    left = Math.max(8, Math.min(left, window.innerWidth - m.width - 8))
    let top = r.bottom + 6
    if (top + m.height > window.innerHeight - 8) top = Math.max(8, r.top - m.height - 6)
    setPos({ left, top })
    const first = menu.current.querySelector<HTMLElement>('[aria-checked="true"]') ?? menu.current.querySelector<HTMLElement>(ITEM_SELECTOR)
    first?.focus({ preventScroll: true })
  }, [open, align])

  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node
      if (menu.current?.contains(t) || btn.current?.contains(t)) return
      close(false)
    }
    const onBlur = () => close(false)
    document.addEventListener("pointerdown", onDown, true)
    window.addEventListener("resize", onBlur)
    window.addEventListener("blur", onBlur)
    return () => {
      document.removeEventListener("pointerdown", onDown, true)
      window.removeEventListener("resize", onBlur)
      window.removeEventListener("blur", onBlur)
    }
  }, [open, close])

  const onKeyDown = (e: ReactKeyboardEvent) => {
    const items = Array.from(menu.current?.querySelectorAll<HTMLElement>(ITEM_SELECTOR) ?? [])
    const i = items.indexOf(document.activeElement as HTMLElement)
    const go = (j: number) => items[(j + items.length) % items.length]?.focus()
    if (e.key === "ArrowDown") go(i + 1)
    else if (e.key === "ArrowUp") go(i < 0 ? items.length - 1 : i - 1)
    else if (e.key === "Home") go(0)
    else if (e.key === "End") go(items.length - 1)
    else if (e.key === "Escape") close()
    else if (e.key === "Tab") close(false)
    else return
    e.preventDefault()
    e.stopPropagation()
  }

  return (
    <>
      {trigger({
        ref: btn,
        onClick: () => setOpen((o) => !o),
        "aria-haspopup": "menu",
        "aria-expanded": open,
        "data-open": open ? "" : undefined,
      })}
      {open &&
        createPortal(
          <div
            ref={menu}
            role="menu"
            aria-label={label}
            onKeyDown={onKeyDown}
            className="lp-anim-in fixed z-50 rounded-lg bg-raised p-1 text-fg shadow-pop"
            style={{ left: pos.left, top: pos.top, minWidth }}
          >
            {children(() => close())}
          </div>,
          document.body,
        )}
    </>
  )
}

export function MenuItem({
  icon,
  children,
  shortcut,
  checked,
  disabled,
  onSelect,
  hint,
}: {
  icon?: ReactNode
  children: ReactNode
  shortcut?: string
  checked?: boolean
  disabled?: boolean
  onSelect: () => void
  hint?: string
}) {
  return (
    <button
      type="button"
      role={checked === undefined ? "menuitem" : "menuitemradio"}
      aria-checked={checked}
      disabled={disabled}
      onClick={onSelect}
      className="group flex h-7 w-full items-center gap-2 rounded-md px-2 text-left text-2xs text-fg outline-none hover:bg-accent hover:text-on-accent focus-visible:bg-accent focus-visible:text-on-accent focus:bg-accent focus:text-on-accent disabled:opacity-40"
    >
      <span className="flex w-4 shrink-0 justify-center text-fg-2 group-hover:text-on-accent group-focus:text-on-accent">
        {checked ? <Check size={13} strokeWidth={2.25} /> : icon}
      </span>
      <span className="min-w-0 flex-auto truncate">{children}</span>
      {hint && <span className="truncate text-fg-3 group-hover:text-on-accent/70 group-focus:text-on-accent/70">{hint}</span>}
      {shortcut && <span className="shrink-0 pl-3 text-fg-3 tabular-nums group-hover:text-on-accent/70 group-focus:text-on-accent/70">{shortcut}</span>}
    </button>
  )
}

export function MenuSeparator() {
  return <div role="separator" className="mx-1 my-1 h-px bg-line-soft" />
}

export function MenuLabel({ children }: { children: ReactNode }) {
  return <div className="px-2 pb-1 pt-1.5 text-[10px] font-semibold uppercase tracking-[0.06em] text-fg-3">{children}</div>
}

// ── tooltips ─────────────────────────────────────────────────────────────────

interface TipState {
  text: string
  kbd?: string
  x: number
  y: number
  below: boolean
}

/** One tooltip for the whole app, driven by data-tip / data-tip-kbd attributes. */
export function TooltipLayer() {
  const [tip, setTip] = useState<TipState | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const [dx, setDx] = useState(0)

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    let current: Element | null = null
    let warmUntil = 0
    let shown = false

    const show = (el: Element) => {
      const text = el.getAttribute("data-tip")
      if (!text || !el.isConnected) return
      const r = el.getBoundingClientRect()
      const below = r.bottom + 36 < window.innerHeight
      shown = true
      setTip({ text, kbd: el.getAttribute("data-tip-kbd") ?? undefined, x: r.left + r.width / 2, y: below ? r.bottom + 6 : r.top - 6, below })
    }
    const hide = () => {
      clearTimeout(timer)
      if (shown) warmUntil = performance.now() + 500
      shown = false
      current = null
      setTip(null)
    }
    const onOver = (e: PointerEvent) => {
      if (e.pointerType === "touch") return
      const el = (e.target as Element | null)?.closest?.("[data-tip]") ?? null
      if (el === current) return
      clearTimeout(timer)
      if (shown) {
        warmUntil = performance.now() + 500
        shown = false
        setTip(null)
      }
      current = el
      if (!el) return
      timer = setTimeout(() => show(el), performance.now() < warmUntil ? 30 : 550)
    }
    const onFocus = (e: FocusEvent) => {
      const el = e.target as Element | null
      if (!el?.matches?.(":focus-visible") || !el.hasAttribute("data-tip")) return
      clearTimeout(timer)
      current = el
      show(el)
    }
    document.addEventListener("pointerover", onOver)
    document.addEventListener("pointerdown", hide, true)
    document.addEventListener("keydown", hide, true)
    document.addEventListener("wheel", hide, { capture: true, passive: true })
    document.addEventListener("focusin", onFocus)
    document.addEventListener("focusout", hide)
    window.addEventListener("blur", hide)
    return () => {
      clearTimeout(timer)
      document.removeEventListener("pointerover", onOver)
      document.removeEventListener("pointerdown", hide, true)
      document.removeEventListener("keydown", hide, true)
      document.removeEventListener("wheel", hide, true)
      document.removeEventListener("focusin", onFocus)
      document.removeEventListener("focusout", hide)
      window.removeEventListener("blur", hide)
    }
  }, [])

  useLayoutEffect(() => {
    if (!tip || !box.current) return
    const w = box.current.offsetWidth
    const left = tip.x - w / 2
    setDx(left < 8 ? 8 - left : left + w > window.innerWidth - 8 ? window.innerWidth - 8 - (left + w) : 0)
  }, [tip])

  if (!tip) return null
  return createPortal(
    <div
      ref={box}
      role="tooltip"
      className="lp-anim-fade pointer-events-none fixed z-[70] flex max-w-[280px] items-center gap-2 rounded-[5px] bg-[#1f1f1f] px-2 py-[5px] text-2xs font-medium text-white shadow-[0_2px_8px_rgb(0_0_0/0.3)]"
      style={{ left: tip.x + dx, top: tip.y, transform: `translate(-50%, ${tip.below ? "0" : "-100%"})` }}
    >
      <span>{tip.text}</span>
      {tip.kbd && <span className="text-white/50">{tip.kbd}</span>}
    </div>,
    document.body,
  )
}

// ── logo ─────────────────────────────────────────────────────────────────────

/** The Design Board mark: a circle, a square and a triangle on a canvas (the small drawing of brand/artwork.png; the canvas is light or dark with the board). */
export function BoardMark({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" aria-hidden>
      <defs>
        <linearGradient id="lp-mark-c" x1="0" y1="0" x2=".7" y2="1"><stop offset="0" stopColor="#f6b26b"/><stop offset=".6" stopColor="#ee4a6b"/><stop offset="1" stopColor="#e2409a"/></linearGradient>
        <linearGradient id="lp-mark-s" x1=".7" y1="0" x2=".3" y2="1"><stop offset="0" stopColor="#bd6bf7"/><stop offset="1" stopColor="#5a35e6"/></linearGradient>
        <linearGradient id="lp-mark-t" x1="0" y1="1" x2=".8" y2=".2"><stop offset="0" stopColor="#5fd4fb"/><stop offset="1" stopColor="#3f7df6"/></linearGradient>
      </defs>
      <rect width="20" height="20" rx="4.5" fill="var(--mark-tile)"/>
      <rect x=".25" y=".25" width="19.5" height="19.5" rx="4.25" fill="none" stroke="var(--mark-line)" strokeWidth=".5"/>
      <rect x="8.6" y="5.2" width="9.6" height="9.4" rx="2.3" fill="url(#lp-mark-s)"/>
      <circle cx="7.1" cy="7.6" r="5.3" fill="url(#lp-mark-c)" fillOpacity=".88"/>
      <path d="M8.3 9.8 12.2 16.2H4.4Z" fill="url(#lp-mark-t)" stroke="url(#lp-mark-t)" strokeWidth="2.2" strokeLinejoin="round"/>
    </svg>
  )
}
