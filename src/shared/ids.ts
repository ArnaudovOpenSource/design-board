/** Id helpers shared by the capture engine, the server and the board app (isomorphic, no Node APIs). */

const SEP = "--"

export interface FrameKey {
  target: string
  state: string
  viewport: string
  theme: string
  locale: string
}

export function frameId(k: FrameKey): string {
  return [k.target, k.state, k.viewport, k.theme, k.locale].join(SEP)
}

export function parseFrameId(id: string): FrameKey | null {
  const parts = id.split(SEP)
  if (parts.length !== 5) return null
  const [target, state, viewport, theme, locale] = parts
  return { target, state, viewport, theme, locale }
}

/** What a picture on the board refers to: a frame id, "proposal:<id>", or one width of it "proposal:<id>@390". */
export function parseRef(ref: string): { frame?: string; proposal?: string; width?: number } {
  if (!ref.startsWith("proposal:")) return { frame: ref.replace(/^frame:/, "") }
  const [id, w] = ref.slice("proposal:".length).split("@")
  return { proposal: id, ...(w && Number(w) > 0 ? { width: Number(w) } : {}) }
}

/** The proposal a canvas node or render key belongs to ("proposal:<id>", "proposal:<id>@390"), else null. */
export function proposalOf(key: string | null | undefined): string | null {
  return key?.startsWith("proposal:") ? key.slice("proposal:".length).split("@")[0] : null
}

/** What a frame node shows, as the key of its picture. */
export function pictureKey(n: { frame: string; proposal?: string; at?: number }): string {
  return n.proposal ? `proposal:${n.proposal}${n.at ? `@${n.at}` : ""}` : n.frame
}

/** An earlier version of a frame: `<frame id>--v<capture day and time>` (six parts: never a config frame). */
export function versionId(frame: string, capturedAt: string): string {
  return `${frame}${SEP}v${capturedAt.replace(/[^0-9]/g, "").slice(0, 17)}`
}

/** "Dialog open!" → "dialog-open". Ids must match /^[a-z0-9]+(-[a-z0-9]+)*$/ (no double dashes). */
export function slug(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
}

export function isValidId(s: string): boolean {
  return /^[a-z0-9]+(-[a-z0-9]+)*$/.test(s)
}

/** Board node ids — stable so positions and comments survive re-captures. */
export const nodeId = {
  frame: (frame: string) => `frame:${frame}`,
  proposal: (proposal: string) => `proposal:${proposal}`,
  /** one width of a drawing; its widest one is the plain proposal node */
  proposalAt: (proposal: string, width: number) => `proposal:${proposal}@${width}`,
  section: (page: string, key: string) => `section:${page}:${key}`,
  row: (page: string, key: string) => `row:${page}:${key}`,
  note: (note: string) => `note:${note}`,
  clip: (component: string, sig: string, theme: string) => `clip:${component}:${sig}:${theme}`,
  image: (group: string, file: string) => `image:${group}:${file}`,
  native: (page: string, key: string) => `native:${page}:${key}`,
}

/** Small, fast, stable string hash (FNV-1a 32-bit → base36). Not cryptographic. */
export function hashString(s: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(36)
}

export function newId(prefix = ""): string {
  const r = Math.random().toString(36).slice(2, 10)
  const t = Date.now().toString(36).slice(-4)
  return `${prefix}${t}${r}`
}
