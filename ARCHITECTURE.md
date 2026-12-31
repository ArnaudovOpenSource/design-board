# Design Board — architecture

Design Board turns a running web app into a Figma-like board: every screen (per state × viewport × theme ×
locale), every component variant found on those screens, every design token, and an audit of where the
design language drifts — on one pannable, zoomable canvas where people comment, try new token values
live across the whole app, and fork screens into editable proposals.

It is a separate, reusable tool. A project opts in with one config file (`design-board.config.mjs`) and adds
nothing to its dependencies.

```
 project app (dev server)                         Design Board
 ───────────────────────            ─────────────────────────────────────────────
                                    design-board capture
  /planner, /discover …  ──────►   Playwright: login → navigate → run state steps
                                      → freeze DOM (script-free HTML, assets deduped)
                                      → live screenshot (fidelity reference)
                                      → render pass on the frozen frame: thumbnails,
                                        instance rects, census, fidelity score
                                    → tokens.json, components.json, references, audit.json
                                    outDir (.loupe/) ─────────────────────────────┐
                                                                                  ▼
                                    design-board serve  (http: board app + data + API) ──► browser
                                    board.json + proposals/  ◄── comments, notes, token sets,
                                    (committed in the project)    positions, edited proposals
```

All contracts are in `src/shared/types.ts` (capture output, board document, API) and
`src/app/store/contract.ts` (board app store + canvas nodes). Read them first.

## Repo layout

| Path | What |
|---|---|
| `src/shared/types.ts`, `src/shared/ids.ts` | contracts, ids |
| `src/shared/color.ts` | isomorphic color math (culori) |
| `bin/design-board.mjs`, `src/cli/*` | CLI (capture, serve, audit, tokens, references, gc), config loading |
| `src/capture/index.ts`, `browser.ts`, `inpage/*.js` (freeze, settle, scroll, restore, measure, census), `resources.ts`, `render.ts`, `static-server.ts`, `fsutil.ts`, `components-index.ts`, `components-scan.ts` | capture engine |
| `src/capture/tokens.ts`, `references.ts`, `src/audit/*` | analysis |
| `src/server/index.ts`, `api.ts`, `vite-plugin.ts` | http server + dev plugin |
| `src/server/render-service.ts`, `export.ts` | token-set re-renders, token export |
| `src/app/{main,App}.tsx`, `styles.css`, `store/index.ts`, `store/slices/{data,view,ui}.ts`, `canvas/*` (except files below), `pages/screens.ts`, `panels/{LeftPanel,Toolbar,RightPanel}.tsx`, `lib/api.ts` | board app core |
| `store/slices/{inspect,tokens,proposals}.ts`, `lib/inspect.ts`, `lib/css-index.ts`, `lib/overrides.ts`, `lib/dom-edit.ts`, `canvas/ElementOverlay.tsx`, `pages/proposals.ts`, `panels/{DesignPanel,TokensPanel}.tsx` | inspect, tokens, proposals |
| `store/slices/annotate.ts`, `canvas/{NoteNode,CommentLayer}.tsx`, `pages/{overview,foundations,components,audit,references}.ts`, `pages/registry.ts`, `pages/native/*`, `panels/{AuditPanel,CommentsPanel}.tsx` | annotation + generated pages |
| `fixtures/demo.config.mjs`, `scripts/make-demo-data.ts`, `scripts/check-demo-data.ts` | demo data root ("Taskly", 48 frames) for building the board without a live app; `check-demo-data` validates any data root against the contracts |
| `src/server/{auth,login-page,hub,board-store,agent-api,watch,lan,share}.ts`, `src/app/share/*`, `src/cli/serve-command.ts` (and the rest of `src/server/**` for collab changes) | sign-in, push channel, server-side mutations, serve flags |
| `src/app/collab/*`, `store/slices/collab.ts`; collab changes in `store/slices/{data,proposals}.ts` | identity, presence, follow / present, push-driven sync, proposal conflicts |
| `src/cli/{agent-commands,client}.ts`, `src/app/panels/comments/*`, `panels/CommentsPanel.tsx`, `canvas/{CommentLayer,NoteNode}.tsx`, `store/slices/annotate.ts` | the agent as a participant: inbox CLI, @mentions, assignee / status UI |
| `src/app/compare/*`, `store/slices/compare.ts`; pane support in `canvas/{Canvas,nodes,LiveFrame,live}.tsx` | the Compare view |
| `src/shared/{inbox,token-sets}.ts`, `docs/COLLAB.md` | collab rules shared by server, CLI and app |

## Capture (src/capture)

`design-board capture [--config f] [--only glob,glob] [--viewports a,b] [--themes a,b] [--locales a,b] [--concurrency n] [--no-render] [--no-audit]`

1. **Config** (`src/cli/config.ts`): import the `.mjs`, resolve paths (relative to the config dir),
   apply defaults, load `envFiles` into `env` (never print values), `LOUPE_BASE_URL` overrides baseURL.
2. **Sessions**: per (session, locale) run `login` once in a fresh context, save storage state to
   `outDir/.sessions/<session>-<locale>.json`, reuse for every page of that session.
3. **Jobs**: targets × states × viewports × themes × locales (target/state lists narrow the defaults).
   A worker pool (`concurrency`) runs jobs; one browser, one context per job (theme localStorage +
   cookies via `addInitScript`/`addCookies`, `colorScheme` emulated, `reducedMotion` from
   `defaults.reducedMotion`, default `"no-preference"` — frames show the UI people normally see).
   Warm the dev server first (one sequential visit per target path) — first compiles are slow.
4. **Navigate + settle**: goto, network idle, `document.fonts.ready`, images decoded, two animation
   frames, `waitFor`, `settleMs`. Run `prepare`, then the state's `run`, settle again. `inpage/shape.js`
   decides the frame shape first: a document that scrolls makes a full-page frame — unless a painted
   `position: fixed` box covers ≥ 85 % of the viewport on top (a sheet + scrim that does not lock the
   body): then a viewport frame (stretched over a tall frame it would show a state the app never
   shows). Full-page pages are scrolled through to the bottom and back (lazy content, reveals).
5. **Live screenshots** → `originals/<id>.png` (viewport, scroll 0; written atomically) plus up to 3
   more at `k · 0.9 · viewport` (kept in memory for the multi-offset fidelity).
6. **Freeze** (in-page, one `page.evaluate`): assign `data-loupe-id`s; read React fibers
   (`__reactFiber$…` keys, dev build) to find the owning project components (names from
   `scanComponents`) and mark instance roots (`data-loupe-inst/cmp/chain`); persist form state into
   attributes; canvases → `<img src=dataURL>`; record scroll offsets (`data-loupe-scroll`); `img`
   `currentSrc` → `src` (drop srcset/sizes/loading); drop scripts, `on*` handlers, preload/prefetch,
   `hide` selectors and telemetry/dev leftovers (`sentry-trace`/`baggage`/CSRF meta, Next's route
   announcer and dev-overlay fonts); serialize `adoptedStyleSheets` and CSSOM-only `<style>` rules into
   text; open shadow roots become declarative shadow DOM (with a warning). Component attribution uses
   React's **owner chain** (`_debugOwner`, Server Components included as `{ name, env: "Server" }`
   infos) when the build has it: content a Server Component passes as children belongs to it, not to
   the client provider it sits in (`data-loupe-own` marks owner changes); instance roots carry
   `data-loupe-file` (two components may share a name). Frame shape: full page / viewport (above), or —
   when the body does not scroll — the main inner scroller (an overlay that scrolls, at its top) is
   expanded: the frame grows by its hidden height (`fullPage: "inner"`, `scroller` force it).
   Viewport-tall sticky/fixed rails are stretched to the frame height (`defaults.stretchRails`). A
   frame cut at `maxFrameHeight` (default 12000) gets a warning and `documentHeight`. Returns the HTML +
   the list of resource URLs + instance records + the shape.
7. **Resources** (`resources.ts`): fetch every stylesheet (and `@import`s) — from the page's response
   cache when possible, else `context.request` (cookies) — rewrite `url()`s, then **pin viewport
   units**: every `Nvh|dvh|svh|lvh` in CSS text and inline styles → `calc(var(--loupe-vh) * N)`.
   Fonts/images → `assets/<sha1>.<ext>` (content-addressed, never deleted by capture; `gc` cleans).
   All references become `/__loupe/data/assets/<file>`. A failed fetch is retried once, and only
   successes are memoised for the run; a final failure keeps the absolute URL and adds a frame warning.
8. **Write** `frames/<id>.html` with `<style id="loupe-freeze">` (animations/transitions off, caret
   hidden, `--loupe-vh`, `freezeCss`) and the `<html data-loupe-frame data-loupe-vh>` attributes.
9. **Render pass** (`render.ts`): load the frozen frame from a local static server (same URL shape
   as `design-board serve`, script-free CSP, no CORS) in a page sized to the frame (width × height), restore
   scroll offsets, wait for fonts/images → `thumbs/<id>.png` (2x for frames ≤ 800 px wide:
   `thumbScale`) + `.small.webp` (sharp), measure instance rects (`instances/<id>.json`), take the
   **census** (`census/<id>.json`, computed styles of visible elements + the custom properties their
   winning rules reference, `tv`). Then the frame is re-rendered at the capture viewport and compared
   with the live screenshots at the same offsets (pixelmatch) → `fidelity` (the minimum: the freeze);
   slices of the full-height thumbnail vs the same screenshots → `fullPageFidelity` (the full-page
   representation; a gap warns "full-page artifact"). An expanded scroller that did not unfold falls
   back to a viewport frame. A timed-out attempt stops writing (abort token).
10. **After all jobs**: `components.json` (group visible instances by name + file → variants by
    signature, pick visible exemplars, pair light/dark; hidden twins counted apart, page-sized
    wrappers flagged), `tokens.json` (`extractTokens`), references (`ingestReferences`),
    `audit.json` (`runAudit`), `manifest.json` (written atomically, merged with frames from previous
    runs when `--only` was used).

Frame ids: `target--state--viewport--theme--locale` (`frameId()` in `shared/ids.ts`).

### Safety rules for state scripts
Captures run against a real account. State steps may open menus, dialogs, sheets, popovers, switch
tabs, type into fields and navigate — they must **never** submit, save, delete, send a chat message,
start a checkout or change settings.

## Board app (src/app)

Vite + React 19 + zustand + `@xyflow/react` (React Flow) + Tailwind 4 + lucide-react + culori.

- **Shell** (Figma UI3 feel): 44 px top toolbar (logo + project, page title, tools V/H/C/N, filters,
  zoom %, token set picker, save state), left panel 248 px (pages, then layers tree with search),
  right panel 296 px with tabs Design · Tokens · Audit · Comments, canvas between. Dark chrome by
  default (`#1e1e1e` canvas, `#2c2c2c` panels, `#383838` hairlines, `#0d99ff` selection, 11–12 px Inter
  text, 28–32 px rows), light chrome option. Panels collapse (`Cmd+\`), everything keyboard-reachable.
- **Canvas**: React Flow with Figma gestures — two-finger scroll pans, pinch / Cmd+scroll zooms around
  the pointer, space-drag / middle-drag / H pans, V + drag on empty canvas = marquee, drag moves
  draggable nodes (positions → `board.positions`), Shift+1 fit all, Shift+2 fit selection, Shift+0
  100 %, `+`/`-`. Zoom range 0.02–4. `onlyRenderVisibleElements`.
- **Frames — level of detail**, judged in device pixels (`devicePixelRatio`): a frame node shows
  `thumbSmall` while that bitmap has enough pixels for its on-screen size, the full `thumb` (2x for
  phones) above that, and mounts a **live iframe** (`/__loupe/data/frames/<id>.html`, same origin,
  `sandbox="allow-same-origin"`: the board's code reaches in, the document never runs a script) once
  the full bitmap would be magnified, or when entered/selected — at most 8 live at once, largest
  visible area first, slivers never. The image stays underneath until the iframe has loaded (no
  flash). Proposal nodes load `/__loupe/proposals/<file>` instead.
- **Live frames**: on load restore `data-loupe-scroll` offsets, inject `<style id="loupe-token-overrides">`
  with the store's `overrideCss` (update on change), register the iframe (`registerLiveFrame`). Not
  entered: `pointer-events: none` so the canvas gets every gesture. Entered (double-click; Esc
  leaves): pointer events go to the frame, the node gets `nodrag nowheel nopan`, and
  `useFrameInspector()` (inspector) takes over hover/click. A fold line marks `viewportHeight` on
  full-page frames.
- **Token sets**: a set holds per-theme overrides of captured tokens. The active set's CSS is one
  string with one block per theme, scoped by the frame id (`html[data-loupe-frame$="--dark--en"]`),
  so a theme only gets its own overrides (works for media-query themes too); a token declared on a
  lower selector (next/font's body class) is also overridden there. It goes into every live frame
  instantly; frames showing images are re-rendered server-side (`POST /api/render`, ≤ 960 px wide) —
  visible ones first — and swapped in when ready; renders of another set are never shown. An override
  typed back to the captured value is removed. Token usage = elements that paint from the token
  (`refElements`, from the census `tv` through aliases), not elements that share its value.
- **Proposals**: fork a frame → `proposals/<id>.html` (committed) placed beside its source on the
  Proposals page. In an entered proposal the Design panel edits text, classes (autocomplete from
  rules that exist in the frame's CSS), inline styles with token pickers, delete/duplicate/move;
  undo/redo; autosave (debounced PUT; structural edits save at once; a reload waits for pending saves).
- **Inspect** (Design panel, entered frame): component chain → source files, element classes with
  their resolved declarations, typography, fills, border, radius, shadow, box model, tokens referenced
  (`var(--…)` in matched rules), contrast vs the effective background with AA/AAA badges.
- **Pages**: Overview (cover: counts, legend, how to read), Foundations (token swatches light/dark
  per group, type styles in use, radii, shadows), Components (per component: variants as clips —
  light/dark pairs — with counts and the screens they appear on), Screens pages (sections = areas,
  one row per target state, columns = viewport × theme for the selected locale), Audit (color census,
  near-duplicate clusters, off-token colors, type census, radius/shadow/spacing, contrast failures,
  source findings), References (image rows + notes per group), Proposals (source ↔ proposal pairs).
  Clicking any occurrence anywhere jumps to the frame, enters it and flashes the element.
- **Annotate**: sticky notes (N), comment pins with threads (C) anchored to the canvas or to a frame
  (and element), resolve, a Comments panel, export comments as Markdown.
- **Persistence**: `board.json` via `PUT /api/board` (debounced), pretty-printed, stable key order —
  it is committed and reviewed in diffs. Every PUT carries `If-Match: <rev>`; a 409 returns the current
  doc, which is merged three-way (`store/board-merge.ts`, by id / key) with the local edits and saved
  again. Open boards poll `GET /api/board` (ETag) every 3 s. Cameras are per viewer (localStorage),
  never in board.json. Board edits are undoable (⌘Z / ⇧⌘Z; deletes also offer an Undo toast); an undo
  reverts that edit on top of whatever happened since — a field someone changed after it keeps their
  value, and the toast says when part of the undo stayed. Edits not yet in board.json are kept as a
  draft in the browser (localStorage) and merged back on the next load; closing the tab with unsaved
  edits asks first. The server repairs or drops invalid items.
  The merge is field by field for an item both sides changed (token-set values per theme and token).
- **Collaboration** (docs/COLLAB.md): identity (name + colour) per browser; a WebSocket
  (`/__loupe/ws`) relays presence — avatars, live cursors in world coordinates, other people's
  selections, "X is editing", follow / present — and announces `board` / `proposal` / `data` changes
  so open boards merge within ~300 ms (polling becomes a 30 s fallback). Per person, in localStorage:
  camera, page + filters, active token set (`TokensSlice.activeSet`; board.json's `activeTokenSet` is
  only read as a default), Compare panes. Shared, in board.json: notes, threads, token sets,
  proposals, positions. `@Claude` in a comment or note assigns it to the agent (`src/shared/inbox.ts`);
  the Compare view shows 2–3 synchronized panes of one page, one token set each.

## Server (src/server)

`design-board serve [--config f] [--port 4400] [--share wifi,tailscale] [--host [addr]] [--password <pw>] [--open]` — Node `http`, no framework. Serves
`dist/` (built board; falls back to a "run pnpm build" page), `/__loupe/data/*` from `outDir` (correct
MIME types, `Cache-Control: no-cache` for html/json, long cache for `assets/`, no dot-segments),
`/__loupe/proposals/*` (frames and proposals with a script-free CSP), and the API from
`shared/types.ts`. Writes are atomic (tmp + rename); proposal HTML is sanitised on write. Requests
need an allowed Host (loopback names, plus the IPs / MagicDNS / Bonjour names of the active shares;
`LOUPE_ALLOWED_HOSTS` adds more — DNS rebinding);
writes need a JSON (or `text/html`) content type and, when sent, a same-origin `Origin` (CSRF). The Vite
dev plugin mounts the same handlers (`LOUPE_CONFIG=path pnpm dev`).

Collaboration (docs/COLLAB.md): open access — whoever can reach the board can edit it. The server
listens on loopback; the toolbar's **Share** button (from this Mac only) or `--share wifi,tailscale`
also listens on the Mac's private LAN address(es) and/or its Tailscale address on the same port
(`share.ts`, `lan.ts`; turning a share off closes those listeners and their connections). A password is
optional (`--password` / `LOUPE_PASSWORD`): then every route — app, data, proposals, API, WebSocket — is
behind a session (login page, signed HttpOnly SameSite=Lax cookie, throttled constant-time checks; the
CLI sends `X-Loupe-Password`). `/__loupe/ws` (the `ws` package) is the push channel.
Agent writes go through server-side mutation endpoints (`board-store.ts`: read → apply → atomic write
→ new rev → broadcast), never a whole-doc PUT. Proposal saves carry `If-Match` (409 on a stale etag).

## Versions, choices, drawings, references, work

Five board pages stand before the project's own (`shared/board-pages.ts`): Work, Choose, Changes, Drawn, Beside.
They are added to every manifest by `withBoardPages`; their layouts are `app/pages/{work,picks,changes,drawn,beside}.ts`,
their panels and marks `app/designs/`, their routes `server/designs-api.ts`, their commands `cli/design-commands.ts`.

- **Extras** (`<outDir>/extras.json`, `src/versions/extras.ts`): frames kept besides the last capture, with
  `FrameMeta.origin` = `version` | `draft` | `reference`. They have the same files as a captured frame, so they open,
  inspect, render and fork like one. `gc` counts them as used. Writes go through `mutateExtras`.
- **Versions**: `design-board capture` stashes a frame before it writes over it and keeps the stash only when the picture or the
  census differs (`src/versions/index.ts`). `shared/diff.ts` compares two censuses and says in words what changed;
  results are cached in `<outDir>/diffs`, `DIFF_VERSION` is part of the key: raise it when the comparison changes.
- **Choices** (`BoardDoc.picks`, `shared/picks.ts`): one group per question, one option per design, each with frame ids or
  `proposal:<id>` (all widths of a drawing). Verdict and words belong to the person: the route refuses the CLI. A choice is
  an inbox request of kind `pick`; `design-board pick ack|done` answers it.
- **Selection**: every tab sends what is selected with its presence (`PresenceState.picked`); `server/selection.ts` takes
  the most recently active one and `render-service.inspectFrame` reads the element from the frozen document.
- **Drawings** (`src/draw`): a proposal with `sizes` (one frame per width, widest first). One document for all widths, so
  `@media` rules stay as written and `vh` is pinned to `--screen-vh`. Node ids: `proposal:<id>` for the widest,
  `proposal:<id>@<width>` for the others (`parseRef`, `proposalOf`, `pictureKey` in `shared/ids.ts`). A drawing keeps
  its frame ids (`src/draw/versions.ts`): drawn anew, what stood there becomes a version, all its widths in one run with
  `origin.proposal`, and the new files take its place, so the Changes page, `design-board changes` and `design-board versions` read it
  like a captured screen. Changes made by hand live in the proposal's document only until something asks for their
  pictures (`settleHand`: `design-board changes <id>`, "Keep" in its panel, or the next drawing over it). `draw set` runs in
  turn, reads the drawing again when its turn comes and once more, under the proposal's lock, before it writes: whoever
  changed it meanwhile wins and the agent is told. A copy has frames of its own.
- **References**: `freezeAddress` (capture/index.ts) runs one address through the ordinary capture, without the project's
  sessions, hidden elements or component files. `shared/measure.ts` reads type, spacing and corners from a census; the
  panel and `design-board reference measure` show the same table.
- **Work** (`BoardDoc.work`, `shared/work.ts`): state per target id or `proposal:<id>`; not listed = not started. The CLI may
  not set `approved`.

## Live components

Config `live: { storybook: "http://127.0.0.1:6006" }` turns on a board page **Components (live)** (page
kind `live`, inserted after the first components page; `live.page` renames / moves it) built from the
project's component workbench — a Storybook dev server that stays on loopback.

- **Proxy** (`src/server/live.ts`): `/__loupe/live/<path>` → the workbench, plus its root-absolute module
  URLs (`/@vite/client`, `/@id/…`, `/node_modules/…`, and any path a live document asks for, by Referer;
  the board's own routes always win). GET/HEAD only; `/@fs/` outside the project, `.env*`, `.git`,
  `/__open-in-editor`, `/__share.json` are refused. Vite's HMR socket (`vite-hmr` on `/`; the client is
  rewritten to use this origin's port) and Storybook's `/storybook-server-channel` are relayed with
  client → server messages filtered (HMR: pings and `vite:*` events; channel: heartbeats only — its
  save-story / create-story-file events never reach the workbench). Same Host / Origin / session checks
  as the push channel; teammates on a share reach the components through the board.
- **Index + thumbnails**: `GET /__loupe/api/live/index` (stories from `/index.json`, viewports from the
  workbench's `/stories.manifest.json`, measured sizes, code version); `POST /__loupe/api/live/thumbs`
  queues renders in a headless Chromium that keeps one story document per page and switches stories over
  Storybook's channel (motion off, waits for the workbench's ready signal), cached in
  `<outDir>/live/thumbs` by (code version, story, viewport, theme, locale, alternatives, args). The code
  version changes when a file under `live.watch` changes; boards get `{ t: "live" }` and re-request
  (the stale thumbnail stays up meanwhile).
- **Page** (`pages/live.ts`): sections by title (Tokens, Primitives, Components/<Domain>,
  Screens/<Screen>), one row per title, its stories side by side per viewport (unpinned screens at
  desktop and mobile) × theme filter, in the board locale. A live frame is a `frame` node with `live`
  (`LiveFrameRef`); frame id `live~<story>--<vp>--<theme>--<locale>` (token-set CSS applies).
- **Frames** (`live/LiveStoryNode.tsx`): thumbnail when zoomed out, the real story (same-origin iframe,
  scripts on, its measuring viewport, shifted to the story's box) when zoomed in / selected; at most 4
  live and one booting at a time (`live/queue.ts`). Elements get `data-loupe-id` so inspect, comments and
  notes work as on captured frames; workbench edits hot-reload in every viewer's frames.
- **Variants** (`live/VariantsPanel.tsx`, Design panel): a selected live frame / element lists the
  design alternatives present (the workbench's `defineAlternatives`, read from
  `window.__DS_ALTERNATIVES__` / `data-ds-component`) and the sibling stories; picking one switches the
  frame through Storybook's channel (no reload). Choices are shared in `board.json` → `live`
  (`frames[slot].alts|story|args`, board-wide `alts` via "Apply to all live frames").

## Conventions

- TypeScript strict, ESM, no default exports except React lazy pages. Node code runs through tsx.
- No new dependency without a good reason.
- Never print secrets (`env` values). Never write outside `outDir`, `boardFile`, `proposalsDir`.
- Every long operation logs progress lines: `[capture] 12/96 planner--default--desktop--dark--en 2.3s`.
- `pnpm typecheck` must stay green; `pnpm build` must succeed.

## Demo project

Without a live app: `pnpm exec tsx scripts/make-demo-data.ts` writes the demo data root
(`fixtures/demo/`, gitignored) and `LOUPE_CONFIG=fixtures/demo.config.mjs pnpm dev` serves it.
