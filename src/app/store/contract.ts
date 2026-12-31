/**
 * The board app's store contract (zustand, one store composed of slices).
 *
 * Each slice lives in its own file under ./slices:
 *   data.ts      DataSlice      (bootstrap, board doc persistence)
 *   view.ts      ViewSlice      (page, filters, camera, tool, selection, layout)
 *   inspect.ts   InspectSlice   (live frame registry, hovered/selected element)
 *   tokens.ts    TokensSlice    (token sets, override CSS, re-rendered thumbnails)
 *   proposals.ts ProposalsSlice (fork / edit / save proposal frames)
 *   annotate.ts  AnnotateSlice  (notes, comments)
 *   collab.ts    CollabSlice    (identity, push channel, peers, follow / present)
 *   compare.ts   CompareSlice   (the Compare view's panes)
 * Collaboration (docs/COLLAB.md) also extends DataSlice (syncNow, reloadData), TokensSlice (activeSet:
 * per person), ProposalsSlice (etags, conflicts) and AnnotateSlice (assign).
 * ./index.ts composes them. Components read with `useStore(selector)`; never subscribe to the
 * whole store.
 */
import type {
  AuditReport,
  BoardDoc,
  Camera,
  CollabServerInfo,
  CommentAnchor,
  ComponentsIndex,
  DataFile,
  LiveArgValue,
  LiveSize,
  Manifest,
  NoteColor,
  Peer,
  Proposal,
  Rect,
  TokensFile,
} from "../../shared/types"

// ── Canvas nodes ─────────────────────────────────────────────────────────────
// Page layout functions (src/app/pages/*) turn data into nodes; the canvas renders them.
// x/y/w/h are world px (1 world px = 1 CSS px of a captured page at zoom 1).

interface NodeBase {
  /** stable id — see nodeId in shared/ids.ts */
  id: string
  x: number
  y: number
  w: number
  h: number
  /** user may drag it (position persisted in board.positions) */
  draggable?: boolean
  /** z order hint: sections 0, content 1, notes 2 */
  z?: number
  /** world px free above the node for its constant-size caption row. Dense layouts set it; the
   *  caption then hides while it would not fit (it would overlap the row above). Additive. */
  captionSpace?: number
}

export interface FrameNodeData extends NodeBase {
  kind: "frame"
  /** FrameMeta id (always set: for a proposal it is the source frame) */
  frame: string
  /** set when this node shows a proposal instead of the captured frame */
  proposal?: string
  /** the width of a drawing this node shows, when it is not the widest one (Proposal.sizes) */
  at?: number
  /** label above the frame, e.g. "Desktop · Light" */
  label: string
  /** smaller second label, e.g. "1440 × 2310 · 98% fidelity" */
  sublabel?: string
  /** the section names this frame's column (screens.columns) while zoomed out: the frame's own caption
   *  gives way there. Additive (fixer). */
  columnHeaded?: boolean
  /** id of the token set this frame always renders with (TargetMeta.tokenSet, or a set's mirror
   *  section) — over the viewer's active set; a Compare pane's own set still wins. Additive (tweak). */
  tokenSet?: string
  /** a live frame of the workbench (the live components page); `frame` is then a live frame id.
   *  Additive (live). */
  live?: LiveFrameRef
  /** one side of a pair on the Changes page: the changed places are framed and numbered on it */
  change?: { screen: string; side: "before" | "after"; pair: string }
}

/** What a live frame shows (pages/live.ts → canvas): the slot's story, or the sibling picked for it. */
export interface LiveFrameRef {
  /** the story the slot was laid out for (board.live.frames key) */
  slot: string
  /** the story it shows */
  story: string
  viewport: string
  theme: string
  locale: string
  /** effective design alternatives (board-wide + this frame's) */
  alts: Record<string, string>
  args?: Record<string, LiveArgValue>
  size: LiveSize
  /** false while the size is a guess (not rendered yet) */
  measured: boolean
}

/** A crop of a frame (a component instance in context). Renders the frame's thumbnail clipped to `rect`;
 *  when zoomed in it may mount the live frame scrolled to the rect. */
export interface ClipNodeData extends NodeBase {
  kind: "clip"
  frame: string
  rect: Rect
  label?: string
  sublabel?: string
  /** its name in the list of layers, when it shows no label */
  layer?: string
  /** element to outline inside the clip (data-loupe-id) */
  el?: string
}

export interface ImageNodeData extends NodeBase {
  kind: "image"
  src: string
  srcSmall?: string
  label?: string
}

/** Board content rendered by React directly (token swatches, audit charts, cover page…).
 *  `render` is a key of the native registry (src/app/pages/registry.ts). */
export interface NativeNodeData extends NodeBase {
  kind: "native"
  render: string
  props?: Record<string, unknown>
}

/** A titled area behind a group of nodes. */
export interface SectionNodeData extends NodeBase {
  kind: "section"
  title: string
  description?: string
  /** small caps line above the title, e.g. "PLANNER · 4 states" */
  eyebrow?: string
  /** every frame of the section renders with this token set: the section says "colours from: <set>"
   *  and offers Tweak / Shipped. Additive (tweak). */
  tokenSet?: string
  /** the section is a token set's mirror (TokenSet.mirror) of the section with this title. Additive (tweak). */
  mirrorOf?: string
}

/** A row label to the left of a row of frames (state title + notes). */
export interface LabelNodeData extends NodeBase {
  kind: "label"
  title: string
  description?: string
  /** small caps line above the title, e.g. "Landing page · /" (additive, app-core) */
  eyebrow?: string
  /** world px free to the left of the label box (sections flowed into columns, pages/flow-sections.ts):
   *  the zoomed-out compact title never spills into the column on its left. Unset = open canvas. */
  roomLeft?: number
}

export interface NoteNodeData extends NodeBase {
  kind: "note"
  note: string
}

export type CanvasNode =
  | FrameNodeData
  | ClipNodeData
  | ImageNodeData
  | NativeNodeData
  | SectionNodeData
  | LabelNodeData
  | NoteNodeData

export interface ViewFilters {
  /** theme ids shown (screens/components pages); order = column order */
  themes: string[]
  viewports: string[]
  /** one locale at a time */
  locale: string
}

export type Tool = "move" | "hand" | "comment" | "note"

/** An element inside a frame node. rect is frame-local CSS px. */
export interface ElementRef {
  node: string
  frame: string
  /** data-loupe-id */
  el: string
  rect: Rect
}

// ── Slices ───────────────────────────────────────────────────────────────────

export interface DataSlice {
  status: "loading" | "ready" | "error"
  error?: string
  project: { name: string; baseURL: string; projectRoot: string } | null
  manifest: Manifest | null
  tokens: TokensFile | null
  audit: AuditReport | null
  components: ComponentsIndex | null
  board: BoardDoc
  /** "saved" | "saving" | "error" — shown in the toolbar */
  saveState: "saved" | "saving" | "error"
  load(): Promise<void>
  /** Mutate a draft copy of the board doc; the result replaces it and is PUT to the server (debounced 400 ms).
   *  Every change is an undo entry (returns its id) unless `history: false`; consecutive changes with the
   *  same `coalesce` key within 1.5 s merge into one entry (slider drags, typing). Additive (fixer). */
  updateBoard(recipe: (draft: BoardDoc) => void, opts?: BoardEditOptions): string | undefined
  /** Board-level undo/redo (notes, comments, positions, token sets). Additive (fixer). */
  history: { canUndo: boolean; canRedo: boolean; undoLabel: string | null; redoLabel: string | null }
  /** Revert the newest entry, or a specific one (a toast's "Undo"); returns its label, null when nothing was undone. */
  undoBoard(entryId?: string): string | null
  redoBoard(): string | null
  /** Pick up board.json now (a push `board` event): the conditional GET + three-way merge the poll
   *  does. Cheap when nothing changed (304). Collab, additive. */
  syncNow(): void
  /** Re-read capture data after a push `data` event (a re-capture): manifest / tokens / audit /
   *  components are replaced, the view (page, filters, camera, selection) is kept. Collab, additive. */
  reloadData(what?: DataFile[]): Promise<void>
}

export interface BoardEditOptions {
  /** false = not undoable (proposal files, token-set activation) */
  history?: boolean
  /** "Delete note", "Move 3 frames"… shown in the undo toast */
  label?: string
  coalesce?: string
}

export interface ViewSlice {
  page: string
  filters: ViewFilters
  camera: Camera
  tool: Tool
  /** selected node ids */
  selection: string[]
  /** the frame node in interactive "inspect" mode (double-click to enter, Esc to leave) */
  entered: string | null
  /** nodes of the active page for the current filters (recomputed by relayout) */
  nodes: CanvasNode[]
  /** node ids currently intersecting the viewport (maintained by the canvas) */
  visible: string[]
  setPage(page: string): void
  setFilters(patch: Partial<ViewFilters>): void
  setCamera(camera: Camera): void
  setTool(tool: Tool): void
  select(ids: string[], additive?: boolean): void
  enter(node: string | null): void
  setVisible(ids: string[]): void
  relayout(): void
  /** Center the camera on a node (and optionally an element rect inside it), switching page if needed. */
  focusNode(nodeId: string, opts?: { el?: string; zoom?: number; enter?: boolean }): void
  /** Find the node showing a frame on any page (screens first). */
  locateFrame(frameId: string): { page: string; node: string } | null
}

export interface InspectSlice {
  /** live iframes by node id — registered by the canvas when a live frame mounts */
  liveFrames: Record<string, HTMLIFrameElement>
  registerLiveFrame(node: string, iframe: HTMLIFrameElement | null): void
  hoverEl: ElementRef | null
  selectedEl: ElementRef | null
  setHoverEl(ref: ElementRef | null): void
  setSelectedEl(ref: ElementRef | null): void
  /** Ask the canvas to outline these elements briefly (audit "show me"). */
  flash: { node: string; els: string[]; at: number } | null
  flashEls(node: string, els: string[]): void
  /** The same pulse on several nodes at once (a token's usages on the page). Additive (fixer). */
  flashes: { byNode: Record<string, string[]>; at: number } | null
  flashMany(byNode: Record<string, string[]>): void
  /** node whose frame shows the live capture screenshot (originals/<id>.png) at 50 % over it (Design panel toggle; drawn by ElementOverlay) */
  compare: string | null
  setCompare(node: string | null): void
}

export interface TokensSlice {
  /** CSS for the active token set, injected as <style id="loupe-token-overrides"> into every live frame */
  overrideCss: string
  /** token being edited in the tokens panel */
  editingToken: string | null
  setEditingToken(name: string | null): void
  createTokenSet(name: string, from?: string | null): string
  renameTokenSet(id: string, name: string): void
  deleteTokenSet(id: string): void
  /** The token set applied to every frame FOR THIS PERSON (null = captured tokens). Per person:
   *  localStorage "loupe:active-set:<project>", never written to board.json (whose legacy
   *  `activeTokenSet` is only read as the default). Collab, additive. */
  activeSet: string | null
  activateTokenSet(id: string | null): void
  /** value null = remove the override */
  setTokenValue(setId: string, theme: string, name: string, value: string | null): void
  /** frame id → object URL of a server render under the active token set.
   *  Proposals are keyed by their node id (`proposal:<id>`, nodeId.proposal) and are rendered even
   *  without an active set (their file changes as they are edited; re-rendered after every save). */
  renderedThumbs: Record<string, string>
  /** queue a server re-render of a frame's thumbnail under the active token set (visible frames first).
   *  Accepts a frame id or `proposal:<id>`. Frame/clip nodes of the current page are queued automatically. */
  requestRender(frameId: string): void
  /** progress of the current re-render batch (null when idle and nothing was rendered) */
  renderProgress: { total: number; done: number; failed: number; running: boolean } | null
}

export interface ProposalsSlice {
  /** proposal id → last saved html (cache) */
  proposalHtml: Record<string, string>
  /** Fork a frame into a proposal; returns its id. Places it next to the source on the proposals page. */
  createProposal(sourceFrame: string, title?: string): Promise<string>
  /** Persist the live document of a proposal node (serialized by the editor) */
  saveProposal(id: string, html: string): Promise<void>
  deleteProposal(id: string): Promise<void>
  /** bumps when a proposal file changed, so its live frame reloads */
  proposalVersion: Record<string, number>
  /** proposal id → the etag (bare) of the file version the board shows / edits; sent as If-Match on save. Collab. */
  proposalEtag: Record<string, string>
  /** A push `proposal` event: someone (`by`, a connection id) saved or deleted (etag null) a proposal file.
   *  Not mine → reload its live frame + re-render, unless I have unsaved edits in it. Collab. */
  proposalChanged(id: string, etag: string | null, by: string | null): void
  /** a save that hit 409 (someone else saved first), waiting for the person's choice */
  proposalConflict: ProposalConflictState | null
  /** theirs = drop my edit and reload · mine = save again over theirs · copy = save mine as a new proposal */
  resolveProposalConflict(choice: "theirs" | "mine" | "copy"): Promise<void>
  /** Read every proposal file's etag (GET /api/proposals) after a (re)connect: fills the etags this board
   *  does not know yet and treats a changed one like a `proposal` event (saved while I was away).
   *  No-op on servers without the route. Collab, additive (presence). */
  syncProposalEtags(): Promise<void>
}

export interface ProposalConflictState {
  id: string
  /** my unsaved document */
  html: string
  /** the file's current etag (theirs) */
  etag: string
  /** who saved it, when known */
  by?: string
}

export interface AnnotateSlice {
  author: string
  setAuthor(name: string): void
  addNote(page: string, x: number, y: number, color?: NoteColor): string
  updateNote(id: string, patch: Partial<{ text: string; x: number; y: number; w: number; h: number; color: NoteColor }>): void
  deleteNote(id: string): void
  addComment(page: string, anchor: CommentAnchor, text: string): string
  replyComment(thread: string, text: string): void
  resolveComment(thread: string, resolved: boolean): void
  deleteComment(thread: string): void
  /** thread open in the popover */
  openThread: string | null
  setOpenThread(id: string | null): void
  /** Assign a thread / note (the agent's name after an @mention; null = unassign). Collab, additive. */
  assignThread(thread: string, assignee: string | null): void
  assignNote(note: string, assignee: string | null): void
}

/** Right panel tab */
export type RightTab = "design" | "tokens" | "audit" | "comments"

export interface UiSlice {
  rightTab: RightTab
  setRightTab(tab: RightTab): void
  leftCollapsed: boolean
  rightCollapsed: boolean
  toggleLeft(): void
  toggleRight(): void
  /** panel widths in px (drag the inner edge; clamped to PANEL_LIMITS in slices/ui.ts) */
  leftWidth: number
  rightWidth: number
  /** live while dragging; `persist` (pointer up) writes localStorage */
  setPanelWidth(side: "left" | "right", px: number, opts?: { persist?: boolean }): void
  /** the left panel's sections fold independently */
  pagesFolded: boolean
  layersFolded: boolean
  toggleFold(section: "pages" | "layers"): void
  /** window width changed: narrow windows collapse the right panel (very narrow: the left too) without
   *  touching the saved choice; widening again restores a panel that was collapsed this way */
  fitPanelsToWindow(width: number): void
  /** board chrome theme (not the frames') */
  uiTheme: "dark" | "light"
  setUiTheme(t: "dark" | "light"): void
}

// ── Collaboration (docs/COLLAB.md) ──────────────────────────────────────────

/** This browser's identity (localStorage "loupe:identity"). */
export interface Identity {
  /** random, stable per browser: one person with two tabs is one person */
  personId: string
  name: string
  color: string
}

export type CollabConnection = "off" | "connecting" | "open" | "closed"

export interface CollabSlice {
  /** null until the person picked a name (the first-visit identity dialog) */
  me: Identity | null
  /** Change my name / colour (also updates AnnotateSlice.author and tells the peers). */
  setIdentity(patch: Partial<Pick<Identity, "name" | "color">>): void
  /** the server's collaboration capabilities (StateResponse.collab); null before load or on old servers */
  collabServer: CollabServerInfo | null
  /** the push channel; "off" = the server has none (the board polls) */
  connection: CollabConnection
  /** my connection id (welcome.you) — compare with ServerMsg `by` to skip my own echoes */
  selfId: string | null
  /** everyone else online by connection id, agent watches included (kind "agent") */
  peers: Record<string, Peer>
  /** connection id I follow (page, camera, entered frame, token set, compare panes) until I move myself */
  following: string | null
  follow(peerId: string | null): void
  /** I ask everyone to follow me */
  presenting: boolean
  setPresenting(on: boolean): void
  /** connection id of a presenter whose "Follow?" prompt is showing */
  presentPrompt: string | null
  dismissPresentPrompt(): void
}

export interface ComparePane {
  /** "a" | "b" | "c" */
  id: string
  /** token set shown in the pane (null = captured tokens) */
  setId: string | null
}

export interface CompareSlice {
  /** the Compare view: 2–3 synchronized panes of the current page, one token set each; null = the
   *  normal canvas. Per person (localStorage "loupe:compare:<project>"), never in board.json. */
  compareView: { panes: ComparePane[] } | null
  /** default panes: Captured | my active set (or Captured | Set A | Set B) */
  openCompare(sets?: (string | null)[]): void
  closeCompare(): void
  setComparePane(index: number, setId: string | null): void
  addComparePane(setId?: string | null): void
  removeComparePane(index: number): void
  /** One click from a proposal: the Proposals page with its source and the proposal framed side by side. */
  compareProposal(proposalId: string): void
}

export type Store = DataSlice & ViewSlice & InspectSlice & TokensSlice & ProposalsSlice & AnnotateSlice & UiSlice & CollabSlice & CompareSlice

export type { Proposal }
