/**
 * Reading a live story document (same origin): the design alternatives it registered
 * (`window.__DS_ALTERNATIVES__`, the workbench's design-system/lib/alternatives.tsx) and the current
 * story's args / argTypes (Storybook's preview), reduced to the controls the Design panel offers.
 * Also: the React component names an element belongs to (dev builds keep them on the fibers).
 */
import type { AltComponent, ArgControl, FrameDocState } from "./store"

interface Channel {
  emit(event: string, payload: unknown): void
  on(event: string, fn: (...a: unknown[]) => void): void
  off(event: string, fn: (...a: unknown[]) => void): void
}

interface ArgType {
  name?: string
  description?: string
  options?: unknown[]
  control?: { type?: string } | string | false | null
  type?: { name?: string; value?: unknown[] } | string
  table?: { disable?: boolean }
}

export type StorybookWindow = Window & {
  __STORYBOOK_ADDONS_CHANNEL__?: Channel
  __STORYBOOK_PREVIEW__?: {
    currentRender?: { id?: string; story?: { id?: string; argTypes?: Record<string, ArgType>; initialArgs?: Record<string, unknown> } }
    storyStoreValue?: { args?: { get(id: string): Record<string, unknown> } }
  }
  __DS_ALTERNATIVES__?: { components?: AltComponent[]; choices?: Record<string, string> }
}

const SIMPLE = (v: unknown) => v === null || ["string", "number", "boolean"].includes(typeof v)

/** argTypes → controls a non-designer can turn: options (variant / size / state), switches, text, numbers. */
function controlsOf(argTypes: Record<string, ArgType> | undefined, args: Record<string, unknown>): ArgControl[] {
  const out: ArgControl[] = []
  for (const [name, t] of Object.entries(argTypes ?? {})) {
    if (!t || t.table?.disable || t.control === false) continue
    const ctl = typeof t.control === "string" ? t.control : t.control?.type
    const typeName = typeof t.type === "string" ? t.type : t.type?.name
    const options = (t.options ?? (typeName === "enum" && typeof t.type === "object" ? t.type.value : undefined))?.filter(SIMPLE) as (string | number | boolean)[] | undefined
    const value = args[name]
    if (typeof value === "function" || /^on[A-Z]/.test(name)) continue
    if (options?.length && (!ctl || /select|radio|inline-radio|check/.test(ctl))) out.push({ name, kind: "select", options, description: t.description })
    else if (ctl === "boolean" || typeName === "boolean" || typeof value === "boolean") out.push({ name, kind: "boolean", description: t.description })
    else if (ctl === "number" || ctl === "range" || typeName === "number" || typeof value === "number") out.push({ name, kind: "number", description: t.description })
    else if (ctl === "text" || typeName === "string" || typeof value === "string") out.push({ name, kind: "text", description: t.description })
  }
  return out.slice(0, 24)
}

export function readStoryState(w: StorybookWindow): Partial<FrameDocState> {
  const out: Partial<FrameDocState> = {}
  try {
    const alts = w.__DS_ALTERNATIVES__
    if (alts) {
      out.components = (alts.components ?? []).map((c) => ({ ...c }))
      out.choices = { ...(alts.choices ?? {}) }
    }
    out.present = [...new Set([...w.document.querySelectorAll("[data-ds-component]")].map((e) => e.getAttribute("data-ds-component") ?? ""))].filter(Boolean)
  } catch {
    // the document is reloading
  }
  try {
    const story = w.__STORYBOOK_PREVIEW__?.currentRender?.story
    if (story?.id) {
      const args = w.__STORYBOOK_PREVIEW__?.storyStoreValue?.args?.get(story.id) ?? {}
      out.story = story.id
      out.args = Object.fromEntries(Object.entries(args).filter(([, v]) => SIMPLE(v)))
      out.initialArgs = Object.fromEntries(Object.entries(story.initialArgs ?? {}).filter(([, v]) => SIMPLE(v)))
      out.controls = controlsOf(story.argTypes, args)
    }
  } catch {
    // not a Storybook document (yet)
  }
  return out
}

/** The design-alternatives component an element belongs to: the nearest marked root around it. */
export function altComponentOf(el: Element | null): { name: string; alt: string; root: Element } | null {
  const root = el?.closest("[data-ds-component]")
  if (!root) return null
  return { name: root.getAttribute("data-ds-component") ?? "", alt: root.getAttribute("data-ds-alt") ?? "current", root }
}

type Fiber = { type?: unknown; return?: Fiber | null; _debugOwner?: Fiber | null }

function fiberName(f: Fiber): string | null {
  const t = f.type as { displayName?: string; name?: string; render?: { displayName?: string; name?: string }; type?: { displayName?: string; name?: string } } | string | null | undefined
  if (!t || typeof t === "string") return null
  if (typeof t === "function") return (t as { displayName?: string }).displayName || (t as { name?: string }).name || null
  return t.displayName || t.render?.displayName || t.render?.name || t.type?.displayName || t.type?.name || null
}

/** React component names around an element, innermost first (dev builds; empty in production builds). */
export function componentNames(el: Element | null): string[] {
  if (!el) return []
  const key = Object.keys(el).find((k) => k.startsWith("__reactFiber$"))
  let f = key ? ((el as unknown as Record<string, Fiber>)[key] ?? null) : null
  const names: string[] = []
  let guard = 0
  while (f && guard++ < 400) {
    const n = fiberName(f)
    if (n && /^[A-Z]/.test(n) && !names.includes(n)) names.push(n)
    f = f.return ?? null
  }
  return names
}

export function channelOf(iframe: HTMLIFrameElement | null | undefined): Channel | null {
  try {
    return (iframe?.contentWindow as StorybookWindow | null)?.__STORYBOOK_ADDONS_CHANNEL__ ?? null
  } catch {
    return null
  }
}
