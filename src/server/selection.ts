/** `design-board selection`: what a person has selected on the board, resolved for an agent. */
import { join } from "node:path"
import type { BoardDoc, Manifest, Picked, ResolvedConfig, SelectionItem, SelectionResponse } from "../shared/types"
import type { CollabHub } from "./hub"
import { inspectFrame } from "./render-service"

/** The person's open board: the one with something selected that was used last; an agent's watch never counts. */
function boardPeer(hub: CollabHub | null) {
  const boards = (hub?.peers() ?? []).filter((p) => p.kind === "board").sort((a, b) => b.active.localeCompare(a.active))
  return boards.find((p) => p.state.picked.length) ?? boards[0] ?? null
}

export async function selectionOf(config: ResolvedConfig, hub: CollabHub | null, manifest: Manifest | null, board: BoardDoc, origin: string): Promise<SelectionResponse> {
  const peer = boardPeer(hub)
  if (!peer) return { by: null, page: null, idle: true, items: [] }
  const items: SelectionItem[] = []
  for (const p of peer.state.picked.slice(0, 10)) items.push(await resolve(config, manifest, board, p, origin, peer.state.page))
  return { by: peer.name, page: peer.state.page, idle: peer.state.idle, items }
}

export async function selectionPicture(config: ResolvedConfig, hub: CollabHub | null, index: number, origin: string): Promise<Buffer | null> {
  const p = boardPeer(hub)?.state.picked[index]
  if (!p?.frame) return null
  return (await inspectFrame(config, ref(p), origin, { picture: true })).png ?? null
}

const ref = (p: Picked) => ({ ...(p.proposal ? { proposal: p.proposal } : { frame: p.frame }), ...(p.at ? { at: p.at } : {}), ...(p.el ? { el: p.el } : {}), ...(p.kind === "clip" && p.rect ? { rect: p.rect } : {}) })

async function resolve(config: ResolvedConfig, manifest: Manifest | null, board: BoardDoc, p: Picked, origin: string, page: string | null): Promise<SelectionItem> {
  const link = `/#${new URLSearchParams({ ...(page ? { page } : {}), node: p.node })}`
  const frame = manifest?.frames.find((f) => f.id === p.frame)
  const proposal = p.proposal ? board.proposals.find((x) => x.id === p.proposal) : undefined
  const target = manifest?.targets.find((t) => t.id === frame?.target)
  const base = manifest?.baseURL ?? config.baseURL
  const source: SelectionItem["source"] = {}
  if (frame) {
    source.screen = [target?.section, frame.title].filter(Boolean).join(", ")
    if (frame.url) source.url = /^https?:/.test(frame.url) ? frame.url : base.replace(/\/$/, "") + frame.url
    source.capturedAt = frame.capturedAt
    if (frame.origin?.kind === "version") source.note = "an earlier version of the screen, not the current one"
  }
  if (proposal) {
    source.file = join(config.proposalsDir, proposal.file)
    source.note = proposal.sizes ? `drawn on the board ("${proposal.title}"): the file can be changed` : `a proposal ("${proposal.title}") forked from the captured screen: the file can be changed`
  } else if (frame) source.file = join(config.outDir, frame.html)
  const item: SelectionItem = { ...p, source, link }
  if (!frame) return item
  try {
    const got = await inspectFrame(config, ref(p), origin, {})
    Object.assign(item, { rect: got.rect, tag: got.tag, text: got.text, html: got.html, styles: got.styles })
    if (got.component) source.component = got.component
  } catch (err) {
    source.note = [source.note, `the browser could not read it: ${err instanceof Error ? err.message : String(err)}`].filter(Boolean).join("; ")
  }
  return item
}

