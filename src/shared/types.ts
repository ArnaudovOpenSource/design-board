/**
 * Design Board — the shared contracts.
 *
 * Every module (capture engine, audit, server, board app) builds against these types. Change them
 * only deliberately: a field renamed here breaks a producer or a consumer somewhere else.
 *
 * Vocabulary
 *   target    a route of the app under test (`/planner`), declared in the project config
 *   state     one situation of a target (default, "dialog open", "empty week", …)
 *   variant   one rendering axis combination: viewport × theme × locale
 *   frame     one captured (target, state, viewport, theme, locale): a frozen DOM snapshot + PNGs
 *   instance  one rendered occurrence of a project React component inside a frame
 *   token     a CSS custom property (`--brand-700`) and its value per theme
 *   node      anything placed on the board canvas (frame, section, note, clip, image, native board)
 */
import type { Page } from "playwright"

// ─────────────────────────────────────────────────────────────────────────────
// Project config — the default export of a project's `design-board.config.mjs`
// Relative paths are resolved against the config file's directory.
// ─────────────────────────────────────────────────────────────────────────────

export interface LoupeConfig {
  /** Shown in the board header. */
  name: string
  /** The running app to capture, e.g. "http://localhost:3000". `LOUPE_BASE_URL` overrides it. */
  baseURL: string
  /** Project source root (component scan, source audit). Default: nearest ancestor of the config with a package.json. */
  projectRoot?: string
  /** Capture output (frozen frames, assets, thumbnails, audit). Default "<projectRoot>/.loupe". Gitignore it. */
  outDir?: string
  /** The persisted board document (notes, comments, token sets, positions). Default "<configDir>/board.json". Commit it. */
  boardFile?: string
  /** Proposal frames (edited copies). Default "<configDir>/proposals". Commit them. */
  proposalsDir?: string
  /** Extra env file(s) to load for login secrets, relative to the config dir. Never printed. */
  envFiles?: string[]

  viewports: Record<string, ViewportSpec>
  themes: Record<string, ThemeSpec>
  /** Default `{ default: { prefix: "" } }`. */
  locales?: Record<string, LocaleSpec>
  /** Default `{ guest: {} }`. A target picks one by id. */
  sessions?: Record<string, SessionSpec>
  defaults?: {
    viewports?: string[]
    themes?: string[]
    locales?: string[]
    session?: string
    /** Extra wait after the page is idle, before freezing. Default 600. */
    settleMs?: number
    /** Cap for full-page frames. Default 12000 (a capped frame gets a warning and FrameMeta.documentHeight). */
    maxFrameHeight?: number
    /** Parallel browser pages during capture. Default 4. */
    concurrency?: number
    /** prefers-reduced-motion of the capture browser. Default "no-preference" (the UI people normally see). */
    reducedMotion?: "reduce" | "no-preference"
    /** Stretch viewport-tall sticky/fixed rails (sidebars) to the height of full-page frames. Default true. */
    stretchRails?: boolean
  }
  /** Selectors removed from every snapshot (dev overlays, debug launchers…). */
  hide?: string[]
  /** Extra CSS injected into every frozen frame. */
  freezeCss?: string
  /** URL globs aborted in every capture page (Playwright route patterns), e.g. analytics or
   *  view-counter calls that would write to the app's data while it is being captured. */
  block?: string[]
  /** Which source files define the project's own React components (component harvesting). */
  components?: {
    /** Globs relative to projectRoot, e.g. ["components/**\/*.tsx", "app/**\/*.tsx"]. */
    scan: string[]
    ignore?: string[]
    /** Component names never treated as instances (layout wrappers, providers…). */
    exclude?: string[]
    /** Names that count as design-system primitives (the rest are "composite"). Globs on file path. */
    primitiveGlobs?: string[]
  }
  /** Live components (ARCHITECTURE.md, "Live components"): the project's component workbench (Storybook), proxied by the board
   *  server under its own origin and laid out as a board page of live frames. Additive (live). */
  live?: LiveConfig
  /** Board pages, in sidebar order. */
  pages: PageSpec[]
  targets: TargetSpec[]
  references?: ReferenceSpec[]
  audit?: {
    /** Source files for the static audit, relative to projectRoot. */
    sourceGlobs?: string[]
    ignoreGlobs?: string[]
    /** Spacing scale base in px (values not on it are flagged). Default 4. */
    spacingBase?: number
  }
}

/** `live` in the project config: a running Storybook (the component workbench) shown on the board. */
export interface LiveConfig {
  /** The workbench dev server, e.g. "http://127.0.0.1:6006" (keep it on loopback: the board proxies it). */
  storybook: string
  /** The board page. Default { id: "live", title: "Components (live)" }, placed after the first components page. */
  page?: { id?: string; title?: string; description?: string; after?: string }
  /** Board theme id → the workbench's `theme` global (default: the same id). */
  themes?: Record<string, string>
  /** Board locale id → the workbench's `locale` global (default: the same id). */
  locales?: Record<string, string>
  /** Viewport presets the stories pin (`globals.viewport`), default the config's viewports. */
  viewports?: Record<string, { width: number; height: number }>
  /** Folders (relative to projectRoot) whose changes invalidate cached thumbnails. Default
   *  ["design-system", ".storybook", "messages", "lib"]. */
  watch?: string[]
  /** Parallel thumbnail renders. Default 2. */
  concurrency?: number
}

export interface ViewportSpec {
  width: number
  height: number
  deviceScaleFactor?: number
  isMobile?: boolean
  hasTouch?: boolean
  userAgent?: string
  label?: string
}

export interface ThemeSpec {
  label?: string
  colorScheme: "light" | "dark"
  /** localStorage entries set before any page script runs (e.g. next-themes: { theme: "dark" }). */
  localStorage?: Record<string, string>
  cookies?: { name: string; value: string }[]
  /** The selector under which this theme's tokens are declared in CSS: ":root" for the base theme, ".dark" for dark. */
  selector: string
}

export interface LocaleSpec {
  label?: string
  /** URL path prefix ("" for the default locale, "/bg" for Bulgarian). */
  prefix: string
  cookies?: { name: string; value: string }[]
}

export interface SessionSpec {
  label?: string
  /** Logs the page in. Runs once per (session, locale); the storage state is reused by every capture of that session. */
  login?: (ctx: LoginContext) => Promise<void>
}

export interface LoginContext {
  page: Page
  baseURL: string
  /** process.env merged with config.envFiles. */
  env: Record<string, string | undefined>
  locale: string
  /** Adds the locale prefix: path("/auth/login") → "/bg/auth/login". */
  path: (p: string) => string
}

export type PageKind = "overview" | "foundations" | "components" | "screens" | "audit" | "references" | "proposals" | "live" | "changes" | "picks" | "drawn" | "beside" | "work"

export interface PageSpec {
  id: string
  title: string
  kind: PageKind
  description?: string
  /** Screens pages: fixed columns, left to right. A section goes in the column its first target names
   *  (TargetSpec.column); sections without one go in the last column. Unset: sections flow as before. */
  columns?: string[]
}

export interface TargetSpec {
  /** Unique kebab-case id: "planner". */
  id: string
  /** The board page (kind "screens" or "components") this target's frames go to. */
  page: string
  /** Section heading on that page, e.g. "Planner". Sections appear in first-declared order. */
  section: string
  title: string
  /** Route without locale prefix: "/planner". The tokens `{theme}` and `{locale}` are replaced at capture
   *  time with the frame's theme and locale ids, e.g. a Storybook story:
   *  "/iframe.html?id=proposal-home--desktop&viewMode=story&globals=theme:{theme};locale:{locale}". */
  path: string
  /** Origin (and optional base path) this target is captured from instead of the config's `baseURL`,
   *  e.g. "http://127.0.0.1:6006" for a Storybook workbench next to the app. No trailing slash needed.
   *  Cookies, the theme's localStorage and session logins still use the config's `baseURL`, so a target
   *  on another origin normally pairs with `localePrefix: false`, a guest session and `{theme}`/`{locale}`
   *  in its `path`. Default: the config's `baseURL`. */
  baseURL?: string
  /** false = navigate to `path` without the locale prefix (non-localized routes that read the
   *  locale cookie instead, e.g. a design-lab catalog). Default true. */
  localePrefix?: boolean
  /** "allow" lets the captured page register service workers, e.g. a Storybook workbench whose API mocks
   *  (MSW) run in one. Default "block" (captures never depend on a worker's cache). */
  serviceWorkers?: "allow" | "block"
  session?: string
  viewports?: string[]
  themes?: string[]
  locales?: string[]
  /** Selector to wait for after navigation (in addition to network idle + fonts). */
  waitFor?: string
  settleMs?: number
  /** Force full-page (true) or viewport-height (false) frames, or "inner": grow the frame by the hidden
   *  height of the main inner scroll container (an overlay or panel that scrolls while the body is
   *  locked). Default: auto — full page when the document scrolls (viewport when a fixed overlay covers
   *  it), else the inner scroller when there is one (and it is at its top). */
  fullPage?: boolean | "inner"
  /** CSS selector of the scroll container that fullPage "inner" (or auto) expands. */
  scroller?: string
  /** Runs after navigation, before the default state is frozen (dismiss banners, scroll a list…). */
  prepare?: (ctx: StepContext) => Promise<void>
  /** Extra states. Each runs on a fresh navigation (+ prepare) unless `chain` is true. */
  states?: StateSpec[]
  /** Don't capture the default state (only the listed states). */
  skipDefault?: boolean
  /** Shown on the board next to the row. */
  notes?: string
  tags?: string[]
  /** Id of a board token set (board.tokenSets) these frames always render with, whatever set the viewer
   *  has active: live frames get its override CSS, thumbnails are server renders under it. The board
   *  labels the section "colours from: <set>". Additive (tweak). */
  tokenSet?: string
  /** Screens pages with `columns`: the column this target's section sits in (see PageSpec.columns). */
  column?: string
}

export interface StateSpec {
  /** kebab-case, unique within the target. "default" is reserved. */
  id: string
  title: string
  run: (ctx: StepContext) => Promise<void>
  viewports?: string[]
  themes?: string[]
  locales?: string[]
  fullPage?: boolean | "inner"
  scroller?: string
  settleMs?: number
  /** Continue from the previous state's page instead of a fresh navigation. */
  chain?: boolean
  notes?: string
}

export interface StepContext {
  page: Page
  baseURL: string
  locale: string
  theme: string
  viewport: string
  /** Adds the locale prefix. */
  path: (p: string) => string
  /** Waits for network idle + fonts + animation frames + the given extra ms (default settleMs). */
  settle: (ms?: number) => Promise<void>
}

export interface ReferenceSpec {
  id: string
  title: string
  /** Folder of images, relative to the config dir or absolute. */
  dir: string
  /** "folder": one group per sub-folder (sorted by name); "none": one group. */
  groupBy: "folder" | "none"
  /** A text file inside each group folder shown as the group's notes (e.g. "_NOTES.txt"). */
  notesFile?: string
  /** Display width of each image on the board in CSS px (e.g. 390 for phone screenshots). */
  width?: number
  /** Board page id (kind "references"). */
  page: string
}

/** Config after loading: absolute paths, defaults applied. Produced by src/cli/config.ts. */
export interface ResolvedConfig extends Omit<LoupeConfig, "projectRoot" | "outDir" | "boardFile" | "proposalsDir" | "locales" | "sessions" | "defaults"> {
  configFile: string
  configDir: string
  projectRoot: string
  outDir: string
  boardFile: string
  proposalsDir: string
  locales: Record<string, LocaleSpec>
  sessions: Record<string, SessionSpec>
  defaults: Required<NonNullable<LoupeConfig["defaults"]>>
  env: Record<string, string | undefined>
}

// ─────────────────────────────────────────────────────────────────────────────
// Capture output — everything lives under ResolvedConfig.outDir ("data root")
//
//   manifest.json            Manifest
//   frames/<frameId>.html    frozen DOM snapshot (see "Frame HTML contract" below)
//   assets/<sha1>.<ext>      deduplicated CSS / fonts / images referenced by frames
//   originals/<frameId>.png  viewport screenshot of the LIVE app at capture time (fidelity reference)
//   thumbs/<frameId>.png     render of the frozen frame, full frame size, 1x
//   thumbs/<frameId>.small.webp  same, max 480 px wide (zoomed-out LOD)
//   census/<frameId>.json    Census (computed-style rows of visible elements)
//   instances/<frameId>.json InstanceRecord[]
//   components.json          ComponentsIndex
//   tokens.json              TokensFile
//   audit.json               AuditReport
//   references/<group>/<file>  copied/resized reference images (+ .small.webp)
//   renders/<hash>.png       server-side re-renders under a token set (cache)
//
// The server exposes the data root at /__loupe/data/ — frames reference assets as
// "/__loupe/data/assets/<file>" (root-absolute), so a frame works from any URL under the server.
// ─────────────────────────────────────────────────────────────────────────────

export const DATA_URL = "/__loupe/data/"
export const PROPOSALS_URL = "/__loupe/proposals/"
export const API_URL = "/__loupe/api/"

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

export interface Manifest {
  version: 1
  project: string
  capturedAt: string
  baseURL: string
  viewports: Record<string, Omit<ViewportSpec, "userAgent">>
  themes: Record<string, { label: string; colorScheme: "light" | "dark"; selector: string }>
  locales: Record<string, { label: string; prefix: string }>
  pages: PageSpec[]
  targets: TargetMeta[]
  frames: FrameMeta[]
  references: ReferenceGroup[]
  stats: { frames: number; failed: number; durationMs: number }
  errors: CaptureError[]
}

export interface TargetMeta {
  id: string
  page: string
  section: string
  title: string
  path: string
  notes?: string
  tags?: string[]
  /** TargetSpec.tokenSet: the board token set the frames always render with. Additive (tweak). */
  tokenSet?: string
  /** TargetSpec.column */
  column?: string
  /** In declared order, "default" first unless skipDefault. */
  states: { id: string; title: string; notes?: string }[]
}

export interface FrameMeta {
  /** `${target}--${state}--${viewport}--${theme}--${locale}` — see frameId() in shared/ids.ts. */
  id: string
  target: string
  state: string
  viewport: string
  theme: string
  locale: string
  /** "Weekly planner · Dialog open". */
  title: string
  /** Captured path incl. locale prefix and query: "/bg/planner?week=2". */
  url: string
  /** Frame size in CSS px. height = document height (capped) for full-page frames, else viewport height. */
  width: number
  height: number
  /** The capture viewport height: vh units inside the frame are pinned to it; the board draws a fold line there. */
  viewportHeight: number
  fullPage: boolean
  /** Paths relative to the data root. */
  html: string
  thumb: string
  thumbSmall: string
  original?: string
  census?: string
  instances?: string
  /** 0..1 — share of matching pixels between the frozen frame and the live page, both at the capture
   *  viewport: the minimum over the top and up to 3 scroll offsets (freeze fidelity). */
  fidelity?: number
  /** 0..1 — the same comparison with slices of the full-height thumbnail: lower than `fidelity` when the
   *  full-page representation itself differs (sticky/fixed boxes laid out against the tall frame). */
  fullPageFidelity?: number
  /** The height the content needed when it was cut at defaults.maxFrameHeight (the board draws a torn edge). */
  documentHeight?: number
  /** Pixel ratio of thumbs/<id>.png (2 for narrow frames, so phones stay sharp on retina screens). Default 1. */
  thumbScale?: number
  instanceCount: number
  documentTitle?: string
  capturedAt: string
  warnings?: string[]
  /** set on frames the board keeps besides the last capture (extras.json): where the frame comes from */
  origin?: FrameOrigin
}

/** An earlier version of a captured frame. */
export type FrameOrigin = VersionOrigin | DraftOrigin | ReferenceOrigin

/** An earlier picture of a captured screen. */
export interface VersionOrigin {
  kind: "version"
  /** the frame it is a version of */
  of: string
  /** when a newer capture (or an older version made current) took its place */
  replacedAt: string
  /** the capture run that replaced it: every screen replaced by one run shares it */
  run: string
  why: "capture" | "restore" | "drawing"
  /** set on the versions of a drawing: the proposal it is; one run holds every width it had */
  proposal?: string
}

/** What a drawing began as, at one width (src/draw). */
export interface DraftOrigin {
  kind: "draft"
  /** the proposal it was drawn as */
  proposal: string
}

/** A page of the web, frozen by its address to stand beside a screen (src/draw). */
export interface ReferenceOrigin {
  kind: "reference"
  /** the widths of one page share it */
  group: string
  url: string
  /** target id of the screen it stands beside */
  beside?: string
}

/** One width of a drawing. */
export interface DrawnSize {
  w: number
  h: number
  /** the frame it began as */
  frame: string
}

/** <outDir>/extras.json: complete frames (same files, same folders as captured ones) that no config target
 *  asks for. A capture never drops them; `design-board gc` keeps their files. */
export interface ExtrasFile {
  version: 1
  frames: FrameMeta[]
}

// ── what changed between two frames (src/shared/diff.ts) ─────────────────────

export type ChangeKind = "text" | "colour" | "type" | "shape" | "spacing" | "picture" | "size" | "moved" | "added" | "removed"

export interface FrameChange {
  /** number on the frames and in the list */
  n: number
  kind: ChangeKind
  /** the change in plain words */
  say: string
  /** in how many places */
  count: number
  /** [x, y, w, h] of the places in the frame before / after */
  before: [number, number, number, number][]
  after: [number, number, number, number][]
  /** first element (data-loupe-id) on each side */
  elBefore?: string
  elAfter?: string
  /** value before / after: text, #colour, px */
  from?: string
  to?: string
}

export interface FrameDiff {
  /** frame ids (the current frame, or a version) */
  from: string
  to: string
  changes: FrameChange[]
  /** changes left out of the list (only the first 80 are listed) */
  more: number
  size: { before: [number, number]; after: [number, number] }
  /** "3 texts, 1 colour · the page is 120 px longer", "" when nothing changed */
  words: string
}

export interface CaptureError {
  frame?: string
  target?: string
  state?: string
  message: string
  /** Relative to data root: a screenshot of the page at the moment of failure, if one could be taken. */
  screenshot?: string
}

export interface ReferenceGroup {
  /** `${spec.id}--${folderSlug}` */
  id: string
  spec: string
  page: string
  title: string
  notes?: string
  width: number
  images: { file: string; small: string; width: number; height: number; name: string }[]
}

// ── Frame HTML contract ──────────────────────────────────────────────────────
// A frame file is a complete, script-free HTML document:
//   <html data-loupe-frame="<frameId>" data-loupe-vh="<viewportHeight>" …original attributes (class="dark" etc.)>
//   <head> original <link rel=stylesheet> rewritten to /__loupe/data/assets/<sha>.css (data-loupe-asset),
//          original <style> blocks (CSS url()s rewritten), <style id="loupe-freeze"> last.
//   Every element carries data-loupe-id (base-36 counter in document order, unique per frame).
//   Instance roots carry data-loupe-inst="<instance id>", data-loupe-cmp="<Innermost>" and
//   data-loupe-chain="Outer>…>Innermost" (project components only, max 6 names).
//   Scrolled containers carry data-loupe-scroll="<left>,<top>" (the board restores them on load).
//   vh/dvh/svh/lvh lengths in CSS and inline styles are rewritten to calc(var(--loupe-vh) * N),
//   with --loupe-vh = viewportHeight/100 px declared in #loupe-freeze, so a tall full-page frame
//   lays out exactly like the original viewport.
//   No <script>, no event handlers (on*), no <base>, no preload/prefetch links.
//   Instance roots may carry data-loupe-file="<scanned file>" (two components can share a name).
//   data-loupe-own="<Name>" marks where the component that CREATED the elements changes (React owner
//   chain, Server Components included); "" = no project owner. Census attribution reads it first.
//   data-loupe-expand="<px>" marks the inner scroller a frame was grown by (fullPage "inner").
export const FRAME_ATTR = {
  id: "data-loupe-id",
  inst: "data-loupe-inst",
  cmp: "data-loupe-cmp",
  chain: "data-loupe-chain",
  file: "data-loupe-file",
  own: "data-loupe-own",
  expand: "data-loupe-expand",
  scroll: "data-loupe-scroll",
  specimen: "data-loupe-specimen",
  frame: "data-loupe-frame",
  vh: "data-loupe-vh",
} as const

// ── Census ───────────────────────────────────────────────────────────────────
/** Computed style of every visible element of a frame (render-pass coordinates). Keys are short on purpose. */
export interface Census {
  frame: string
  rows: CensusRow[]
}

export interface CensusRow {
  /** data-loupe-id */
  id: string
  /** parent data-loupe-id (null for <html>) */
  p: string | null
  tag: string
  /** innermost project component owning the element */
  cmp?: string
  /** [x, y, w, h] in frame px */
  r: [number, number, number, number]
  /** 1 when the element has its own non-whitespace text node(s) */
  t?: 1
  /** first 60 chars of own text */
  tx?: string
  /** computed colors, normalized to lowercase #rrggbb or #rrggbbaa; omitted when fully transparent */
  c?: string
  bg?: string
  /** border color when any border side is visible (width > 0, style not none) */
  bc?: string
  /** max visible border width px */
  bw?: number
  /** SVG paint */
  fill?: string
  stroke?: string
  /** first family of font-family, unquoted */
  ff?: string
  fs?: number
  fw?: number
  /** line-height px, null for "normal" */
  lh?: number | null
  /** letter-spacing px */
  ls?: number
  /** border-radius as "tl tr br bl" px, omitted when all 0 */
  rad?: string
  /** box-shadow, omitted when none */
  sh?: string
  /** padding "t r b l" px, omitted when all 0 */
  pad?: string
  /** gap "row col" px, omitted when normal/0 */
  gap?: string
  /** opacity when < 1 */
  op?: number
  /** class attribute, trimmed to 300 chars */
  cls?: string
  /** css variables referenced by the element's inline style attribute */
  iv?: string[]
  /** css variables referenced (directly) by the declarations of the stylesheet rules that match the
   *  element in its captured state — custom-property declarations excluded. Token usage = these plus
   *  `iv`, expanded through token aliases (var(--a) → --b). */
  tv?: string[]
}

// ── Component instances ──────────────────────────────────────────────────────
export interface InstanceRecord {
  /** frame-local id: "i12" */
  id: string
  frame: string
  /** innermost project component name */
  cmp: string
  /** outer → inner, max 6 */
  chain: string[]
  /** data-loupe-id of the first root element */
  root: string
  roots: string[]
  /** union of the root elements' boxes in frame px (render pass) */
  rect: Rect
  /** variant signature: hash of the root elements' tag + sorted classes + data-slot/variant attributes */
  sig: string
  /** shadcn data-slot of the first root, if any */
  slot?: string
  /** data-loupe-specimen value when the instance is (inside) a catalog specimen */
  specimen?: string
  /** first 80 chars of text content */
  text?: string
  /** the scanned source file of the component (relative to projectRoot), when known — tells apart two
   *  components that share a name (components/ui/button.tsx vs components/shared/primitives.tsx) */
  file?: string
}

export interface ComponentsIndex {
  version: 1
  components: ComponentEntry[]
}

export interface ComponentEntry {
  /** component name; two different components with one name get one entry each ("Button · ui/button") */
  name: string
  /** source files defining this component (relative to projectRoot); one file when it is known */
  files: string[]
  kind: "primitive" | "composite" | "specimen"
  /** visible instances (rendered, inside the frame) */
  instanceCount: number
  frameCount: number
  /** distinct signatures, most used first */
  variants: ComponentVariant[]
  /** the bare component name when `name` was disambiguated with its file */
  component?: string
  /** instances that were in the DOM but not visible (display:none responsive twins, below a cut) */
  hiddenCount?: number
  /** the instance boxes are about the frame size (providers, page shells): hidden on the board by default */
  pageSized?: boolean
}

export interface ComponentVariant {
  sig: string
  count: number
  /** the instance shown on the board for this variant, preferring the default theme/locale and desktop */
  exemplar: { frame: string; instance: string; rect: Rect }
  /** the same variant's exemplar in the other themes, keyed by theme id, when one exists */
  themed?: Record<string, { frame: string; instance: string; rect: Rect }>
  frames: string[]
  className?: string
  text?: string
}

// ── Tokens ───────────────────────────────────────────────────────────────────
export type TokenCategory = "color" | "shadow" | "radius" | "size" | "font" | "number" | "other"

export interface TokensFile {
  version: 1
  /** theme ids in config order */
  themes: string[]
  tokens: TokenEntry[]
}

export interface TokenEntry {
  /** "--brand-700" */
  name: string
  category: TokenCategory
  /** grouping for the panel: "brand-green", "sidebar", "shadcn", "tailwind" … */
  group: string
  /** per theme id: the declaration as written, its computed value, and where it came from */
  values: Record<string, { declared: string; resolved: string; selector: string }>
  /** other selectors that re-declare the token (component-scoped overrides) */
  scoped?: { selector: string; declared: string }[]
  /** number of var(--name) references across captured CSS */
  refs: number
  /** census elements whose computed values EQUAL this token's value (set by the audit) — tokens that
   *  share a value share this count, used or not: it is a value match, not usage */
  usage?: number
  /** census elements that actually paint from this token: a matching rule (or inline style) references
   *  it directly or through other tokens (set by the audit) */
  refElements?: number
  /** frames those elements are on */
  refFrames?: number
}

// ── Audit ────────────────────────────────────────────────────────────────────
export interface Occurrence {
  frame: string
  /** data-loupe-id */
  el: string
}

export interface AuditReport {
  version: 1
  generatedAt: string
  /** theme id used for "on-token" matching of each frame = the frame's own theme */
  summary: {
    frames: number
    elements: number
    distinctColors: number
    offTokenColors: number
    nearDuplicateClusters: number
    fontSizes: number
    typeStyles: number
    radii: number
    shadows: number
    spacingOffScale: number
    contrastFailures: number
    sourceFindings: number
  }
  colors: ColorUsage[]
  colorClusters: ColorCluster[]
  type: TypeUsage[]
  fontSizes: { px: number; count: number; frames: number }[]
  radii: ValueUsage[]
  shadows: ValueUsage[]
  spacing: ValueUsage[]
  contrast: ContrastIssue[]
  source: SourceAudit
  /** per frame issue counts, for badges on the board */
  perFrame: Record<string, { contrast: number; offToken: number }>
}

export interface ColorUsage {
  /** "#rrggbb" or "#rrggbbaa" */
  value: string
  /** [L 0..1, C, H degrees] */
  oklch: [number, number, number]
  count: number
  frames: number
  /** usage per property: color | bg | border | fill | stroke */
  props: Partial<Record<"color" | "bg" | "border" | "fill" | "stroke", number>>
  /** tokens resolving to this value in the theme of the frames it appears in */
  tokens: string[]
  samples: Occurrence[]
}

export interface ColorCluster {
  /** distinct values that are perceptually near-identical (ΔE OK < threshold) */
  values: string[]
  maxDelta: number
  tokens: string[]
  count: number
}

export interface TypeUsage {
  family: string
  size: number
  weight: number
  lineHeight: number | null
  letterSpacing: number
  count: number
  frames: number
  samples: Occurrence[]
}

export interface ValueUsage {
  value: string
  count: number
  frames: number
  samples: Occurrence[]
  /** for spacing: on the configured scale; for radius/shadow: equals a token */
  onScale?: boolean
  tokens?: string[]
}

export interface ContrastIssue {
  frame: string
  el: string
  fg: string
  bg: string
  ratio: number
  /** font size px / weight */
  size: number
  weight: number
  /** 4.5 or 3 (large text) */
  required: number
  text: string
}

export type SourceRule =
  | "hex-literal"
  | "rgb-literal"
  | "hsl-literal"
  | "oklch-literal"
  | "arbitrary-color"
  | "arbitrary-text-size"
  | "arbitrary-radius"
  | "arbitrary-spacing"
  | "arbitrary-other"
  | "inline-style"
  | "important"

export interface SourceAudit {
  files: number
  byRule: Partial<Record<SourceRule, number>>
  topFiles: { file: string; count: number; byRule: Partial<Record<SourceRule, number>> }[]
  /** capped at 2000, most relevant rules first */
  findings: SourceFinding[]
}

export interface SourceFinding {
  rule: SourceRule
  file: string
  line: number
  text: string
}

// ─────────────────────────────────────────────────────────────────────────────
// Board document — persisted to ResolvedConfig.boardFile (committed to the project repo)
// ─────────────────────────────────────────────────────────────────────────────

export interface BoardDoc {
  version: 1
  /** user-moved node positions, keyed by node id (see the node id rules in the app) */
  positions: Record<string, { x: number; y: number }>
  notes: Note[]
  comments: CommentThread[]
  tokenSets: TokenSet[]
  /** null = the captured tokens */
  activeTokenSet: string | null
  proposals: Proposal[]
  /** last camera per page, restored on load */
  cameras?: Record<string, Camera>
  /** Live components page: the variant choices everyone sees (additive, live). */
  live?: LiveBoardState
  /** options to choose from, one group per question (the Choose page) */
  picks?: PickGroup[]
  /** state of work per target id or "proposal:<id>"; not listed = not started */
  work?: Record<string, WorkEntry>
}

export type WorkState = "progress" | "waiting" | "approved"

export interface WorkEntry {
  state: WorkState
  at: string
  by?: string
}

/** Several whole designs of one screen, one of which is chosen on the board. */
export interface PickGroup {
  id: string
  title: string
  /** what is asked, one line */
  question?: string
  /** target id of the screen it is about */
  screen?: string
  options: PickOption[]
  /** set by every choice: the version the agent acknowledges and finishes */
  choice?: { at: string; by: string }
  /** the network the choice came in on (stamped by the server) */
  via?: NetworkVia
  agentAck?: { version: string; at: string; by: string }
  agentDone?: { version: string; at: string; by: string; text?: string }
  author?: string
  createdAt: string
  updatedAt: string
}

export interface PickOption {
  id: string
  /** A, B, C */
  label: string
  title?: string
  /** what is shown, widest first: captured frame ids or "proposal:<id>" */
  frames: string[]
  verdict?: "yes" | "no"
  /** what the person wrote about it */
  words?: string
}

/** Shared choices on the live components page (board.json `live`). */
export interface LiveBoardState {
  /** board-wide design alternatives: component → alternative ("Apply to all live frames") */
  alts: Record<string, string>
  /** per live frame slot (the story the slot was laid out for): what it shows instead */
  frames: Record<string, LiveFrameChoice>
}

export interface LiveFrameChoice {
  /** a sibling story shown in this slot */
  story?: string
  /** alternatives for this frame only (over the board-wide ones) */
  alts?: Record<string, string>
  /** story args set from the Design panel */
  args?: Record<string, LiveArgValue>
}

export type LiveArgValue = string | number | boolean | null

export const EMPTY_BOARD: BoardDoc = {
  version: 1,
  positions: {},
  notes: [],
  comments: [],
  tokenSets: [],
  activeTokenSet: null,
  proposals: [],
  cameras: {},
}

export interface Camera {
  x: number
  y: number
  zoom: number
}

export type NoteColor = "yellow" | "pink" | "green" | "blue" | "purple" | "gray"

export interface Note {
  id: string
  page: string
  x: number
  y: number
  w: number
  h: number
  text: string
  color: NoteColor
  author?: string
  /** the author's identity colour when the note was created (collab; avatars fall back to a name hash) */
  authorColor?: string
  /** written by the agent (`design-board note add`) */
  agent?: boolean
  /** the network the text came in on (stamped by the server; see NetworkVia) */
  via?: NetworkVia
  /** who the note is assigned to: the agent's name after an @mention; null = explicitly unassigned
   *  (absent = derive from mentions in the text). See src/shared/inbox.ts. */
  assignee?: string | null
  /** the agent acknowledged this text version (`version` = updatedAt at the time): "Claude is working on it" */
  agentAck?: { version: string; at: string; by: string }
  /** the agent finished this text version, optionally with a short reply shown on the note */
  agentDone?: { version: string; at: string; by: string; text?: string }
  createdAt: string
  /** content changes only (text, colour) — the agent fields above do not bump it */
  updatedAt: string
}

export type CommentAnchor =
  | { kind: "canvas"; x: number; y: number }
  /** frame-local px; `el` pins the thread to an element of the frame */
  | { kind: "frame"; node: string; frame: string; x: number; y: number; el?: string }

export interface CommentThread {
  id: string
  page: string
  anchor: CommentAnchor
  resolved: boolean
  messages: CommentMessage[]
  createdAt: string
  /** who the thread is assigned to: the agent's name once a message @mentions it; null = explicitly
   *  unassigned (absent = derive from mentions). See src/shared/inbox.ts. */
  assignee?: string | null
  /** the agent acknowledged the request ending at message `message`: the board shows
   *  "Claude is working on it" until the agent replies */
  agentAck?: { message: string; at: string; by: string }
}

export interface CommentMessage {
  id: string
  author: string
  text: string
  createdAt: string
  /** the author's identity colour when posted (collab) */
  authorColor?: string
  /** written by the agent */
  agent?: boolean
  /** the network the message came in on (stamped by the server; see NetworkVia) */
  via?: NetworkVia
}

/**
 * Where a request came from, as the server saw it: "local" = this Mac (the browser on the Mac running
 * the board, the CLI, the agent), "wifi" / "tailscale" = a teammate on a shared network, "other" =
 * anything else (--host). Stamped by the server on new comment messages and note text; a client's own
 * value is never trusted. The agent treats non-local requests as someone else's (docs/COLLAB.md §7).
 */
export type NetworkVia = "local" | "wifi" | "tailscale" | "other"

export interface TokenSet {
  id: string
  name: string
  description?: string
  /** theme id → token name → CSS value. Only changed tokens are listed. */
  overrides: Record<string, Record<string, string>>
  /** Tokens added by the set (not in the capture), declared in every theme listed. */
  added?: Record<string, Record<string, string>>
  /** The set has its own section on a screens page: a copy of the section `section` (title) of `page`
   *  whose frames render with this set ("Duplicate as Experiment N" in the Tweak panel). Additive (tweak). */
  mirror?: { page: string; section: string }
  /** Tweak panel state, per theme: tokens set by hand (a role's derived shades leave them alone) and the
   *  values of roles switched off (put back when switched on again; not part of the CSS). Additive (tweak). */
  tweak?: { pinned?: Record<string, string[]>; parked?: Record<string, Record<string, string>> }
  createdAt: string
  updatedAt: string
}

export interface Proposal {
  id: string
  /** frame id it was forked from */
  source: string
  title: string
  /** file name inside proposalsDir: "<id>.html" */
  file: string
  notes?: string
  /** who forked it (identity name; the agent's name for `design-board proposal create`) */
  author?: string
  /** who saved the file last */
  updatedBy?: string
  createdAt: string
  updatedAt: string
  /** drawn on the board, not forked from a screen: the widths it is shown at, widest first */
  sizes?: DrawnSize[]
  /** name of the brand whose values it starts from */
  brand?: string
}

// ─────────────────────────────────────────────────────────────────────────────
// HTTP API (src/server) — all JSON unless stated
//
//   GET    /__loupe/api/state              → StateResponse (bootstrap)
//   GET    /__loupe/data/<path>             → static file from outDir
//   GET    /__loupe/proposals/<file>        → static file from proposalsDir
//   GET    /__loupe/api/board               → BoardResponse (ETag/If-None-Match)
//   PUT    /__loupe/api/board               ← BoardDoc, If-Match: rev → { ok: true, rev } | 409 BoardResponse & { error }
//   Writes need Content-Type application/json (text/html for proposals) and, when sent, a same-origin
//   Origin; every request needs a local Host (DNS rebinding) — LOUPE_ALLOWED_HOSTS adds names. With a
//   password (collab) every request needs a session instead, and the host check is off.
//   POST   /__loupe/api/proposals           ← NewProposalRequest  → ProposalCreated (file written AND registered in board.json — collab)
//   PUT    /__loupe/api/proposals/<id>      ← text/html, If-Match → { ok: true, etag } | 409 ProposalConflict
//   DELETE /__loupe/api/proposals/<id>                             → { ok: true }
//   POST   /__loupe/api/render              ← RenderRequest       → image/png (cached in outDir/renders)
//   GET    /__loupe/api/export/tokens?set=<id>&format=css|json|dtcg → text
//   GET    /__loupe/api/changes?from=<frame>&to=<frame>            → FrameDiff (what changed, in words)
//   POST   /__loupe/api/versions/<version id>/current              → { frame } (made current; the one it replaces stays a version)
//   GET    /__loupe/api/selection[?picture=<n>]                    → SelectionResponse | image/png of item n
//   POST   /__loupe/api/drawings ← NewDrawingRequest               → { proposal, rev, warnings }
//   PUT    /__loupe/api/drawings/<proposal id> ← NewDrawingRequest → the same + { kept } (drawn anew; `kept` = the versions of
//                                             what stood there) | 409 when somebody else, or anybody meanwhile, changed it (unless force)
//   POST   /__loupe/api/drawings/<proposal id>/settle              → { proposal, kept } (pictures of what was changed by hand)
//   POST   /__loupe/api/drawings/<proposal id>/copy ← { title? }   → the same
//   POST   /__loupe/api/references ← { url, widths?, title?, beside? } → { group, frames }
//   PATCH  /__loupe/api/references/<group> ← { beside: string|null } · DELETE takes it off the board
//   POST   /__loupe/api/work ← { screen, state: WorkState|"todo" } → { work, rev }
//   POST   /__loupe/api/picks ← NewPickRequest                     → { pick, rev }
//   DELETE /__loupe/api/picks/<id>                                 → { ok: true, rev }
//   POST   /__loupe/api/picks/<id>/choose ← { option, verdict, words? } → { pick, rev }
//   POST   /__loupe/api/picks/<id>/ack | done ← { text? }          → { pick, rev }
//   DELETE /__loupe/api/versions/<version id>                      → { ok: true }
//   Collaboration routes (sign-in, WebSocket, inbox, server-side mutations): see the "Collaboration"
//   section at the end of this file and docs/COLLAB.md.
// ─────────────────────────────────────────────────────────────────────────────

export interface StateResponse {
  project: { name: string; baseURL: string; projectRoot: string }
  manifest: Manifest | null
  tokens: TokensFile | null
  audit: AuditReport | null
  components: ComponentsIndex | null
  board: BoardDoc
  /** revision of board.json (hash of the file, "0" when missing): send it back as If-Match on PUT /api/board */
  boardRev?: string
  /** collaboration capabilities of this server (absent on servers without collab: the board then polls) */
  collab?: CollabServerInfo
  /** live components (config `live`): absent when the project has no workbench */
  live?: LiveServerInfo
  /** frames kept besides the last capture: earlier versions */
  extras?: ExtrasFile | null
}

// ─────────────────────────────────────────────────────────────────────────────
// Live components — the workbench (Storybook) proxied under the board's origin (ARCHITECTURE.md, "Live components")
//
//   GET    /__loupe/live/<path>               → the workbench (GET/HEAD only), e.g. iframe.html?id=…
//   GET    /<storybook module paths>          → the workbench's absolute module URLs (/@vite/client,
//                                               /node_modules/…, /design-system/…) for live frames
//   WS     /  (vite-hmr) · /storybook-server-channel → relayed (client → server messages filtered)
//   GET    /__loupe/api/live/index            → LiveIndex
//   POST   /__loupe/api/live/thumbs           ← { items: LiveThumbRequest[] } → { version, results }
// ─────────────────────────────────────────────────────────────────────────────

export const LIVE_URL = "/__loupe/live/"

export interface LiveServerInfo {
  page: PageSpec
  /** insert the page after this page id (else after the first components page) */
  after?: string
  /** the proxied workbench root, LIVE_URL */
  base: string
  themes: Record<string, string>
  locales: Record<string, string>
  viewports: Record<string, { width: number; height: number }>
}

export interface LiveStory {
  /** Storybook story id, e.g. "components-planner-plannedcard--lunch" */
  id: string
  /** "Components/Planner/PlannedCard" */
  title: string
  /** "Lunch" */
  name: string
  importPath?: string
  /** the viewport the story pins (`globals.viewport`), null = any width */
  viewport: string | null
  /** Storybook layout parameter: centered | padded | fullscreen */
  layout: string | null
}

/** How a live frame shows its story: c = the content box, v = the viewport (overlays), f = the full page. */
export type LiveFit = "c" | "v" | "f"

/** A measured story: the node is w × h; the iframe is vw × vh, shifted by (-x, -y). */
export interface LiveSize {
  w: number
  h: number
  x: number
  y: number
  vw: number
  vh: number
  fit: LiveFit
}

export interface LiveIndex {
  /** changes whenever the workbench's code changes (thumbnails re-render) */
  version: string
  stories: LiveStory[]
  /** "<story>|<viewport>|<locale>" → measured size */
  sizes: Record<string, LiveSize>
  /** the workbench could not be reached */
  error?: string
}

export interface LiveThumbRequest {
  story: string
  viewport: string
  theme: string
  locale: string
  alts?: Record<string, string>
  args?: Record<string, LiveArgValue>
}

export type LiveThumbResult =
  | { state: "ready"; url: string; small: string; size: LiveSize; scale: number }
  | { state: "pending" }
  | { state: "error"; message: string }

export interface LiveThumbsResponse {
  version: string
  results: LiveThumbResult[]
}

/** GET /api/board (ETag = rev, If-None-Match → 304) — open boards poll it to pick up other people's changes.
 *  PUT /api/board with `If-Match: <rev>` answers { ok, rev }, or 409 with this shape when board.json moved on. */
export interface BoardResponse {
  board: BoardDoc
  rev: string
}

export interface RenderRequest {
  /** exactly one of frame / proposal */
  frame?: string
  proposal?: string
  /** CSS appended to the frame (token overrides) */
  css?: string
  /** output width in px (scales the frame), default = frame width */
  width?: number
  /** lay the document out at this width (one width of a drawing), default = the source frame's */
  at?: number
}

// ─────────────────────────────────────────────────────────────────────────────
// Collaboration — sign-in, the push channel, presence, the agent inbox, server-side mutations.
// Design and semantics: docs/COLLAB.md. Additive: older boards and clients keep working.
//
//   GET    /__loupe/login                   → login page (HTML; no session needed)
//   POST   /__loupe/login                   ← form: password, next → 303 + Set-Cookie | 401 / 429 page
//   POST   /__loupe/logout                  → 204, cookie cleared
//   GET    /__loupe/api/session             → SessionInfo
//   GET    /__loupe/ws                      WebSocket: ClientMsg ↑ / ServerMsg ↓ (JSON text frames)
//   GET    /__loupe/api/inbox               → InboxResponse
//   POST   /__loupe/api/comments            ← NewThreadRequest     → { thread, rev }
//   POST   /__loupe/api/comments/<id>/messages ← NewMessageRequest → { thread, message, rev }
//   POST   /__loupe/api/comments/<id>/resolve  ← { resolved? }     → { thread, rev }
//   POST   /__loupe/api/comments/<id>/ack      ← { message? }      → { thread, rev }
//   POST   /__loupe/api/comments/<id>/assign   ← { assignee }      → { thread, rev }
//   POST   /__loupe/api/notes               ← NewNoteRequest       → { note, rev }
//   POST   /__loupe/api/notes/<id>/ack                             → { note, rev }
//   POST   /__loupe/api/notes/<id>/done     ← { text? }            → { note, rev }
//   POST   /__loupe/api/token-sets          ← NewTokenSetRequest   → { set, rev }
//   PATCH  /__loupe/api/token-sets/<id>     ← PatchTokenSetRequest → { set, rev }
//   POST   /__loupe/api/proposals           ← NewProposalRequest   → ProposalCreated (CHANGED: registers in board.json)
//   GET    /__loupe/api/proposals                                  → { proposals: ProposalFileInfo[] }
//   GET    /__loupe/api/proposals/<id>                             → text/html, ETag
//   PUT    /__loupe/api/proposals/<id>[?touch=1[&author=<name>]] ← text/html, If-Match → { ok, etag, rev? } | 409 ProposalConflict
//   PATCH  /__loupe/api/proposals/<id>      ← { title?, notes?: string | null, author? } → { proposal, rev }
//   DELETE /__loupe/api/proposals/<id>                             → { ok: true } (broadcasts proposal etag null)
//
// Request headers: X-Loupe-Password (CLI auth; a non-ASCII password goes as its UTF-8 bytes, i.e.
// Buffer.from(pw).toString("latin1")), X-Loupe-Client (the writer's connection id, echoed as `by` in
// broadcasts), X-Loupe-Internal (the server's own render browser). A request without Origin and without
// a session cookie is a CLI request: its writes default to the agent's name when they name no author.
// ─────────────────────────────────────────────────────────────────────────────

export const WS_URL = "/__loupe/ws"
export const LOGIN_URL = "/__loupe/login"
export const LOGOUT_URL = "/__loupe/logout"
/** Version of the WebSocket protocol (hello / welcome `v`). */
export const COLLAB_PROTOCOL = 1
/** Request header names (lowercase, as Node exposes them). */
export const HEADERS = {
  password: "x-loupe-password",
  client: "x-loupe-client",
  internal: "x-loupe-internal",
} as const
/** The agent participant unless the server is told otherwise (LOUPE_AGENT_NAME). */
export const DEFAULT_AGENT = { name: "Claude", color: "#d97757" } as const

/** What the server tells the board about collaboration (StateResponse.collab). */
export interface CollabServerInfo {
  /** a password protects this board: show "Sign out" */
  auth: boolean
  /** WebSocket path, null when the server has no push channel (then the board polls) */
  ws: string | null
  /** the agent's display name ("@Claude") and avatar colour */
  agent: { name: string; color: string }
  /** random per server process: a different value after a reconnect means the server restarted */
  instance: string
}

/** GET /api/session */
export interface SessionInfo {
  auth: boolean
  /** how this request authenticated: "open" = no password configured */
  via: "open" | "cookie" | "password" | "internal"
  agent: { name: string; color: string }
}

// ── presence ────────────────────────────────────────────────────────────────

export type PeerKind = "board" | "agent"

/** Same shape as the board app's ViewFilters. */
export interface PresenceFilters {
  themes: string[]
  viewports: string[]
  locale: string
}

/** What someone is editing right now ("Mira is editing"). */
export type EditingRef =
  | { kind: "proposal"; id: string }
  | { kind: "tokenSet"; id: string }
  | { kind: "note"; id: string }
  | { kind: "thread"; id: string }

/** Everything a peer shares about their view. Sent as partial patches; receivers merge. */
export interface PresenceState {
  page: string | null
  view: "canvas" | "compare"
  /** main canvas transform (screen = world × zoom + x/y) */
  camera: Camera | null
  /** canvas size in screen px (a follower fits the same world rect) */
  size: { w: number; h: number } | null
  filters: PresenceFilters | null
  /** selected node ids on `page` (at most 50) */
  selection: string[]
  entered: string | null
  /** active token set (null = captured tokens) */
  activeSet: string | null
  /** Compare view panes (token set per pane), null when not comparing */
  compare: { panes: (string | null)[] } | null
  editing: EditingRef | null
  /** connection id of the peer this one follows */
  following: string | null
  /** asks everyone to follow */
  presenting: boolean
  /** no input for 60 s, or the tab is hidden */
  idle: boolean
  /** what is selected, resolved to frames and elements: `design-board selection` reads it */
  picked: Picked[]
}

/** One selected thing. */
export interface Picked {
  node: string
  /** what the board calls it */
  label: string
  kind: "element" | "frame" | "clip" | "other"
  frame?: string
  proposal?: string
  /** width of a drawing */
  at?: number
  /** data-loupe-id */
  el?: string
  rect?: Rect
}

/** GET /api/selection */
export interface SelectionItem extends Picked {
  tag?: string
  text?: string
  html?: string
  /** computed styles of the element, without the ones every element has */
  styles?: Record<string, string>
  source: {
    screen?: string
    /** address of the page it was captured from */
    url?: string
    capturedAt?: string
    /** absolute path of the editable document */
    file?: string
    component?: string
    note?: string
  }
  link: string
}

export interface SelectionResponse {
  by: string | null
  page: string | null
  /** the person is away or the tab is hidden */
  idle: boolean
  items: SelectionItem[]
}

export const EMPTY_PRESENCE: PresenceState = {
  page: null,
  view: "canvas",
  camera: null,
  size: null,
  filters: null,
  selection: [],
  entered: null,
  activeSet: null,
  compare: null,
  editing: null,
  following: null,
  presenting: false,
  idle: false,
  picked: [],
}

/** One connected tab (or agent watch). */
export interface Peer {
  /** connection id: the tab's clientId, made unique by the server ("…~2") */
  id: string
  /** stable per browser (identity); "agent:<name>" for the agent */
  personId: string
  name: string
  color: string
  kind: PeerKind
  state: PresenceState
  /** ISO: connected / last presence or input activity */
  since: string
  active: string
}

export type DataFile = "manifest" | "tokens" | "audit" | "components" | "extras"

/** Client → server. */
export type ClientMsg =
  | {
      t: "hello"
      v: number
      clientId: string
      personId: string
      name: string
      color: string
      kind: PeerKind
      /** the board rev this client has (null before the board loaded) */
      rev?: string | null
      /** random per page load (not per tab session): a reconnect of the same page takes over its old,
       *  not yet dropped socket instead of appearing twice */
      nonce?: string
      state?: Partial<PresenceState>
    }
  | { t: "presence"; state: Partial<PresenceState> }
  /** world px on `page`; x/y null = the pointer left the canvas */
  | { t: "cursor"; page: string | null; x: number | null; y: number | null }
  | { t: "identity"; name: string; color: string }
  | { t: "ping"; at: number }

/** Server → client. */
export type ServerMsg =
  | { t: "welcome"; v: number; you: string; peers: Peer[]; rev: string; instance: string; agent: { name: string; color: string } }
  | { t: "join"; peer: Peer }
  | { t: "leave"; id: string }
  | { t: "presence"; id: string; state: Partial<PresenceState> }
  | { t: "identity"; id: string; name: string; color: string }
  | { t: "cursor"; id: string; page: string | null; x: number | null; y: number | null }
  /** board.json changed; `by` = the writer's connection id (X-Loupe-Client), null when unknown */
  /** src: "put" = a board saved its whole doc (PUT /api/board — the writer already has this rev);
   *  "mutation" = a server-side change (agent, CLI, proposal create / save / delete) — the writer's
   *  own board still has to fetch it; absent = written outside the server (git pull, hand edit) */
  | { t: "board"; rev: string; by: string | null; src?: "put" | "mutation" }
  /** a proposal file changed; etag null = deleted */
  | { t: "proposal"; id: string; etag: string | null; by: string | null }
  /** a capture rewrote these data files */
  | { t: "data"; what: DataFile[] }
  /** the live workbench's code changed: cached live thumbnails are stale (additive, live) */
  | { t: "live"; version: string }
  | { t: "pong"; at: number }
  | { t: "error"; code: string; message: string }

// ── agent inbox ─────────────────────────────────────────────────────────────

/** One open request for the agent. `key` changes with every new human message (or note edit). */
export interface InboxRequest {
  /** "thread:<id>@<last human message id>" | "note:<id>@<note.updatedAt>" | "pick:<id>@<choice.at>" */
  key: string
  kind: "thread" | "note" | "pick"
  id: string
  page: string
  /** open = not acknowledged yet; working = the agent acknowledged this version */
  status: "open" | "working"
  /** the unanswered human message(s) of a thread, or the note text */
  text: string
  author: string
  at: string
  thread?: { anchor: CommentAnchor; messages: CommentMessage[]; resolved: boolean }
  note?: { x: number; y: number; w: number; h: number; color: NoteColor }
  /** a choice made on the Choose page */
  pick?: { title: string; screen?: string; chosen: PickOption | null; notChosen: PickOption[]; open: PickOption[] }
  /** frame context for frame-anchored threads (filled by the server) */
  frame?: {
    id: string
    title: string
    /** the captured app URL ("/bg/planner") */
    url: string
    el?: string
    /** "button · Button · “Save”" from the census */
    element?: string
  }
  /** board deep link, relative: "/#page=<page>&node=<node>&thread=<id>" */
  link: string
  /** where the request came from: "local" only when every pending message / the note text came from
   *  this Mac (absent on items from before the stamp: treat as unknown) */
  via?: NetworkVia
}

export interface InboxResponse {
  agent: string
  rev: string
  requests: InboxRequest[]
}

export interface NewDrawingRequest extends AuthorFields {
  title?: string
  html: string
  css?: string
  brand?: { name: string; css: string }
  widths?: number[]
  notes?: string
  /** draw anew over changes made by hand */
  force?: boolean
}

export interface NewPickRequest extends AuthorFields {
  title: string
  question?: string
  screen?: string
  options: { title?: string; frames: string[] }[]
}

export type AgentStatus = "none" | "open" | "working" | "answered"

// ── server-side mutations ───────────────────────────────────────────────────

/** Fields every mutation body may carry. Without `author` the server uses the agent name for
 *  password-header (CLI) requests; `agent: true` marks the written item as the agent's. */
export interface AuthorFields {
  author?: string
  authorColor?: string
  agent?: boolean
}

export interface NewThreadRequest extends AuthorFields {
  text: string
  /** a full anchor … */
  anchor?: CommentAnchor
  /** … or a frame anchor: frame id (+ element, frame-local x/y; defaults: inside the element's box, else 24,24) */
  frame?: string
  el?: string
  x?: number
  y?: number
  /** required for canvas anchors; defaults to the frame's page */
  page?: string
}

export interface NewMessageRequest extends AuthorFields {
  text: string
}

export interface NewNoteRequest extends AuthorFields {
  page: string
  text: string
  x?: number
  y?: number
  w?: number
  h?: number
  color?: NoteColor
  /** place next to this note or canvas-anchored thread */
  near?: string
}

export interface NewTokenSetRequest {
  name: string
  /** copy the overrides of this set */
  from?: string | null
  description?: string
}

/** One token value change; `theme: "*"` = every theme; value null = remove the override. */
export interface TokenChange {
  theme: string
  name: string
  value: string | null
}

export interface PatchTokenSetRequest {
  changes?: TokenChange[]
  name?: string
  description?: string | null
}

export interface NewProposalRequest {
  /** frame id to fork */
  source: string
  title?: string
  notes?: string
  author?: string
  /** start from this HTML instead of the frozen frame (sanitized like every proposal save) */
  html?: string
}

export interface ProposalCreated {
  proposal: Proposal
  /** board.json revision after the proposal was registered */
  rev: string
  /** the new file's etag */
  etag: string
}

/** ETags are content hashes. In JSON they are bare ("3f2a…"); in headers quoted (ETag: "3f2a…", If-Match: "3f2a…"). */
export interface ProposalFileInfo {
  id: string
  etag: string
  size: number
  mtime: string
}

/** 409 body of PUT /api/proposals/<id> when If-Match is stale. */
export interface ProposalConflict {
  error: string
  /** the file's current etag */
  etag: string
  /** who saved it last (board.json updatedBy), when known */
  by?: string
  updatedAt?: string
}

export interface MutationResult {
  rev: string
}

// ─────────────────────────────────────────────────────────────────────────────
// Sharing (docs/COLLAB.md §1) — `design-board serve` always listens on loopback; a share also
// listens on one network's address(es) on the same port. Open access: whoever reaches a shared URL
// can edit (a password stays optional). Only this Mac may turn shares on or off.
//
//   GET  /__loupe/api/share                               → ShareStatus
//   POST /__loupe/api/share  ← ShareRequest (this Mac only) → ShareStatus | 403
// The Vite dev server has no sharing (404).
// ─────────────────────────────────────────────────────────────────────────────

export const SHARE_API = "/__loupe/api/share"

/** "wifi": the Mac's private LAN address(es); "tailscale": its 100.64.0.0/10 tailnet address. */
export type ShareKind = "wifi" | "tailscale"
export const SHARE_KINDS: ShareKind[] = ["wifi", "tailscale"]

export interface ShareUrl {
  url: string
  /** "en0", "MagicDNS", "IP", "Bonjour" */
  label: string
  /** shorter text to show instead of the URL (the MagicDNS short name "my-mac:4400");
   *  copying still copies `url` */
  display?: string
}

export interface ShareChannel {
  kind: ShareKind
  /** the server listens on this network now */
  enabled: boolean
  /** the network has an address to listen on (Wi-Fi connected, Tailscale running) */
  available: boolean
  /** the addresses teammates open (the first is the one to share); listed even while off */
  urls: ShareUrl[]
  /** why it is unavailable: "Tailscale is not installed", "Tailscale is stopped", "No Wi-Fi / LAN address" */
  note?: string
  /** listening failed (address in use …) */
  error?: string
  /** Wi-Fi: the network shared (while on) or the one this Mac is on — "192.168.0.0/22" */
  network?: string
  /** the share turned itself off and why (Wi-Fi: the Mac joined another network) */
  stopped?: string
}

export interface ShareConnection {
  /** connection id (one per tab) */
  id: string
  personId: string
  name: string
  color: string
  kind: PeerKind
  /** the network the tab came in on */
  via: NetworkVia
  idle: boolean
}

export interface ShareStatus {
  /** the loopback URL ("http://localhost:4400/") */
  local: string
  /** the asking browser is on this Mac: it may turn shares on or off */
  canManage: boolean
  /** the network the asking browser came in on ("local" = this Mac): labels connections relative to
   *  the viewer ("this Mac" vs "host") */
  viewer: NetworkVia
  /** bound to every interface (--host): shares are always on and cannot be toggled */
  everywhere: boolean
  /** a password protects the board (optional; open access otherwise) */
  auth: boolean
  wifi: ShareChannel
  tailscale: ShareChannel
  /** open tabs (browsers and the agent), with the network each came in on */
  connections: ShareConnection[]
}

/** POST /api/share: turn networks on (true) or off (false); omitted ones stay as they are. */
export type ShareRequest = Partial<Record<ShareKind, boolean>>
