/**
 * A compact HSV colour picker (saturation/value square + hue strip) for the Tweak panel. It reports
 * every move (`onChange`, the caller throttles) and the release (`onCommit`), and flags dragging in the
 * tweak state so thumbnails re-render only after the release.
 */
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react"
import { parseColor, rgbaToHex } from "../../shared/color"
import { useTweak } from "./state"

interface Hsv {
  h: number
  s: number
  v: number
}

function hexToHsv(hex: string): Hsv | null {
  const c = parseColor(hex)
  if (!c) return null
  const { r, g, b } = c
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const d = max - min
  let h = 0
  if (d) {
    if (max === r) h = ((g - b) / d) % 6
    else if (max === g) h = (b - r) / d + 2
    else h = (r - g) / d + 4
    h *= 60
    if (h < 0) h += 360
  }
  return { h, s: max ? d / max : 0, v: max }
}

function hsvToHex({ h, s, v }: Hsv): string {
  const f = (n: number) => {
    const k = (n + h / 60) % 6
    return v - v * s * Math.max(0, Math.min(k, 4 - k, 1))
  }
  return rgbaToHex({ r: f(5), g: f(3), b: f(1), a: 1 }) ?? "#000000"
}

const clamp = (v: number) => Math.max(0, Math.min(1, v))

export function ColorPicker({ value, onChange, onCommit }: { value: string; onChange: (hex: string) => void; onCommit?: (hex: string) => void }) {
  const [hsv, setHsv] = useState<Hsv>(() => hexToHsv(value) ?? { h: 0, s: 0, v: 0 })
  const dragging = useRef<"sv" | "h" | null>(null)
  const last = useRef(value)
  // follow outside changes (hex typed, someone else's edit) unless they are our own echo
  useEffect(() => {
    if (dragging.current || value.toLowerCase() === last.current.toLowerCase()) return
    const next = hexToHsv(value)
    if (next) setHsv((cur) => ({ ...next, h: next.s < 0.01 ? cur.h : next.h }))
    last.current = value
  }, [value])

  const emit = (next: Hsv) => {
    setHsv(next)
    const hex = hsvToHex(next)
    last.current = hex
    onChange(hex)
  }

  const start = (kind: "sv" | "h") => (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.preventDefault()
    const el = e.currentTarget
    el.setPointerCapture(e.pointerId)
    dragging.current = kind
    useTweak.setState({ dragging: true })
    let cur = hsv
    const apply = (ev: ReactPointerEvent | PointerEvent) => {
      const r = el.getBoundingClientRect()
      cur =
        kind === "sv"
          ? { ...cur, s: clamp((ev.clientX - r.left) / r.width), v: 1 - clamp((ev.clientY - r.top) / r.height) }
          : { ...cur, h: clamp((ev.clientX - r.left) / r.width) * 359.9 }
      emit(cur)
    }
    apply(e)
    const move = (ev: PointerEvent) => apply(ev)
    const up = () => {
      el.removeEventListener("pointermove", move)
      el.removeEventListener("pointerup", up)
      el.removeEventListener("pointercancel", up)
      dragging.current = null
      useTweak.setState({ dragging: false })
      onCommit?.(hsvToHex(cur))
    }
    el.addEventListener("pointermove", move)
    el.addEventListener("pointerup", up)
    el.addEventListener("pointercancel", up)
  }

  const hue = hsvToHex({ h: hsv.h, s: 1, v: 1 })
  return (
    <div className="tw-picker">
      <div
        className="tw-picker-sv"
        style={{ background: `linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, ${hue})` }}
        onPointerDown={start("sv")}
        role="slider"
        aria-label="Saturation and brightness"
        aria-valuetext={hsvToHex(hsv)}
      >
        <span className="tw-picker-knob" style={{ left: `${hsv.s * 100}%`, top: `${(1 - hsv.v) * 100}%`, background: hsvToHex(hsv) }} />
      </div>
      <div className="tw-picker-hue" onPointerDown={start("h")} role="slider" aria-label="Hue" aria-valuenow={Math.round(hsv.h)} aria-valuemin={0} aria-valuemax={360}>
        <span className="tw-picker-hue-knob" style={{ left: `${(hsv.h / 360) * 100}%`, background: hue }} />
      </div>
    </div>
  )
}
