/**
 * components.json: instances of every frame grouped by component → variants by signature, with an
 * exemplar per variant (desktop, first theme, first locale, smallest non-empty box) and the same
 * variant's exemplar in the other themes (light/dark pairs on the Components page).
 */
import type { ComponentEntry, ComponentsIndex, ComponentVariant, FrameMeta, InstanceRecord, Rect, ResolvedConfig } from "../shared/types"

export interface ComponentsIndexInput {
  config: ResolvedConfig
  /** Frames in manifest order. */
  frames: FrameMeta[]
  /** Instance records by frame id (rects measured). */
  instances: Map<string, InstanceRecord[]>
  /** scanComponents() result: name → files relative to projectRoot. */
  scan: Map<string, string[]>
  /** class attribute of an element of a frame, when known (from the census). */
  classOf?: (frame: string, el: string) => string | undefined
  log?: (msg: string) => void
  maxVariants?: number
}

/** Minimal glob → RegExp for primitiveGlobs ("components/ui/**", "**\/*.tsx", "lib/?.ts"). */
export function globToRegExp(glob: string): RegExp {
  let re = ""
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]
    if (c === "*") {
      if (glob[i + 1] === "*") {
        const slash = glob[i + 2] === "/"
        re += slash ? "(?:.*/)?" : ".*"
        i += slash ? 2 : 1
      } else re += "[^/]*"
    } else if (c === "?") re += "[^/]"
    else if ("\\^$+.()|{}[]".includes(c)) re += "\\" + c
    else re += c
  }
  return new RegExp(`^${re}$`)
}

function area(r: Rect): number {
  return Math.max(0, r.w) * Math.max(0, r.h)
}

/** "components/ui/button.tsx" → "ui/button" (last two path segments, no extension). */
export function shortFile(file: string): string {
  const parts = file.replace(/\\/g, "/").replace(/\.[a-z]+$/i, "").split("/").filter(Boolean)
  return parts.slice(-2).join("/")
}

export function buildComponentsIndex(input: ComponentsIndexInput): ComponentsIndex {
  const { config, scan } = input
  const frames = input.frames
  const frameById = new Map(frames.map((f) => [f.id, f]))
  // only instances that are actually on screen count: display:none responsive twins (52 of 64 board
  // cards on mobile) and instances below a cut frame would make variants of nothing and inflate counts
  const visible = (inst: InstanceRecord) => {
    const f = frameById.get(inst.frame)
    return inst.rect.w > 0 && inst.rect.h > 0 && (!f || (inst.rect.y < f.height && inst.rect.y + inst.rect.h > 0))
  }
  const hiddenByKey = new Map<string, number>()
  const keyOf = (inst: InstanceRecord) => `${inst.cmp}\u0000${inst.file ?? ""}`
  const instances = new Map<string, InstanceRecord[]>()
  for (const [frame, list] of input.instances) {
    const vis: InstanceRecord[] = []
    for (const inst of list) {
      if (visible(inst)) vis.push(inst)
      else hiddenByKey.set(keyOf(inst), (hiddenByKey.get(keyOf(inst)) ?? 0) + 1)
    }
    instances.set(frame, vis)
  }
  const maxVariants = input.maxVariants ?? 24
  const frameOrder = new Map(frames.map((f, i) => [f.id, i]))

  // rank viewports: desktop-like (not isMobile) first, in config order; themes/locales in config order
  const vpIds = Object.keys(config.viewports)
  const vpRank = new Map(
    [...vpIds.filter((v) => !config.viewports[v].isMobile), ...vpIds.filter((v) => config.viewports[v].isMobile)].map((v, i) => [v, i]),
  )
  const thIds = Object.keys(config.themes)
  const thRank = new Map(thIds.map((t, i) => [t, i]))
  const lcRank = new Map(Object.keys(config.locales).map((l, i) => [l, i]))
  const primitive = (config.components?.primitiveGlobs ?? []).map(globToRegExp)

  // by component (name + source file: two components may share a name) → by signature
  const byCmp = new Map<string, { name: string; file: string | null; list: InstanceRecord[]; frames: Set<string>; specimen: boolean }>()
  for (const f of frames) {
    for (const inst of instances.get(f.id) ?? []) {
      const key = keyOf(inst)
      let e = byCmp.get(key)
      if (!e) byCmp.set(key, (e = { name: inst.cmp, file: inst.file ?? null, list: [], frames: new Set(), specimen: false }))
      e.list.push(inst)
      e.frames.add(f.id)
      if (inst.specimen !== undefined) e.specimen = true
    }
  }
  // names that more than one component (file) uses get a file suffix
  const filesPerName = new Map<string, number>()
  for (const e of byCmp.values()) filesPerName.set(e.name, (filesPerName.get(e.name) ?? 0) + 1)

  // same (target, state, viewport, locale) in another theme → instances there
  const siblingKey = (f: FrameMeta) => `${f.target}\u0000${f.state}\u0000${f.viewport}\u0000${f.locale}`
  const framesBySibling = new Map<string, FrameMeta[]>()
  for (const f of frames) {
    const k = siblingKey(f)
    const arr = framesBySibling.get(k)
    if (arr) arr.push(f)
    else framesBySibling.set(k, [f])
  }

  // a visible exemplar first, then desktop / first theme / first locale, then the smallest box
  const rank = (inst: InstanceRecord): [number, number, number, number, number] => {
    const f = frameById.get(inst.frame)!
    const a = area(inst.rect)
    return [a > 0 ? 0 : 1, vpRank.get(f.viewport) ?? 99, thRank.get(f.theme) ?? 99, lcRank.get(f.locale) ?? 99, a > 0 ? a : Number.MAX_SAFE_INTEGER]
  }
  const better = (a: InstanceRecord, b: InstanceRecord) => {
    const ra = rank(a)
    const rb = rank(b)
    for (let i = 0; i < ra.length; i++) if (ra[i] !== rb[i]) return ra[i] < rb[i]
    return (frameOrder.get(a.frame) ?? 0) < (frameOrder.get(b.frame) ?? 0)
  }

  const components: ComponentEntry[] = []
  for (const [key, entry] of byCmp) {
    const name = entry.name
    const files = entry.file ? [entry.file] : (scan.get(name) ?? [])
    const shared = (filesPerName.get(name) ?? 1) > 1
    const label = shared ? `${name} · ${entry.file ? shortFile(entry.file) : "unknown file"}` : name
    const kind: ComponentEntry["kind"] = entry.specimen ? "specimen" : files.some((file) => primitive.some((re) => re.test(file))) ? "primitive" : "composite"

    const bySig = new Map<string, InstanceRecord[]>()
    for (const inst of entry.list) {
      const arr = bySig.get(inst.sig)
      if (arr) arr.push(inst)
      else bySig.set(inst.sig, [inst])
    }
    let variants: ComponentVariant[] = []
    for (const [sig, list] of bySig) {
      let ex = list[0]
      for (const inst of list) if (better(inst, ex)) ex = inst
      const exFrame = frameById.get(ex.frame)!
      const themed: NonNullable<ComponentVariant["themed"]> = {}
      for (const sib of framesBySibling.get(siblingKey(exFrame)) ?? []) {
        if (sib.theme === exFrame.theme || themed[sib.theme]) continue
        let best: InstanceRecord | null = null
        let bestD = Infinity
        for (const cand of list) {
          if (cand.frame !== sib.id) continue
          const d = Math.abs(cand.rect.x - ex.rect.x) + Math.abs(cand.rect.y - ex.rect.y) + Math.abs(cand.rect.w - ex.rect.w) + Math.abs(cand.rect.h - ex.rect.h)
          if (d < bestD) {
            bestD = d
            best = cand
          }
        }
        if (best) themed[sib.theme] = { frame: best.frame, instance: best.id, rect: best.rect }
      }
      const variantFrames = [...new Set(list.map((i) => i.frame))].sort((a, b) => (frameOrder.get(a) ?? 0) - (frameOrder.get(b) ?? 0))
      const v: ComponentVariant = {
        sig,
        count: list.length,
        exemplar: { frame: ex.frame, instance: ex.id, rect: ex.rect },
        frames: variantFrames,
      }
      if (Object.keys(themed).length) v.themed = themed
      const cls = input.classOf?.(ex.frame, ex.root)
      if (cls) v.className = cls
      if (ex.text) v.text = ex.text
      variants.push(v)
    }
    variants.sort((a, b) => b.count - a.count || a.sig.localeCompare(b.sig))
    if (variants.length > maxVariants) {
      const dropped = variants.slice(maxVariants)
      input.log?.(`[components] ${label}: kept ${maxVariants} of ${variants.length} variants (dropped ${dropped.length} covering ${dropped.reduce((s, v) => s + v.count, 0)} instances)`)
      variants = variants.slice(0, maxVariants)
    }
    // providers and page shells: most boxes cover most of their frame
    const big = entry.list.filter((i) => {
      const f = frameById.get(i.frame)
      return !!f && i.rect.w >= f.width * 0.9 && i.rect.h >= Math.min(f.height, f.viewportHeight) * 0.6
    }).length
    const c: ComponentEntry = { name: label, files, kind, instanceCount: entry.list.length, frameCount: entry.frames.size, variants }
    if (shared) c.component = name
    const hidden = hiddenByKey.get(key)
    if (hidden) c.hiddenCount = hidden
    if (big >= entry.list.length * 0.6) c.pageSized = true
    components.push(c)
  }
  components.sort((a, b) => b.instanceCount - a.instanceCount || a.name.localeCompare(b.name))
  const invisible = [...hiddenByKey.keys()].filter((k) => !byCmp.has(k)).map((k) => k.split("\u0000")[0])
  if (invisible.length) input.log?.(`[components] never visible (left out): ${[...new Set(invisible)].slice(0, 12).join(", ")}`)
  return { version: 1, components }
}
