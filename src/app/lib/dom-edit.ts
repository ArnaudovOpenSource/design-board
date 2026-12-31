/**
 * Editing a proposal's live document (an entered proposal frame node).
 *
 * Every edit goes through `edit()`: it records an undo snapshot (html/body attributes + body HTML),
 * runs the change, bumps the css-index epoch, re-selects, and schedules an autosave (debounced
 * 800 ms) that serializes the document — doctype + <html> outerHTML without Design Board's editor-only
 * nodes/attributes and without #loupe-token-overrides — and hands it to saveProposal().
 */
import { create } from "zustand"
import { nodeId as nodeIds, proposalOf } from "../../shared/ids"
import { useStore } from "../store"
import { bumpCssEpoch } from "./css-index"

export const EDITOR_ATTR = "data-loupe-editor"
const EDITING_ATTR = "data-loupe-editing"
const TEXT_EDITING_CLASS = "loupe-text-editing"
/** Ids of nodes Design Board injects into frames at view time (never saved). */
const INJECTED_IDS = ["loupe-token-overrides", "loupe-inspect", "loupe-inspect-shield"]
const AUTOSAVE_MS = 800
const MAX_HISTORY = 100

// ── edit state (for the panel: undo/redo availability, save status, text editing) ───────────────

export interface ProposalEditState {
  canUndo: boolean
  canRedo: boolean
  saving: boolean
  dirty: boolean
  savedAt: number | null
  error: string | null
}

interface EditStore {
  byProposal: Record<string, ProposalEditState>
  /** element currently in contenteditable mode */
  textEditing: { node: string; el: string } | null
  /** bumps on every DOM edit (panels recompute styles) */
  version: number
}

export const useEditStore = create<EditStore>(() => ({ byProposal: {}, textEditing: null, version: 0 }))

const EMPTY_STATE: ProposalEditState = { canUndo: false, canRedo: false, saving: false, dirty: false, savedAt: null, error: null }

function patchState(id: string, patch: Partial<ProposalEditState>) {
  useEditStore.setState((s) => ({ byProposal: { ...s.byProposal, [id]: { ...(s.byProposal[id] ?? EMPTY_STATE), ...patch } } }))
}

export function useProposalEditState(id: string | null | undefined): ProposalEditState {
  return useEditStore((s) => (id ? (s.byProposal[id] ?? EMPTY_STATE) : EMPTY_STATE))
}

// ── targets ──────────────────────────────────────────────────────────────────────────────────────

export interface EditTarget {
  node: string
  proposal: string
  doc: Document
}

/** The proposal behind a canvas node id ("proposal:<id>"), if that node is a live proposal frame. */
export function proposalOfNode(node: string): string | null {
  const s = useStore.getState()
  const n = s.nodes.find((x) => x.id === node)
  if (n && n.kind === "frame" && n.proposal) return n.proposal
  return proposalOf(node)
}

export function editTarget(node: string | null | undefined): EditTarget | null {
  if (!node) return null
  const proposal = proposalOfNode(node)
  if (!proposal) return null
  const iframe = useStore.getState().liveFrames[node]
  const doc = iframe?.contentDocument
  if (!doc || !doc.documentElement?.hasAttribute("data-loupe-frame")) return null
  return { node, proposal, doc }
}

export function elById(doc: Document, id: string): HTMLElement | null {
  return doc.querySelector(`[data-loupe-id="${CSS.escape(id)}"]`)
}

// ── serialization ────────────────────────────────────────────────────────────────────────────────

function stripEditorBits(root: Element) {
  for (const id of INJECTED_IDS) root.querySelectorAll(`#${id}`).forEach((n) => n.remove())
  root.querySelectorAll(`[${EDITOR_ATTR}]`).forEach((n) => n.remove())
  root.querySelectorAll(`[${EDITING_ATTR}]`).forEach((n) => {
    n.removeAttribute(EDITING_ATTR)
    n.removeAttribute("contenteditable")
    n.removeAttribute("spellcheck")
  })
  if (root.classList.contains(TEXT_EDITING_CLASS)) {
    root.classList.remove(TEXT_EDITING_CLASS)
    if (!root.classList.length) root.removeAttribute("class")
  }
}

/** The proposal file content for a live document. */
export function serializeDoc(doc: Document): string {
  const clone = doc.documentElement.cloneNode(true) as HTMLElement
  stripEditorBits(clone)
  const dt = doc.doctype ? `<!DOCTYPE ${doc.doctype.name}>` : "<!DOCTYPE html>"
  return `${dt}\n${clone.outerHTML}`
}

interface Snapshot {
  html: [string, string][]
  body: [string, string][]
  inner: string
}

function attrsOf(el: Element): [string, string][] {
  return Array.from(el.attributes)
    .filter((a) => a.name !== "contenteditable" && a.name !== EDITING_ATTR && a.name !== "spellcheck")
    .map((a) => [a.name, a.name === "class" ? a.value.replace(new RegExp(`\\b${TEXT_EDITING_CLASS}\\b`), "").trim() : a.value])
}

function snapshot(doc: Document): Snapshot {
  const body = doc.body
  const clone = body.cloneNode(true) as HTMLElement
  stripEditorBits(clone)
  return { html: attrsOf(doc.documentElement), body: attrsOf(body), inner: clone.innerHTML }
}

function setAttrs(el: Element, attrs: [string, string][]) {
  for (const a of Array.from(el.attributes)) if (!attrs.some(([n]) => n === a.name)) el.removeAttribute(a.name)
  for (const [n, v] of attrs) if (el.getAttribute(n) !== v) el.setAttribute(n, v)
}

/** Re-apply data-loupe-scroll offsets (after the body was rebuilt by undo/redo). */
export function restoreScrollOffsets(doc: Document) {
  doc.querySelectorAll<HTMLElement>("[data-loupe-scroll]").forEach((el) => {
    const [l, t] = (el.getAttribute("data-loupe-scroll") ?? "0,0").split(",").map((v) => +v || 0)
    if (el === doc.documentElement || el === doc.body) doc.defaultView?.scrollTo(l, t)
    else {
      el.scrollLeft = l
      el.scrollTop = t
    }
  })
}

function restore(doc: Document, s: Snapshot) {
  setAttrs(doc.documentElement, s.html)
  setAttrs(doc.body, s.body)
  doc.body.innerHTML = s.inner
  restoreScrollOffsets(doc)
}

// ── history ──────────────────────────────────────────────────────────────────────────────────────

const histories = new Map<string, { stack: Snapshot[]; index: number }>()

function hist(id: string) {
  let h = histories.get(id)
  if (!h) {
    h = { stack: [], index: -1 }
    histories.set(id, h)
  }
  return h
}

function syncHistoryState(id: string) {
  const h = hist(id)
  patchState(id, { canUndo: h.index > 0, canRedo: h.index < h.stack.length - 1 })
}

/** Forget a proposal's history (its file changed underneath, e.g. reloaded). */
export function resetHistory(id: string) {
  histories.delete(id)
  syncHistoryState(id)
}

// ── autosave ─────────────────────────────────────────────────────────────────────────────────────

const saveTimers = new Map<string, ReturnType<typeof setTimeout>>()
const saveDocs = new Map<string, Document>()
/** saves on the wire (a reload would cancel them: proposals are too big for fetch keepalive) */
let savesInFlight = 0
let unloadHooked = false

/** Pending edits are flushed when the tab is hidden, and a reload/close waits for them (prompt). */
function hookUnload() {
  if (unloadHooked || typeof window === "undefined") return
  unloadHooked = true
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushAllSaves()
  })
  window.addEventListener("beforeunload", (e) => {
    if (!saveTimers.size && !savesInFlight) return
    flushAllSaves()
    e.preventDefault()
  })
}

function flushAllSaves() {
  for (const id of [...saveTimers.keys()]) void flushSave(id)
}

/** Text and style tweaks are debounced; structural edits (delete, duplicate, move, classes) save at once. */
function scheduleSave(t: EditTarget, immediate = false) {
  hookUnload()
  saveDocs.set(t.proposal, t.doc)
  patchState(t.proposal, { dirty: true })
  clearTimeout(saveTimers.get(t.proposal))
  saveTimers.set(
    t.proposal,
    setTimeout(() => void flushSave(t.proposal), immediate ? 0 : AUTOSAVE_MS),
  )
}

/** Save now (pending autosave). Resolves when written. */
export async function flushSave(id: string): Promise<void> {
  clearTimeout(saveTimers.get(id))
  saveTimers.delete(id)
  const doc = saveDocs.get(id)
  if (!doc || !doc.documentElement) return
  saveDocs.delete(id)
  const html = serializeDoc(doc)
  patchState(id, { saving: true, error: null })
  savesInFlight++
  try {
    await useStore.getState().saveProposal(id, html)
    patchState(id, { saving: false, dirty: saveTimers.has(id), savedAt: Date.now() })
  } catch (err) {
    patchState(id, { saving: false, error: err instanceof Error ? err.message : String(err) })
  } finally {
    savesInFlight--
  }
}

export function hasPendingSave(id: string): boolean {
  return saveTimers.has(id)
}

// a proposal removed from the board: forget its pending autosave and history
useStore.subscribe((s, prev) => {
  if (s.board.proposals === prev.board.proposals) return
  const ids = new Set(s.board.proposals.map((p) => p.id))
  for (const id of new Set([...saveTimers.keys(), ...histories.keys()])) {
    if (ids.has(id)) continue
    clearTimeout(saveTimers.get(id))
    saveTimers.delete(id)
    saveDocs.delete(id)
    histories.delete(id)
  }
})

// ── edits ────────────────────────────────────────────────────────────────────────────────────────

function measure(doc: Document, el: Element) {
  const r = el.getBoundingClientRect()
  const win = doc.defaultView
  return { x: r.left + (win?.scrollX ?? 0), y: r.top + (win?.scrollY ?? 0), w: r.width, h: r.height }
}

/** Select an element of a live frame node (store + canvas selection). */
export function selectElement(node: string, doc: Document, el: Element | null) {
  const s = useStore.getState()
  if (!el) {
    s.setSelectedEl(null)
    return
  }
  const id = el.getAttribute("data-loupe-id")
  const frame = doc.documentElement.getAttribute("data-loupe-frame") ?? ""
  if (!id) return
  s.setSelectedEl({ node, frame, el: id, rect: measure(doc, el) })
}

function afterChange(t: EditTarget, immediate = false) {
  bumpCssEpoch()
  useEditStore.setState((s) => ({ version: s.version + 1 }))
  scheduleSave(t, immediate)
}

/**
 * Run one undoable edit. `fn` returns the element to select afterwards (undefined = keep the current
 * selection if it still exists, null = clear). `structural` edits are saved without the debounce.
 */
export function edit(t: EditTarget, fn: () => Element | null | undefined | void, structural = false): void {
  const h = hist(t.proposal)
  if (h.index < 0) {
    h.stack = [snapshot(t.doc)]
    h.index = 0
  }
  const sel = fn()
  h.stack = h.stack.slice(0, h.index + 1)
  h.stack.push(snapshot(t.doc))
  if (h.stack.length > MAX_HISTORY) h.stack.shift()
  h.index = h.stack.length - 1
  syncHistoryState(t.proposal)
  if (sel !== undefined) selectElement(t.node, t.doc, sel ?? null)
  else reselect(t)
  afterChange(t, structural)
}

function reselect(t: EditTarget) {
  const s = useStore.getState()
  if (s.selectedEl?.node !== t.node) return
  const el = elById(t.doc, s.selectedEl.el)
  selectElement(t.node, t.doc, el)
  if (s.hoverEl?.node === t.node) s.setHoverEl(null)
}

export function undo(t: EditTarget): boolean {
  commitTextEdit()
  const h = hist(t.proposal)
  if (h.index <= 0) return false
  h.index--
  restore(t.doc, h.stack[h.index])
  syncHistoryState(t.proposal)
  reselect(t)
  afterChange(t)
  return true
}

export function redo(t: EditTarget): boolean {
  commitTextEdit()
  const h = hist(t.proposal)
  if (h.index >= h.stack.length - 1) return false
  h.index++
  restore(t.doc, h.stack[h.index])
  syncHistoryState(t.proposal)
  reselect(t)
  afterChange(t)
  return true
}

/** Highest base-36 data-loupe-id in the document + 1 (new ids for duplicated elements). */
function nextIdFactory(doc: Document): () => string {
  let max = 0
  doc.querySelectorAll("[data-loupe-id]").forEach((n) => {
    const v = parseInt(n.getAttribute("data-loupe-id") ?? "", 36)
    if (Number.isFinite(v) && v > max) max = v
  })
  return () => (++max).toString(36)
}

export function duplicateEl(t: EditTarget, el: Element) {
  if (el === t.doc.body || el === t.doc.documentElement || !el.parentElement) return
  edit(t, () => {
    const clone = el.cloneNode(true) as Element
    const next = nextIdFactory(t.doc)
    const all = [clone, ...Array.from(clone.querySelectorAll("*"))]
    let copy = 1
    for (const n of all) {
      if (n.hasAttribute("data-loupe-id")) n.setAttribute("data-loupe-id", next())
      const inst = n.getAttribute("data-loupe-inst")
      if (inst) {
        while (t.doc.querySelector(`[data-loupe-inst="${CSS.escape(`${inst}c${copy}`)}"]`)) copy++
        n.setAttribute("data-loupe-inst", `${inst}c${copy}`)
      }
      n.removeAttribute(EDITING_ATTR)
      n.removeAttribute("contenteditable")
    }
    el.after(clone)
    return clone
  }, true)
}

export function deleteEl(t: EditTarget, el: Element) {
  if (el === t.doc.body || el === t.doc.documentElement || el === t.doc.head || !el.parentElement) return
  const parent = el.parentElement
  edit(
    t,
    () => {
      el.remove()
      return parent
    },
    true,
  )
}

const SKIP_TAGS = new Set(["HEAD", "META", "LINK", "STYLE", "SCRIPT", "TITLE", "TEMPLATE", "NOSCRIPT", "BASE"])
export const isContentEl = (n: Element | null): boolean => !!n && !SKIP_TAGS.has(n.tagName.toUpperCase()) && n.hasAttribute("data-loupe-id") && !n.hasAttribute(EDITOR_ATTR) && !INJECTED_IDS.includes(n.id)

function sibling(el: Element, dir: -1 | 1): Element | null {
  let n = dir < 0 ? el.previousElementSibling : el.nextElementSibling
  while (n && !isContentEl(n)) n = dir < 0 ? n.previousElementSibling : n.nextElementSibling
  return n
}

export function canMove(el: Element, dir: -1 | 1): boolean {
  return !!sibling(el, dir)
}

export function moveEl(t: EditTarget, el: Element, dir: -1 | 1) {
  const other = sibling(el, dir)
  if (!other) return
  edit(
    t,
    () => {
      if (dir < 0) other.before(el)
      else other.after(el)
      return el
    },
    true,
  )
}

export function setClasses(t: EditTarget, el: Element, classes: string[]) {
  edit(
    t,
    () => {
      const v = [...new Set(classes.map((c) => c.trim()).filter(Boolean))].join(" ")
      if (v) el.setAttribute("class", v)
      else el.removeAttribute("class")
      return el
    },
    true,
  )
}

export function addClass(t: EditTarget, el: Element, cls: string) {
  const list = cls.split(/\s+/).filter(Boolean)
  if (!list.length) return
  setClasses(t, el, [...Array.from(el.classList), ...list])
}

export function removeClass(t: EditTarget, el: Element, cls: string) {
  setClasses(
    t,
    el,
    Array.from(el.classList).filter((c) => c !== cls),
  )
}

export function setInlineStyle(t: EditTarget, el: Element, prop: string, value: string | null) {
  const st = (el as HTMLElement).style
  if (!st) return
  const v = value?.trim() ?? ""
  if ((st.getPropertyValue(prop) || "") === v) return
  edit(t, () => {
    if (!v) st.removeProperty(prop)
    else {
      const imp = /!\s*important\s*$/i.test(v)
      st.setProperty(prop, v.replace(/!\s*important\s*$/i, "").trim(), imp ? "important" : "")
    }
    if (!st.cssText.trim()) el.removeAttribute("style")
    return el
  })
}

export function setText(t: EditTarget, el: Element, text: string) {
  if (el.textContent === text) return
  edit(t, () => {
    el.textContent = text
    return el
  })
}

// ── text editing (contenteditable) ───────────────────────────────────────────────────────────────

let active: { t: EditTarget; el: HTMLElement; before: string; cleanup: () => void } | null = null

/** Only leaf-ish elements are text-editable (no element children other than inline formatting). */
export function isTextEditable(el: Element): boolean {
  if (SKIP_TAGS.has(el.tagName) || el.tagName === "HTML" || el.tagName === "BODY") return false
  if (/^(INPUT|TEXTAREA|SELECT|IMG|SVG|PATH|VIDEO|CANVAS|IFRAME)$/i.test(el.tagName)) return false
  if (!(el.textContent ?? "").trim()) return false
  for (const c of Array.from(el.children)) if (!/^(B|I|EM|STRONG|SPAN|BR|SMALL|A|CODE|MARK|SUP|SUB|U|S)$/i.test(c.tagName) || c.children.length) return false
  return true
}

export function isTextEditing(): boolean {
  return !!active
}

export function startTextEdit(t: EditTarget, el: HTMLElement) {
  if (active?.el === el) return
  commitTextEdit()
  if (!isTextEditable(el)) return
  const before = el.innerHTML
  const doc = t.doc
  doc.documentElement.classList.add(TEXT_EDITING_CLASS)
  el.setAttribute(EDITING_ATTR, "")
  el.setAttribute("contenteditable", "plaintext-only")
  el.setAttribute("spellcheck", "false")
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault()
      e.stopPropagation()
      commitTextEdit()
    } else if (e.key === "Escape") {
      e.preventDefault()
      e.stopPropagation()
      cancelTextEdit()
    } else e.stopPropagation()
  }
  const onBlur = () => setTimeout(() => active?.el === el && commitTextEdit(), 0)
  el.addEventListener("keydown", onKey, true)
  el.addEventListener("blur", onBlur)
  active = {
    t,
    el,
    before,
    cleanup: () => {
      el.removeEventListener("keydown", onKey, true)
      el.removeEventListener("blur", onBlur)
      el.removeAttribute(EDITING_ATTR)
      el.removeAttribute("contenteditable")
      el.removeAttribute("spellcheck")
      doc.documentElement.classList.remove(TEXT_EDITING_CLASS)
      if (doc.documentElement.getAttribute("class") === "") doc.documentElement.removeAttribute("class")
    },
  }
  useEditStore.setState({ textEditing: { node: t.node, el: el.getAttribute("data-loupe-id") ?? "" } })
  doc.defaultView?.focus()
  el.focus()
  const range = doc.createRange()
  range.selectNodeContents(el)
  const sel = doc.getSelection()
  sel?.removeAllRanges()
  sel?.addRange(range)
}

export function commitTextEdit() {
  const a = active
  if (!a) return
  active = null
  const after = a.el.innerHTML
  a.cleanup()
  useEditStore.setState({ textEditing: null })
  a.t.doc.getSelection()?.removeAllRanges()
  if (after !== a.before) {
    // record as one undoable edit: restore the old text for the "before" snapshot, then apply
    a.el.innerHTML = a.before
    edit(a.t, () => {
      a.el.innerHTML = after
      return a.el
    })
  }
}

export function cancelTextEdit() {
  const a = active
  if (!a) return
  active = null
  a.el.innerHTML = a.before
  a.cleanup()
  useEditStore.setState({ textEditing: null })
  a.t.doc.getSelection()?.removeAllRanges()
}

/** Stop editing without saving anything (frame unmounted / left). */
export function abandonEdits(node: string) {
  if (active?.t.node === node) commitTextEdit()
  const id = proposalOfNode(node)
  if (id && saveTimers.has(id)) void flushSave(id)
}

export const proposalNodeId = nodeIds.proposal
