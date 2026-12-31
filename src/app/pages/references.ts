/**
 * References page: one section per reference group — its notes as text (DO green, DON'T red,
 * "[review]" muted) above a row of images at the group width with 40 px gaps.
 */
import { nodeId, slug } from "../../shared/ids"
import { DATA_URL } from "../../shared/types"
import type { PageSpec, ReferenceGroup } from "../../shared/types"
import type { CanvasNode } from "../store/contract"
import type { LayoutContext } from "./types"
import { LABEL_H, SECTION_PAD, bodyTop, packColumns, pageHeaderNode, rnd, sectionTop } from "./native/layout-kit"
import { measureNotes, screenVerdicts } from "./native/reference-notes"
import { plural } from "./native/format"

const IMG_GAP = 40
const NOTES_MIN_W = 1080
const NOTES_GAP = 40
const GROUP_GAP = 160

/** Path inside the data root: "references/<group>/<file>" (bare file names are resolved against the group folder). */
function dataPath(group: ReferenceGroup, file: string): string {
  if (!file) return ""
  if (/^(https?:|\/|data:)/.test(file)) return file
  return DATA_URL + (file.includes("/") ? file : `references/${group.id}/${file}`)
}

interface GroupPlan {
  g: ReferenceGroup
  gi: number
  imgs: ReferenceGroup["images"]
  imgW: number
  innerW: number
  nh: number
  top: number
  eyebrow: string
  w: number
  h: number
}

export function layoutReferences(page: PageSpec, ctx: LayoutContext): CanvasNode[] {
  const groups = (ctx.manifest.references ?? []).filter((g) => g.page === page.id)
  const images = groups.reduce((s, g) => s + g.images.length, 0)
  const plans: GroupPlan[] = groups.map((g, gi) => {
    const imgW = g.width || 390
    const imgs = g.images.filter((im) => im.file)
    const rowW = imgs.length ? imgs.length * imgW + (imgs.length - 1) * IMG_GAP : 0
    const innerW = Math.max(rowW, NOTES_MIN_W)
    const nh = measureNotes(g.notes, innerW).h
    const imgH = Math.max(0, ...imgs.map((im) => (im.width ? (im.height * imgW) / im.width : imgW)))
    const w = innerW + SECTION_PAD * 2
    const eyebrow = `${g.spec} · ${plural(imgs.length, "image")}`
    const top = sectionTop(w, g.title, eyebrow)
    const h = Math.round(top + nh + (nh && imgs.length ? NOTES_GAP : 0) + (imgs.length ? LABEL_H + imgH : 0) + SECTION_PAD)
    return { g, gi, imgs, imgW, innerW, nh, top, eyebrow, w, h }
  })
  const pack = packColumns(plans, GROUP_GAP, bodyTop(), { colGap: GROUP_GAP })
  const nodes: CanvasNode[] = [
    pageHeaderNode(page, `${ctx.manifest.project} · References`, pack.width, [
      { label: groups.length === 1 ? "group" : "groups", value: String(groups.length) },
      { label: images === 1 ? "image" : "images", value: String(images) },
    ]),
  ]
  plans.forEach((p, i) => {
    const { g, gi } = p
    const sx = rnd(pack.pos[i].x)
    const sy = rnd(pack.pos[i].y)
    nodes.push({ kind: "section", id: nodeId.section(page.id, slug(g.id) || `g${gi}`), x: sx, y: sy, w: p.w, h: p.h, title: g.title, eyebrow: p.eyebrow, z: 0 })
    let cy = sy + p.top
    if (p.nh) {
      nodes.push({ kind: "native", id: nodeId.native(page.id, `notes-${slug(g.id) || gi}`), x: sx + SECTION_PAD, y: rnd(cy), w: p.innerW, h: p.nh, render: "references.notes", props: { notes: g.notes ?? "", title: `${g.title} · notes` }, z: 1 })
      cy += p.nh + NOTES_GAP
    }
    const verdicts = screenVerdicts(g.notes)
    const norm = (v: string) => v.toLowerCase().replace(/[^a-z0-9]+/g, "")
    p.imgs.forEach((im, k) => {
      const h = im.width ? (im.height * p.imgW) / im.width : p.imgW
      // "01 · IMG 6207" ↔ "01  IMG_6207  DON'T …" — by name, else by number
      const v = verdicts.find((x) => x.name && norm(im.name).includes(norm(x.name))) ?? verdicts.find((x) => x.n === k + 1)
      const label = v ? `${im.name} · ${v.verdict}${v.review ? " · review" : ""}` : im.name
      nodes.push({
        kind: "image",
        id: nodeId.image(g.id, im.file.split("/").pop() ?? String(k)),
        src: dataPath(g, im.file),
        srcSmall: im.small ? dataPath(g, im.small) : undefined,
        label,
        x: rnd(sx + SECTION_PAD + k * (p.imgW + IMG_GAP)),
        y: rnd(cy + LABEL_H),
        w: p.imgW,
        h,
        z: 1,
      })
    })
  })
  if (!groups.length) {
    const h = nodes[0] as { props?: Record<string, unknown> }
    h.props = { ...h.props, description: "No reference images yet — add folders of screenshots to the config's references and run design-board references." }
  }
  return nodes
}
