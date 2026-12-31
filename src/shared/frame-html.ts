/**
 * Reads the HTML of a frozen frame without a DOM (server, CLI and app): own text and attributes per
 * element, and the outer HTML of one element. Frame files are serialized documents (every element closed,
 * no scripts), so a small tokenizer with a stack is enough; it is not a parser for HTML in the wild.
 */

export interface FrameElement {
  id: string
  tag: string
  attrs: string
  /** own text nodes joined, entities decoded, white space collapsed */
  text: string
  /** offsets of the outer HTML in the document */
  start: number
  end: number
  parent: string | null
}

const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"])
const RAW = new Set(["style", "script", "textarea", "title", "xmp"])
const TAG = /<(\/?)([A-Za-z][\w:-]*)((?:\s+(?:[^\s"'>/=]+)(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?)*)\s*(\/?)>/y

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", shy: "" }
export function decodeText(v: string): string {
  return v.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (all, e: string) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : all
    }
    return NAMED[e.toLowerCase()] ?? all
  })
}

export function attrOf(attrs: string, name: string): string | undefined {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, "i").exec(attrs)
  return m ? decodeText(m[1] ?? m[2] ?? m[3] ?? "") : undefined
}

/** Every element that carries a data-loupe-id, in document order. */
export function frameElements(html: string): Map<string, FrameElement> {
  const out = new Map<string, FrameElement>()
  const stack: { tag: string; el: FrameElement | null; text: string[] }[] = []
  const close = (at: number, n: number) => {
    while (stack.length > n) {
      const top = stack.pop()!
      if (top.el) {
        top.el.end = at
        top.el.text = decodeText(top.text.join(" ")).replace(/\s+/g, " ").trim()
      }
    }
  }
  let i = 0
  while (i < html.length) {
    const lt = html.indexOf("<", i)
    if (lt < 0) break
    if (lt > i && stack.length) stack[stack.length - 1].text.push(html.slice(i, lt))
    if (html.startsWith("<!--", lt)) {
      const e = html.indexOf("-->", lt + 4)
      i = e < 0 ? html.length : e + 3
      continue
    }
    TAG.lastIndex = lt
    const m = TAG.exec(html)
    if (!m) {
      i = html.startsWith("<!", lt) ? Math.max(lt + 1, html.indexOf(">", lt) + 1) : lt + 1
      continue
    }
    i = TAG.lastIndex
    const tag = m[2].toLowerCase()
    if (m[1]) {
      for (let k = stack.length - 1; k >= 0; k--)
        if (stack[k].tag === tag) {
          close(lt, k + 1)
          const top = stack.pop()!
          if (top.el) {
            top.el.end = i
            top.el.text = decodeText(top.text.join(" ")).replace(/\s+/g, " ").trim()
          }
          break
        }
      continue
    }
    const id = attrOf(m[3], "data-loupe-id")
    let parent: string | null = null
    for (let k = stack.length - 1; k >= 0; k--)
      if (stack[k].el) {
        parent = stack[k].el!.id
        break
      }
    const el: FrameElement | null = id ? { id, tag, attrs: m[3], text: "", start: lt, end: i, parent } : null
    if (el) out.set(el.id, el)
    if (VOID.has(tag) || m[4]) continue
    if (RAW.has(tag)) {
      const e = html.toLowerCase().indexOf(`</${tag}`, i)
      const stop = e < 0 ? html.length : Math.max(e, html.indexOf(">", e) + 1)
      if (el) el.end = stop
      i = stop
      continue
    }
    stack.push({ tag, el, text: [] })
  }
  close(html.length, 0)
  return out
}

/** The outer HTML of one element; `clean` drops the data-loupe-* bookkeeping. */
export function elementHtml(html: string, id: string, clean = true): string | null {
  const el = frameElements(html).get(id)
  if (!el) return null
  const raw = html.slice(el.start, el.end)
  return clean ? cleanHtml(raw) : raw
}

export function cleanHtml(html: string): string {
  return html.replace(/<[A-Za-z][^>]*>/g, (tag) => tag.replace(/\s+data-loupe-[\w-]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?/g, ""))
}
