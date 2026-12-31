/**
 * Board writes of the Tweak panel. Each action is ONE board edit (one undo step, one save): a role sets
 * several tokens at once. Writes go through updateBoard, so they are saved to board.json and pushed to
 * everyone on the board like any token-set edit.
 */
import { newId, nodeId, slug } from "../../shared/ids"
import type { BoardDoc, TokenSet, TokensFile } from "../../shared/types"
import { uniqueSetName } from "../../shared/token-sets"
import { useStore } from "../store"
import { undoToast } from "../shell/state"
import { deriveValue, roleTokens, setValue, type RoleDef } from "./roles"
import { openTweak, toggleShipped } from "./state"

const same = (a: string, b: string) => a.trim().replace(/\s+/g, " ").toLowerCase() === b.trim().replace(/\s+/g, " ").toLowerCase()

/** Set (or with null drop) one override; a value equal to the captured declaration is no override. */
function put(ts: TokenSet, theme: string, name: string, value: string | null, tokens: TokensFile | null): void {
  const cap = tokens?.tokens.find((t) => t.name === name)?.values[theme]
  if (value != null && cap && same(value, cap.declared)) value = null
  if (value != null && cap && same(value, cap.resolved)) value = null
  const bucket = (ts.overrides ??= {})
  if (value == null) {
    if (bucket[theme]) {
      delete bucket[theme][name]
      if (!Object.keys(bucket[theme]).length) delete bucket[theme]
    }
  } else (bucket[theme] ??= {})[name] = value
}

function pinned(ts: TokenSet, theme: string): string[] {
  return ts.tweak?.pinned?.[theme] ?? []
}

function setPinned(ts: TokenSet, theme: string, names: string[]): void {
  const tw = (ts.tweak ??= {})
  const p = (tw.pinned ??= {})
  if (names.length) p[theme] = [...new Set(names)].sort()
  else delete p[theme]
  if (!Object.keys(p).length) delete tw.pinned
  if (!Object.keys(tw).length) delete ts.tweak
}

function parkedOf(ts: TokenSet, theme: string): Record<string, string> {
  return ts.tweak?.parked?.[theme] ?? {}
}

function setParked(ts: TokenSet, theme: string, values: Record<string, string>): void {
  const tw = (ts.tweak ??= {})
  const p = (tw.parked ??= {})
  if (Object.keys(values).length) p[theme] = values
  else delete p[theme]
  if (!Object.keys(p).length) delete tw.parked
  if (!Object.keys(tw).length) delete ts.tweak
}

function edit(setId: string, label: string, recipe: (ts: TokenSet, tokens: TokensFile | null, d: BoardDoc) => void, coalesce?: string): string | undefined {
  const s = useStore.getState()
  const tokens = s.tokens
  // an edit made while looking at the shipped colours would be invisible: show the experiment again
  toggleShipped(setId, false)
  return s.updateBoard(
    (d) => {
      const ts = d.tokenSets.find((t) => t.id === setId)
      if (!ts) return
      recipe(ts, tokens, d)
      ts.updatedAt = new Date().toISOString()
    },
    { label, coalesce },
  )
}

/** Drop parked values of the role's tokens (they are live again, or reset). */
function unpark(ts: TokenSet, role: RoleDef, theme: string): void {
  const parked = { ...parkedOf(ts, theme) }
  for (const n of roleTokens(role)) delete parked[n]
  setParked(ts, theme, parked)
}

/** The role's base colour: same-value tokens follow, derived ones keep the shipped offset unless pinned. */
export function setRoleBase(setId: string, role: RoleDef, theme: string, value: string): void {
  edit(
    setId,
    `${role.label}: colour`,
    (ts, tokens) => {
      const pins = pinned(ts, theme)
      put(ts, theme, role.base, value, tokens)
      for (const n of role.same ?? []) put(ts, theme, n, value, tokens)
      for (const d of role.derived ?? []) if (!pins.includes(d.name)) put(ts, theme, d.name, deriveValue(role.base, d.name, value, theme, tokens), tokens)
      unpark(ts, role, theme)
    },
    `tweak:${setId}:${theme}:${role.id}`,
  )
}

/** A derived shade set by hand (pinned), or with null back to following the base. */
export function setDerived(setId: string, role: RoleDef, theme: string, name: string, value: string | null): void {
  edit(
    setId,
    `${role.label}: ${role.derived?.find((d) => d.name === name)?.label ?? name}`,
    (ts, tokens) => {
      const pins = pinned(ts, theme)
      if (value == null) {
        setPinned(
          ts,
          theme,
          pins.filter((n) => n !== name),
        )
        const base = setValue(role.base, theme, tokens, ts)
        const baseSet = ts.overrides?.[theme]?.[role.base] != null
        put(ts, theme, name, baseSet ? deriveValue(role.base, name, base, theme, tokens) : null, tokens)
      } else {
        setPinned(ts, theme, [...pins, name])
        put(ts, theme, name, value, tokens)
      }
      unpark(ts, role, theme)
    },
    value == null ? undefined : `tweak:${setId}:${theme}:${name}`,
  )
}

/** Off: the role's overrides are parked (the shipped colours show); on: they come back. */
export function setRoleEnabled(setId: string, role: RoleDef, theme: string, on: boolean): void {
  edit(setId, `${role.label}: ${on ? "on" : "off"}`, (ts, tokens) => {
    const parked = { ...parkedOf(ts, theme) }
    if (on) {
      for (const n of roleTokens(role)) {
        if (parked[n] != null) put(ts, theme, n, parked[n], tokens)
        delete parked[n]
      }
    } else {
      for (const n of roleTokens(role)) {
        const v = ts.overrides?.[theme]?.[n]
        if (v != null && v !== "") parked[n] = v
        put(ts, theme, n, null, tokens)
      }
    }
    setParked(ts, theme, parked)
  })
}

/** Back to the shipped colours for this role and theme: overrides, pins and parked values go. */
export function resetRole(setId: string, role: RoleDef, theme: string): void {
  const entry = edit(setId, `Reset ${role.label}`, (ts, tokens) => {
    for (const n of roleTokens(role)) put(ts, theme, n, null, tokens)
    setPinned(
      ts,
      theme,
      pinned(ts, theme).filter((n) => !roleTokens(role).includes(n)),
    )
    unpark(ts, role, theme)
  })
  undoToast(`${role.label} reset to the shipped colour`, entry, (e) => useStore.getState().undoBoard(e))
}

/** Every override of the set goes: it shows the shipped colours (undo brings them back). */
export function resetAll(setId: string): void {
  const name = useStore.getState().board.tokenSets.find((t) => t.id === setId)?.name ?? "set"
  const entry = edit(setId, "Reset all colours", (ts) => {
    ts.overrides = {}
    delete ts.added
    delete ts.tweak
  })
  undoToast(`All colours of “${name}” reset`, entry, (e) => useStore.getState().undoBoard(e))
}

/** "Experiment 2", "Experiment 3"… (the next number after the highest "Experiment N" set). */
export function nextExperimentName(sets: readonly TokenSet[]): string {
  let max = 0
  for (const t of sets) {
    const m = /^Experiment (\d+)\b/i.exec(t.name)
    if (m) max = Math.max(max, Number(m[1]))
  }
  return `Experiment ${max + 1}`
}

/**
 * A copy of the set as a new set with its own section next to `source` (the screens it shows), bound
 * to the copy. Opens the Tweak panel on it and brings the new section into view.
 */
export function duplicateAsExperiment(setId: string, source: { page: string; section: string } | null): string | null {
  const s = useStore.getState()
  const src = s.board.tokenSets.find((t) => t.id === setId)
  if (!src) return null
  const id = newId("ts-")
  const name = uniqueSetName(s.board.tokenSets, nextExperimentName(s.board.tokenSets))
  const now = new Date().toISOString()
  s.updateBoard(
    (d) => {
      const copy: TokenSet = {
        id,
        name,
        description: `Copy of “${src.name}”`,
        overrides: JSON.parse(JSON.stringify(src.overrides ?? {})),
        createdAt: now,
        updatedAt: now,
      }
      if (src.added && Object.keys(src.added).length) copy.added = JSON.parse(JSON.stringify(src.added))
      if (src.tweak) copy.tweak = JSON.parse(JSON.stringify(src.tweak))
      if (source) copy.mirror = { page: source.page, section: source.section }
      d.tokenSets.push(copy)
    },
    { label: `Duplicate as ${name}` },
  )
  openTweak(id)
  if (source) {
    const node = nodeId.section(source.page, `mirror-${slug(id) || "section"}`)
    // the relayout that adds the section runs in the store subscription: focus after it
    setTimeout(() => useStore.getState().focusNode(node), 60)
  }
  return id
}

/** Where a set's screens are: the section bound to it (config) or its mirror; else the first bound section. */
export function boundSourceOf(setId: string): { page: string; section: string } | null {
  const s = useStore.getState()
  const set = s.board.tokenSets.find((t) => t.id === setId)
  if (set?.mirror) return set.mirror
  const targets = s.manifest?.targets ?? []
  const own = targets.find((t) => t.tokenSet === setId)
  if (own) return { page: own.page, section: own.section }
  const any = targets.find((t) => t.tokenSet)
  return any ? { page: any.page, section: any.section } : null
}
