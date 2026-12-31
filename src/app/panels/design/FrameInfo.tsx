/** Design panel states (a) nothing selected → page summary + how to inspect, (b) a frame/clip node selected. */
import { useState } from "react"
import { AlertTriangle, ArrowUpRight, Crosshair, Eye, EyeOff, GitFork, Image as ImageIcon, Link2, MousePointer2, Save, Trash2 } from "lucide-react"
import { DATA_URL } from "../../../shared/types"
import { nodeId as nid } from "../../../shared/ids"
import type { ClipNodeData, FrameNodeData } from "../../store/contract"
import { useStore } from "../../store"
import { flushSave, hasPendingSave, useProposalEditState } from "../../lib/dom-edit"
// collaboration mount point (docs/COLLAB.md §8): one click to compare a proposal with its source
import { CompareWithSourceButton } from "../../compare/CompareWithSource"
import { capturedCount } from "../../designs/manifest"
import { VersionsSection } from "../../designs/ChangesPanel"
import { DrawingSection } from "../../designs/DrawnPanel"
import { WorkRow } from "../../designs/work"
import { Badge, Button, Field, Hint, Kbd, PanelScroll, Row, Section, cx, useToast } from "./ui"

function ago(iso: string | undefined): string {
  if (!iso) return "–"
  const t = new Date(iso).getTime()
  if (!Number.isFinite(t)) return iso
  const s = Math.round((Date.now() - t) / 1000)
  if (s < 60) return "just now"
  if (s < 3600) return `${Math.round(s / 60)} min ago`
  if (s < 86400) return `${Math.round(s / 3600)} h ago`
  return new Date(t).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" })
}

export function KeysHelp({ proposal }: { proposal?: boolean }) {
  const rows: [string, React.ReactNode][] = [
    ["Inspect a frame", <>Double-click</>],
    ["Select element", <>Click</>],
    ["Component root", <><Kbd>⌥</Kbd> Click</>],
    ["Child · parent", <><Kbd>↵</Kbd> · <Kbd>⇧↵</Kbd></>],
    ["Next · previous", <><Kbd>Tab</Kbd> · <Kbd>⇧Tab</Kbd></>],
    ["Leave the frame", <Kbd>Esc</Kbd>],
  ]
  const edit: [string, React.ReactNode][] = [
    ["Edit text", <>Double-click · <Kbd>F2</Kbd></>],
    ["Undo · redo", <><Kbd>⌘Z</Kbd> · <Kbd>⇧⌘Z</Kbd></>],
    ["Duplicate · delete", <><Kbd>⌘D</Kbd> · <Kbd>⌫</Kbd></>],
  ]
  return (
    <div className="space-y-1">
      {(proposal ? [...rows, ...edit] : rows).map(([k, v]) => (
        <div key={k} className="flex h-6 items-center justify-between text-2xs">
          <span className="text-fg-2">{k}</span>
          <span className="flex items-center gap-1 text-fg-3">{v}</span>
        </div>
      ))}
    </div>
  )
}

export function PageSummary() {
  const page = useStore((s) => s.manifest?.pages.find((p) => p.id === s.page))
  const nodes = useStore((s) => s.nodes)
  const manifest = useStore((s) => s.manifest)
  const project = useStore((s) => s.project)
  const setName = useStore((s) => (s.activeSet ? s.board.tokenSets.find((t) => t.id === s.activeSet)?.name : null))
  const frames = nodes.filter((n) => n.kind === "frame" && !n.proposal).length
  const proposals = nodes.filter((n) => n.kind === "frame" && n.proposal).length
  const clips = nodes.filter((n) => n.kind === "clip").length
  const sections = nodes.filter((n) => n.kind === "section").length
  const locale = useStore((s) => (s.manifest?.locales[s.filters.locale]?.label ?? s.filters.locale) || "")
  const one = (n: number, a: string, b: string) => (n === 1 ? a : b)
  const stats: [string, number][] = (
    [
      [`${one(frames, "Frame", "Frames")}${locale && frames ? ` · ${locale}` : ""}`, frames],
      [one(proposals, "Proposal", "Proposals"), proposals],
      [one(clips, "Component clip", "Component clips"), clips],
      [one(sections, "Section", "Sections"), sections],
    ] as [string, number][]
  ).filter(([, v]) => v > 0)
  return (
    <PanelScroll>
      <Section title={page?.title ?? "Page"}>
        {page?.description ? <Hint className="mb-2">{page.description}</Hint> : null}
        {stats.length ? (
          <div className="mb-2 grid grid-cols-2 gap-1.5">
            {stats.map(([k, v]) => (
              <div key={k} className="rounded-md bg-panel-2 px-2 py-1.5">
                <div className="text-[15px] font-semibold leading-5 tabular-nums text-fg">{v}</div>
                <div className="text-2xs text-fg-3">{k}</div>
              </div>
            ))}
          </div>
        ) : null}
        {manifest ? (
          <Hint>
            Captured {ago(manifest.capturedAt)} from <span className="text-fg-2">{project?.baseURL ?? manifest.baseURL}</span> · {capturedCount(manifest)} frames in all locales
            {setName ? (
              <>
                {" "}
                · token set <span className="text-accent-fg">{setName}</span> active
              </>
            ) : null}
          </Hint>
        ) : null}
      </Section>
      <Section title="Inspect">
        <Hint className="mb-2">Select a frame to see its details. Double-click it to inspect elements: styles, tokens, component and contrast.</Hint>
        <KeysHelp />
      </Section>
    </PanelScroll>
  )
}

export function FrameInfo({ node }: { node: FrameNodeData | ClipNodeData }) {
  const frame = useStore((s) => s.manifest?.frames.find((f) => f.id === node.frame))
  const manifest = useStore((s) => s.manifest)
  const project = useStore((s) => s.project)
  const proposal = useStore((s) => (node.kind === "frame" && node.proposal ? s.board.proposals.find((p) => p.id === node.proposal) : undefined))
  const entered = useStore((s) => s.entered === node.id)
  const compare = useStore((s) => s.compare === node.id)
  const issues = useStore((s) => s.audit?.perFrame[node.frame])
  const pageId = useStore((s) => s.page)
  const [toast, showToast] = useToast()
  const [busy, setBusy] = useState(false)
  const [linkFallback, setLinkFallback] = useState<string | null>(null)
  const editState = useProposalEditState(proposal?.id)

  if (!frame) {
    return (
      <PanelScroll>
        <Section title={node.kind === "frame" ? node.label : (node.label ?? "Clip")}>
          <Hint>This frame was not captured ({node.frame}). Run the capture again for this target.</Hint>
        </Section>
      </PanelScroll>
    )
  }
  const vp = manifest?.viewports[frame.viewport]
  const th = manifest?.themes[frame.theme]
  const lc = manifest?.locales[frame.locale]
  const liveUrl = /^https?:/.test(frame.url) ? frame.url : (project?.baseURL ?? manifest?.baseURL ?? "").replace(/\/$/, "") + frame.url
  const s = useStore.getState

  const fork = async () => {
    setBusy(true)
    try {
      const id = await s().createProposal(frame.id)
      showToast("Proposal created")
      s().focusNode(nid.proposal(id))
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Could not create the proposal")
    } finally {
      setBusy(false)
    }
  }
  const copyLink = async () => {
    const url = `${location.origin}${location.pathname}#page=${encodeURIComponent(pageId)}&node=${encodeURIComponent(node.id)}`
    try {
      await navigator.clipboard.writeText(url)
      showToast("Link copied")
    } catch {
      // no clipboard API (plain http on a LAN address): a field to copy from by hand
      setLinkFallback(url)
    }
  }

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      {linkFallback ? (
        <div className="absolute inset-x-3 bottom-3 z-20 rounded-md bg-raised p-2 shadow-pop" role="dialog" aria-label="Link to this frame">
          <div className="mb-1 flex items-center justify-between text-2xs text-fg-2">
            <span>Copy the link (⌘C)</span>
            <button type="button" className="rounded px-1 text-fg-3 hover:bg-hover hover:text-fg" onClick={() => setLinkFallback(null)} aria-label="Close">
              ×
            </button>
          </div>
          <input
            readOnly
            autoFocus
            value={linkFallback}
            onFocus={(e) => e.target.select()}
            onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), setLinkFallback(null))}
            className="h-7 w-full rounded-[5px] bg-panel-2 px-1.5 font-mono text-[10.5px] text-fg outline-none ring-1 ring-accent"
          />
        </div>
      ) : null}
      <PanelScroll>
        <Section
          title={
            <span className="flex min-w-0 items-center gap-1.5">
              <span className="truncate">{proposal ? proposal.title : frame.title}</span>
              {proposal ? <Badge tone="proposal">{proposal.sizes ? "Drawing" : "Proposal"}</Badge> : null}
              {node.kind === "clip" ? <Badge>Clip</Badge> : null}
            </span>
          }
        >
          <div className="mb-2 flex flex-wrap gap-1">
            <Badge>{vp?.label ?? frame.viewport}</Badge>
            <Badge>{th?.label ?? frame.theme}</Badge>
            <Badge>{lc?.label ?? frame.locale}</Badge>
            {entered ? <Badge tone="accent">Inspecting</Badge> : null}
          </div>
          {frame.origin || proposal ? null : <WorkRow of={frame.target} />}
          {proposal?.sizes ? null : <Row label="Route">
            <a
              href={liveUrl}
              target="_blank"
              rel="noreferrer"
              className="flex min-w-0 items-center gap-1 truncate text-accent-fg hover:underline"
              title={`Open ${liveUrl} in a new tab`}
            >
              <span className="truncate">{frame.url}</span>
              <ArrowUpRight size={12} className="shrink-0" />
            </a>
          </Row>}
          <Row label="Size">
            <Field className="flex-none">
              {node.kind === "frame" && proposal?.sizes ? `${node.w} × ${node.h}` : `${frame.width} × ${frame.height}`}
            </Field>
            <Field title={frame.fullPage ? `Full page; the capture viewport was ${frame.viewportHeight} px tall (vh units are pinned to it, the fold line marks it)` : "Viewport height frame"}>
              {frame.fullPage ? `fold ${frame.viewportHeight}` : "viewport"}
            </Field>
          </Row>
          {proposal?.sizes ? null : <><Row label="Fidelity" title="Share of pixels matching the live screenshot (top viewport)">
            <Field className="w-16 flex-none">{typeof frame.fidelity === "number" ? `${(frame.fidelity * 100).toFixed(1)}%` : "–"}</Field>
            {frame.original ? (
              <Button className={cx("h-6 flex-1", compare && "bg-accent-soft text-accent-fg")} onClick={() => s().setCompare(compare ? null : node.id)} title="Overlay the live screenshot at 50 %">
                {compare ? <EyeOff size={12} /> : <Eye size={12} />}
                {compare ? "Hide live" : "Compare live"}
              </Button>
            ) : null}
          </Row>
          <Row label="Captured">
            <span className="truncate text-fg-2" title={frame.capturedAt}>
              {ago(frame.capturedAt)}
            </span>
          </Row></>}
          {frame.documentTitle ? (
            <Row label="Title">
              <span className="truncate text-fg-2" title={frame.documentTitle}>
                {frame.documentTitle}
              </span>
            </Row>
          ) : null}
          {frame.instanceCount ? <Row label="Components">
            <span className="text-fg-2">{frame.instanceCount} instances</span>
          </Row> : null}
          {issues && issues.contrast + issues.offToken > 0 ? (
            <Row label="Audit">
              {issues.contrast ? <Badge tone="fail">{issues.contrast} contrast</Badge> : null}
              {issues.offToken ? <Badge tone="warn">{issues.offToken} off-token</Badge> : null}
            </Row>
          ) : null}
          {frame.warnings?.length ? (
            <div className="mt-1.5 space-y-1 rounded-md bg-[color-mix(in_srgb,var(--ui-warn)_10%,transparent)] p-2">
              {frame.warnings.map((w, i) => (
                <div key={i} className="flex gap-1.5 text-2xs text-fg-2">
                  <AlertTriangle size={12} className="mt-0.5 shrink-0 text-warn" />
                  <span className="min-w-0 break-words">{w}</span>
                </div>
              ))}
            </div>
          ) : null}
        </Section>

        {proposal?.sizes ? <DrawingSection p={proposal} /> : proposal ? <ProposalMeta id={proposal.id} source={proposal.source} saving={editState.saving} error={editState.error} /> : null}

        {(proposal && !proposal.sizes) || node.kind === "clip" ? null : <VersionsSection frame={frame} />}

        <Section title="Actions">
          <div className="grid grid-cols-2 gap-1.5">
            {entered ? (
              <Button onClick={() => s().enter(null)}>
                <MousePointer2 size={12} /> Stop inspecting
              </Button>
            ) : (
              <Button primary onClick={() => s().enter(node.id)}>
                <Crosshair size={12} /> Inspect
              </Button>
            )}
            {proposal ? null : (
              <Button tone="proposal" onClick={fork} disabled={busy}>
                <GitFork size={12} /> Fork as proposal
              </Button>
            )}
            <Button onClick={copyLink}>
              <Link2 size={12} /> Copy link
            </Button>
            {frame.original ? (
              <Button onClick={() => window.open(DATA_URL + frame.original, "_blank", "noopener")}>
                <ImageIcon size={12} /> Original PNG
              </Button>
            ) : null}
          </div>
          {entered ? null : <Hint className="mt-2">Double-click the frame to inspect its elements.</Hint>}
        </Section>
        {entered ? (
          <Section title="Keys">
            <KeysHelp proposal={!!proposal} />
          </Section>
        ) : null}
      </PanelScroll>
      {toast}
    </div>
  )
}

function ProposalMeta({ id, source, saving, error }: { id: string; source: string; saving: boolean; error: string | null }) {
  const proposal = useStore((s) => s.board.proposals.find((p) => p.id === id))
  const sourceFrame = useStore((s) => s.manifest?.frames.find((f) => f.id === source))
  const [confirm, setConfirm] = useState(false)
  const s = useStore.getState
  if (!proposal) return null
  const update = (patch: { title?: string; notes?: string }) =>
    s().updateBoard((d) => {
      const p = d.proposals.find((x) => x.id === id)
      if (!p) return
      if (patch.title != null && patch.title.trim()) p.title = patch.title.trim()
      if (patch.notes != null) {
        if (patch.notes.trim()) p.notes = patch.notes
        else delete p.notes
      }
      p.updatedAt = new Date().toISOString()
    })
  return (
    <Section
      title="Proposal"
      right={<span className="text-2xs text-fg-3">{error ? <span className="text-danger">Save failed</span> : saving || hasPendingSave(id) ? "Saving…" : `edited ${ago(proposal.updatedAt)}`}</span>}
    >
      <Row label="Name">
        <input
          key={proposal.title}
          defaultValue={proposal.title}
          onBlur={(e) => e.target.value !== proposal.title && update({ title: e.target.value })}
          onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
          className="h-6 min-w-0 flex-1 rounded-[5px] bg-panel-2 px-1.5 text-2xs text-fg outline-none focus:ring-1 focus:ring-accent"
        />
      </Row>
      <div className="py-1">
        <textarea
          key={proposal.notes ?? ""}
          defaultValue={proposal.notes ?? ""}
          placeholder="Notes: what this proposal changes and why…"
          rows={3}
          onBlur={(e) => e.target.value !== (proposal.notes ?? "") && update({ notes: e.target.value })}
          className="w-full resize-y rounded-[5px] bg-panel-2 px-1.5 py-1 text-2xs leading-4 text-fg outline-none placeholder:text-fg-3 focus:ring-1 focus:ring-accent"
        />
      </div>
      <Row label="Source">
        <button
          type="button"
          className="flex min-w-0 items-center gap-1 truncate text-accent-fg hover:underline"
          onClick={() => {
            const loc = s().locateFrame(source)
            if (loc) s().focusNode(loc.node)
          }}
          title="Show the captured source frame"
        >
          <span className="truncate">{sourceFrame?.title ?? source}</span>
          <ArrowUpRight size={12} className="shrink-0" />
        </button>
      </Row>
      <CompareWithSourceButton proposalId={id} />
      {error ? <Hint className="text-danger">{error}</Hint> : null}
      <div className="mt-1.5 flex gap-1.5">
        <Button className="flex-1" onClick={() => void flushSave(id)}>
          <Save size={12} /> Save now
        </Button>
        {confirm ? (
          <>
            <Button
              className="flex-1"
              tone="danger"
              onClick={async () => {
                await s().deleteProposal(id)
                // the last one gone: show the page's empty state instead of blank canvas
                const st = s()
                const page = st.manifest?.pages.find((p) => p.kind === "proposals")
                if (!st.board.proposals.length && page && st.page === page.id) st.focusNode(nid.row(page.id, "empty"))
              }}
            >
              Delete?
            </Button>
            <Button onClick={() => setConfirm(false)}>Keep</Button>
          </>
        ) : (
          <Button className="flex-1" tone="danger" onClick={() => setConfirm(true)}>
            <Trash2 size={12} /> Delete
          </Button>
        )}
      </div>
    </Section>
  )
}
