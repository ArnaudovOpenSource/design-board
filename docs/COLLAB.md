# Design Board collaboration — design and contracts

Several people and a Claude Code session work on the same board at the same time. The types named here
are in `src/shared/types.ts` (section "Collaboration") and `src/app/store/contract.ts`; when this text
and the types disagree, the types win.

What already exists and is kept: `board.json` with optimistic concurrency (`PUT /api/board` +
`If-Match` → 409 + current doc), the client three-way merge (`src/app/store/board-merge.ts`), undo as
a merge, notes, comment threads, token sets with live override CSS and server re-renders, proposals,
per-viewer cameras in localStorage.

```
 browser (Alex)       browser (Mira)         Claude Code (terminal)
 board app            board app              design-board inbox --watch   design-board comment reply …
   │  ▲  HTTP + WS        │  ▲                     │  ▲ WS (kind agent)   │ HTTP (X-Loupe-Password)
   ▼  │                   ▼  │                     ▼  │                   ▼
 ┌───────────────────────────────── design-board serve ──────────────────────────────────────┐
 │ host allowlist + origin checks; optional password gate → every route              │
 │ listeners: loopback always; + Wi-Fi / Tailscale address while shared (share.ts)    │
 │ http: app (dist/), /__loupe/data, /__loupe/proposals, /__loupe/api/*               │
 │ hub: /__loupe/ws — presence relay + change events (board / proposal / data)        │
 │ board-store: read → apply → atomic write → new rev → broadcast  (agent mutations)  │
 │ watch: outDir (captures), board.json and proposals/ edited outside the server      │
 └────────────────────────────────────────────────────────────────────────────────────┘
        board.json + proposals/ (shared content)        outDir (captures, read-only here)
```

## 1. Access, sharing and (optional) sign-in

> **Open access.** No password is needed: whoever can reach the board
> can view and edit it. Sharing is turned on and off at runtime per network. A password stays
> available as an optional flag; everything under "Sign-in" below applies only when one is set.

### Flags

`design-board serve [--port 4400] [--share wifi,tailscale] [--host <addr>] [--password <pw>] [--open]`

- The server always listens on loopback (`127.0.0.1`). Nothing else can reach it until a network is
  shared.
- `--share wifi`, `--share tailscale`, `--share wifi,tailscale` (`--share` alone = both): start shared.
  Unavailable networks are reported in the banner and skipped.
- `--host` alone means `0.0.0.0` (every interface, always shared; the Share popover then says so and
  cannot toggle). Rarely needed now.
- `--password` or `LOUPE_PASSWORD` (the flag wins; prefer the env var: a flag is visible in `ps`)
  is **optional and off by default**. The value is never printed or logged. With one, auth applies on
  any host, loopback included (tunnels terminate on loopback).
- The old rule "a non-loopback host without a password is refused" is **removed**.
- On start the banner says `open access` (or `password required`) and lists the shared URLs:

```
[serve] Taskly board — open access
          local      http://127.0.0.1:4400/
          wi-fi      http://192.168.1.20:4400/    (en0)
                     http://my-mac.local:4400/
          tailscale  http://my-mac.tail1234.ts.net:4400/
                     http://100.64.0.10:4400/
          data       /…/.loupe
          anyone who can open these addresses can edit the board
```

### Sharing at runtime (`src/server/share.ts`, `src/server/lan.ts`)

- Two networks (`ShareKind`): **`wifi`**, the private IPv4 addresses (`10/8`, `172.16/12`,
  `192.168/16`) of the Mac's **Wi-Fi / Ethernet interfaces only** (`en*`; `eth*`/`wlan*`/`enp…` on
  Linux — `lan.ts isLanInterface`). VPN tunnels (`utun*`), VM and container bridges (`bridge*`,
  `vmnet*`, `docker*`) carry private addresses too and are never opened: "Same Wi-Fi" must not open the
  board to a corporate VPN or a VM network. **`tailscale`**: the Mac's `100.64.0.0/10` address.
- Turning a share on opens one extra `http.Server` per address of that network on the **same port**,
  with the same request and upgrade handlers (HTTP and the WebSocket). Turning it off closes those
  listeners and destroys every socket that came in on them (keep-alive HTTP and upgraded WebSockets;
  those peers leave after the hub's 5 s grace). Loopback is never closed.
- Addresses are re-discovered on every status request and every 15 s while a share is on (a DHCP
  renewal or a Tailscale restart moves the listener). A listen failure shows as the channel's `error`;
  when no address of a network could be opened, the share reports off.
- **The Wi-Fi share is pinned to the network it was turned on for** (`lan.ts currentLanNetwork`: the
  subnets plus the default router's MAC from `route`/`arp`; the SSID is redacted on recent macOS). If
  the Mac joins another network (the lid closes at home and opens in a café), the share **turns itself
  off** instead of following — `ShareChannel.stopped`: "Sharing stopped — this Mac joined another
  network (192.168.1.0/24). Turn it on again to share there." — logged, shown in the popover and as a
  toast. `ShareChannel.network` names the network ("192.168.0.0/22") next to "Same Wi-Fi". Losing
  the address for a moment (no network) does not stop the share; coming back on the same one resumes.
- Tailscale discovery: `tailscale status --json` (PATH, `/usr/local/bin`, `/opt/homebrew/bin`, or
  `/Applications/Tailscale.app/Contents/MacOS/Tailscale`; 3 s timeout, cached 5 s):
  `BackendState === "Running"`, `Self.TailscaleIPs` (the IPv4), `Self.DNSName` without the trailing dot
  (the MagicDNS name). Not installed: "Tailscale is not installed on this Mac"; stopped: "Tailscale is
  not running — start it from the menu bar"; `NeedsLogin`: "Tailscale needs you to sign in". No CLI but
  a `100.64/10` interface: the IP alone (no MagicDNS name).
- Wi-Fi URLs: each LAN IP (labelled with its interface) and the Bonjour name `<hostname>.local`.
  Tailscale URLs: the MagicDNS name first, then the IP.
- API (types `ShareStatus`, `ShareChannel`, `ShareConnection`, `ShareRequest` in `shared/types.ts`):
  - `GET /__loupe/api/share` → `ShareStatus { local, canManage, viewer, everywhere, auth, wifi,
    tailscale, connections }`. Everyone may read it; a browser not on this Mac only gets the URLs of
    the networks that are **shared** (a café visitor does not learn the tailnet name or address).
    `viewer` is the network the asker came in on (labels: "this Mac" for the host only when the viewer
    is on it, else "host"). MagicDNS rows carry `display` = the short name ("my-mac:4400",
    which tailnet devices resolve); copying copies the full URL.
  - `POST /__loupe/api/share` ← `{ wifi?: boolean, tailscale?: boolean }` → `ShareStatus`.
    **Only this Mac**: the socket's peer is loopback or this machine's own address (remote == local
    address), and no proxy forwarded the request (`X-Forwarded-*`, `Forwarded`, …; a tunnel terminates
    on loopback). Else `403 "only this Mac can turn sharing on or off"`. Plus `guardWrite` (same-origin
    `Origin`, JSON). `409` when bound to every interface.
  - Each change is logged: `[serve] Wi-Fi sharing on — http://…`.
  - The Vite dev server has no sharing (404): the Share button hides itself.
- `ShareConnection.via` classifies each open tab by the local address its WebSocket came in on:
  `local` (loopback), `wifi`, `tailscale`, `other`.
- `scripts/check-share.ts` checks all of it against the real interfaces (skips an unavailable network).

### Share button (toolbar, `src/app/share/ShareButton.tsx`)

Mounted after `<PresenceBar/>`. "Share" (accent fill, lucide `Share2`); once shared, "● Shared · N"
(N = other people connected). The popover (`collab/ui.tsx` `Popover`, 336 px):

- a line saying what access means ("Anyone who opens a link can view and edit — no sign-in");
- **Same Wi-Fi** and **Tailscale** rows, each with a switch (disabled, with an explanation, for anyone
  not on this Mac, and when the network is unavailable, with the reason, e.g. Tailscale not running);
  off rows say where the board would open; on rows list every URL with a copy button (clipboard API, or
  a textarea fallback: a LAN address over http is not a secure context);
- a QR code (the `uqr` package, dark modules on a white tile) of the selected URL (click a URL to pick
  it; the first shared URL by default) with "The device must be on the same Wi-Fi / on your tailnet";
- **Connected N**: one row per person (avatar, "(you)", the network each came in on, tabs, idle).

The status refreshes every 15 s, every 2.5 s while the popover is open, and after each toggle.

### Sign-in (only with a password)

#### Routes that need no session

`GET /__loupe/login`, `POST /__loupe/login`, `GET /__loupe/auth/inter.woff2` (the Inter variable
font, `node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2`, so the login page
matches the board; system font when the file is missing). Everything
else — `dist/` (the app shell and bundles), `/__loupe/data/*`, `/__loupe/proposals/*`, every
`/__loupe/api/*` route, the WebSocket — needs one of:

| Credential | Who | Check |
|---|---|---|
| Cookie `loupe_sid_<port>` | browsers | HMAC signature, not expired |
| Header `X-Loupe-Password: <pw>` | CLI / agent | constant-time compare, throttled like a login |
| Header `X-Loupe-Internal: <token>` | the server's own render browser | per-process random token, loopback peers only |

Without a session: an HTML navigation (`GET`/`HEAD`, `Accept` has `text/html`, path not under
`/__loupe/api|data|proposals`) gets `303 → /__loupe/login?next=<path>`; anything else gets
`401 {"error":"sign in required","login":"/__loupe/login"}`; a WebSocket upgrade gets an HTTP 401
before the upgrade.

#### Session cookie

- Name `loupe_sid_<listen port>` (cookies are not port-scoped; two boards on one host must not log
  each other out). Value `v1.<issuedAt base36>.<nonce base64url 16 B>.<sig>`,
  `sig = base64url(HMAC-SHA256(key, "v1.<issuedAt>.<nonce>"))`.
- `key = HMAC-SHA256(secret, "loupe-session-v1\0" + password)`. `secret` = 32 random bytes kept in
  `<outDir>/.sessions/serve-session.key` (mode 0600, created on first start; `.sessions` is never
  served — dot segment) or the file named by `LOUPE_SESSION_KEY_FILE` (tests use a scratch path).
  Sessions survive restarts, die when the password changes, and a leaked cookie cannot be used to
  brute-force the password offline.
- `HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000` (30 days), plus `Secure` when the request came
  over HTTPS (`X-Forwarded-Proto: https` from a tunnel, or a TLS socket).
- Password compare: `timingSafeEqual(sha256(attempt), sha256(password))`.

#### Login flow

1. `GET /__loupe/login?next=/…` → a server-rendered page in the board chrome (dark tokens from
   `styles.css`, light when `localStorage["loupe:ui"].uiTheme === "light"` via a 3-line inline
   script; Inter; the Design Board mark; project name; one password field; "Open board" button in
   `--ui-accent-fill`; error line in `--ui-danger`). No external resources.
2. The form posts `application/x-www-form-urlencoded` (`password`, `next`) to `POST /__loupe/login`.
   `Origin`, when sent, must equal the `Host`. Success → `303` to `next` + `Set-Cookie`. `next` must
   start with `/`, not `//`, and contain no `\` — else `/`. The fragment survives (`next` carries
   `location.hash`; a `#…` in `Location` is honoured by browsers).
3. Failure → the page again with `401` and "Wrong password". Throttled → `429`, `Retry-After`, and
   "Too many attempts — try again in N s".
4. `POST /__loupe/logout` (same-origin `Origin`, any body) → clears the cookie, `204`. The app then
   navigates to `/__loupe/login`.
5. The board app: any API `401` whose body has `login` sends the tab to
   `login + "?next=" + encodeURIComponent(path + search + hash)` (implemented in `src/app/lib/api.ts`).

`GET /__loupe/api/session` → `SessionInfo` `{ auth, via: "open"|"cookie"|"password"|"internal",
agent: { name, color } }`. `GET /__loupe/api/state` also returns `collab: CollabServerInfo`
(`auth`, `ws` path or null, `agent`, `instance` = random per server process).

#### Throttling

- Key: the socket's remote address; for a loopback peer that sends `X-Forwarded-For`, the first
  address in it (a tunnel). Each key gets 5 free failures; after that every attempt waits
  `min(300, 2^(n-5))` s from the previous failure — attempts inside the wait get `429` without the
  password being checked. A key's count resets 15 min after its last failure, and on success.
- Global: more than 50 failures in 10 min (all keys) → at most one password check per 2 s.
- Every failed check answers after a 400 ms delay.
- Applies to `POST /__loupe/login` and to wrong `X-Loupe-Password` headers alike.

### Guards that need no password (always on)

- **Host allowlist** (`hostAllowed`, DNS rebinding) on every route of `design-board serve` (the app shell
  too) and on the WebSocket upgrade: loopback names (`localhost`, `*.localhost`, `127.0.0.0/8`, `::1`),
  the bound address, the IPs of the active shares, the MagicDNS name (full and short) while Tailscale is
  shared, the Bonjour name while Wi-Fi is shared, and `LOUPE_ALLOWED_HOSTS`. `share.ts` installs this as
  the host policy (`setHostPolicy`); once a share is off its names are refused again. Without a policy
  (Vite dev server, `--host 0.0.0.0`) every address and name of the machine is allowed. With a
  password the check is skipped (a rebinding host has no cookie and meets the login wall).
- **Origin** on every write (`guardWrite`: same-origin `Origin` when sent, non-simple `Content-Type`)
  and on the WebSocket upgrade (`Origin`, when present, must equal `Host`): a web page on another site
  cannot write to the board or open its socket. The login form is the one exception to the
  content-type rule.
- **Script-free CSP** for frames and proposals, server-side proposal sanitising, React text rendering.
- **Only this Mac speaks as the agent** (`http.ts isTrusted`: peer on this machine, no proxy headers).
  A request without `Origin` is treated as the CLI only from this Mac; `agent: true`, a WebSocket
  hello with `kind: "agent"`, and acknowledging / finishing requests (`…/ack`, `…/done`) are refused or
  downgraded from a shared network; a visitor who takes the agent's name is shown as "Claude (guest)".
  On a board PUT from a shared network the server keeps board.json's `agent`, `agentAck` and
  `agentDone` fields (a visitor cannot make a request look acknowledged or done).
- **Where a request came from** (`NetworkVia`): the server stamps `via: "local" | "wifi" |
  "tailscale" | "other"` on every new comment message and on a note whose text is new or changed (from
  the request's socket, never from the client). `InboxRequest.via` is the least trusted source of its
  pending texts; `design-board inbox` prints a "!" line (a `warning` field with `--watch`) for requests not
  written on this Mac, and `--local-only` / `LOUPE_AGENT_TRUST=local` hides them. The agent asks the
  owner before acting on a non-local request.
- **Control characters** (C0 except tab/newline, DEL, C1, bidi overrides) are stripped from every text
  the board stores (`shared/text.ts`, in `repairBoard` and the mutation endpoints) and again by the CLI
  before printing, so board text can never rewrite the owner's terminal, plant OSC 8 links or OSC 52
  clipboard writes.
- **The render browser fetches only from this server**: every other origin is aborted
  (`render-service.ts routeAccess`), so CSS or a proposal cannot make the Mac request loopback or LAN
  services (SSRF). The frame CSP limits viewers' iframes the same way: `default-src 'self' data: blob:`,
  `img-src`/`media-src`/`font-src` self + data, `style-src 'self' 'unsafe-inline'`, `connect-src 'none'`.
- **Losing work is recoverable**: before board.json is overwritten the previous file is copied to
  `<outDir>/board-history/` (at most one a minute, always when a write drops items; the newest 200
  stay). `design-board board history` lists them, `design-board board restore <n>` puts one back (this Mac only; the
  current file is snapshotted first). A deleted proposal's file goes to `<outDir>/proposals-trash/`.
  A board PUT from a shared network must carry `If-Match` (428 otherwise) and bodies are capped at 5 MB.
- **Limits**: 16 WebSockets per remote address and 200 in all (429); renders: 60 a minute per client
  on a shared network, at most 24 waiting (429), and a render whose request was cancelled is skipped.
- A header-less port forward to loopback on this Mac (`ssh -L`, `socat`) makes its users count as
  "this Mac". Tunnels that add `X-Forwarded-*` (cloudflared, ngrok, `tailscale serve`) do not.
- WebSocket upgrade with a password: without `Origin` (CLI) the password header is required.
- The render browser (`render-service.ts`) loads frames over HTTP from this server: its contexts send
  `X-Loupe-Internal` (`context.setExtraHTTPHeaders`). The token is never sent to clients.
- `pnpm dev` (Vite plugin): no auth unless `LOUPE_PASSWORD` is set, and then only `/__loupe/*` and
  the WebSocket are gated (the Vite-served shell is open). No sharing.
- Identity (§2: a name + colour per person in localStorage) is not authentication.

## 2. Identity

- `localStorage["loupe:identity"] = { personId, name, color }` — global, not per project.
  `personId` is random and stable per browser; the same person in two tabs is one person.
- `sessionStorage["loupe:client-id"]` — one per tab (survives reload, so following survives a reload).
- First visit (no identity, `CollabSlice.me === null`): a modal "What should we call you?" — name
  (prefilled from the legacy `loupe:author`), a row of colour swatches (`IDENTITY_COLORS` in
  `collab/identity.ts`), "Join board". It cannot be skipped: until a name is picked, `author` falls
  back to the single-user default ("You"), which must never stamp a partner's comment. The agent's
  name (`collab.agent.name`, default `Claude`) is reserved.
- Toolbar: my avatar (rightmost in the presence stack) opens a menu: name field, colour swatches,
  "Sign out" (only when `collab.auth`, i.e. the board was started with the optional `--password`;
  the default open-access board has no sign-in and no sign-out). The identity dialog never asks for
  a password: a name and a colour are not auth, they label who did what.
- The name stamps notes (`author`), comment messages (`author`), proposals (`author`, `updatedBy`);
  the colour is stamped as `authorColor` on notes and messages. Avatars prefer `authorColor`, then
  the colour of an online person with that name, then `avatarColor(name)`.
- `AnnotateSlice.author` stays the field everyone reads; `setAuthor(name)` and
  `CollabSlice.setIdentity()` keep both in sync.

## 3. Push channel

One WebSocket per tab at `WS_URL = "/__loupe/ws"` (the `ws` package on the server, the browser's
`WebSocket` in the app, `ws` again in the CLI). JSON text frames; one object per frame with a `t`
field. Types: `ClientMsg`, `ServerMsg`, `Peer`, `PresenceState` in `src/shared/types.ts`.

### Handshake

1. The client connects (`ws:` or `wss:` matching `location.protocol`), then sends
   `{ t: "hello", v: 1, clientId, personId, name, color, kind: "board", rev, nonce, state }`.
   The CLI sends `kind: "agent"`, `personId: "agent:<name>"`, `name: <agent name>` — honoured only from
   this Mac (§1 guards). `nonce` is random per page load.
2. The server answers `{ t: "welcome", v: 1, you, peers, rev, instance, agent }`. `you` is the
   connection id: the `clientId`, suffixed `~2`, `~3` … when that id is already connected
   (a duplicated tab copies sessionStorage). `peers` excludes `you`. If `rev` differs from the
   client's board rev, the client syncs at once.
3. Everyone else gets `{ t: "join", peer }`.
4. Unknown `v` → `{ t: "error", code: "protocol" }` and close `4000`. A message before `hello`
   → close `4000`.

### Messages

Client → server:

| `t` | Shape | Rate |
|---|---|---|
| `hello` | see above | once per connection |
| `presence` | `{ state: Partial<PresenceState> }` — merged into the sender's state | ≤ 10/s while followed or presenting, else ≤ 2/s; page/selection/entered/editing changes go out at once |
| `cursor` | `{ page, x, y }` world px, or `{ page, x: null, y: null }` when the pointer leaves the canvas | ≤ 20/s |
| `identity` | `{ name, color }` | on change |
| `ping` | `{ at }` | every 25 s |

Server → client:

| `t` | Shape | Meaning |
|---|---|---|
| `welcome` | `{ v, you, peers, rev, instance, agent }` | handshake |
| `join` / `leave` | `{ peer }` / `{ id }` | a tab connected / left |
| `presence` | `{ id, state }` | partial state of a peer (relay) |
| `identity` | `{ id, name, color }` | a peer renamed / recoloured |
| `cursor` | `{ id, page, x, y }` | relay, never stored |
| `board` | `{ rev, by }` | board.json changed (any writer); `by` = writer's connection id or null |
| `proposal` | `{ id, etag, by }` | a proposal file changed; `etag: null` = deleted |
| `data` | `{ what: ("manifest"\|"tokens"\|"audit"\|"components")[] }` | a capture rewrote data files |
| `pong` | `{ at }` | reply to `ping` |
| `error` | `{ code, message }` | then usually close |

`by` comes from the `X-Loupe-Client: <connection id>` header that the app sends on every write
(`lib/api.ts` adds it once `setClientId()` was called), so a client ignores the echo of its own save.

Render changes need no event of their own: token sets live in `board.json` (a `board` event repaints
every viewer whose set changed), re-renders are content-addressed and deduplicated server-side
(`renders/<sha1>.png`, identical in-flight requests share one render), a proposal save is a
`proposal` event and a re-capture is a `data` event.

### Liveness

- Server pings every 20 s (ws ping frames; browsers answer automatically) and terminates a socket
  without a pong for 45 s.
- On close the server keeps the peer for 5 s; if the same `clientId` reconnects inside the grace
  period the others see a `presence` update, else `leave`. A reload never flickers the avatar.
- A page that reconnects while its old socket is still live on the server (sleep, a network switch:
  the server only notices a dead TCP connection after 45 s) takes the old connection over — same
  `clientId`, person and `nonce`, or the old socket silent for more than a ping round — the old socket
  is cut without `leave`, the id carries over (no ghost avatar, followers keep following).
- The client drops a socket the server stopped answering: nothing (not even the pong of its 25 s ping)
  for 55 s, or no answer within 5 s to a ping sent when the tab becomes visible or the browser comes
  back online; then it reconnects at once.
- Client reconnect: backoff 0.5 s × 2ⁿ up to 10 s, ±20 % jitter; re-sends `hello` with the full state.
- Limits per socket: `maxPayload` 64 KiB, 60 messages/s (excess dropped, sustained abuse → close
  `4008`). At most 50 selection ids per presence message.
- Close codes: `4000` protocol, `4008` rate, `1001` server shutting down.

### Sync on events

- `board` events carry `src`: `"put"` (a board saved its whole doc) or `"mutation"` (a server-side
  change: agent, CLI, proposal create / save / delete). An own `put` is skipped (the response moved my
  revision); an own `mutation` is fetched at once, so my debounced save does not go out with an old
  `If-Match` and cost a 409.
- `board` with `rev !== baseRev` and `by !== selfId` → `syncNow()` = the existing poll
  (`GET /api/board`, `If-None-Match`) → `adoptRemote` three-way merge. Target: other boards show a
  change within ~300 ms of the save.
- Fallback polling: every 3 s while the socket is not open (as today), every 30 s while it is.
- Unsaved edits are never dropped silently: closing the tab with edits that are not in board.json yet
  asks first (whatever the board size), the unload save's result is handled if the person stays (a 409
  merges, a failure retries), and the edits are kept as a draft in localStorage
  (`loupe:draft:<project>`: base + board) until a save lands; the next load merges the draft onto
  board.json three-way and says "Restored edits…".
- Undo / redo merge with `prefer: "remote"`: a field (or position) someone else changed after my edit
  keeps their value; the toast says "(partly — someone changed some of it since)" or "nothing to
  change". While following someone, my camera, page, filters and active set are not written to
  localStorage (a tab closed mid-follow keeps my own view).
- `proposal` → `proposalChanged(id, etag, by)` (section 6).
- `data` → `reloadData(what)`: re-fetch only the changed files (`/__loupe/data/<file>.json`), replace
  `manifest/tokens/audit/components` (keep page, filters, camera, selection), `clearFrameDataCache()`
  after a manifest change, relayout. The board is not reset. (Implemented.)
- Server side, the hub broadcasts `board` after every successful `PUT /api/board` and every
  mutation endpoint; `watch.ts` also broadcasts when board.json, a proposal file or a data file
  changes on disk for another reason (git pull, hand edit, `design-board capture`), debounced 500 ms,
  comparing content hashes so the server's own writes are not announced twice.

## 4. Presence

`PresenceState` (all fields, every peer):

```ts
{ page, view: "canvas" | "compare", camera, size, filters, selection, entered, activeSet,
  compare: { panes: (string | null)[] } | null, editing, following, presenting, idle }
```

- **Avatars** in the toolbar (`<PresenceBar/>`, left of the token-set picker): up to 4 people then
  `+N`, grouped by `personId` (a person with two tabs shows once, the most recently active tab wins).
  Ring in the person's colour; tooltip "Mira · Planner" (their page title) and "· idle"; idle peers
  at 50 % opacity; a presenting peer gets a pulsing ring; the agent (`kind: "agent"`) shows as a
  Claude avatar in `agent.color` with a sparkle glyph and tooltip "Claude · watching the inbox" or
  "Claude · working on <thread>". The page list in the left panel shows small avatar dots next to
  pages where people are (`<PageAvatars page/>`).
- **Cursors** (`<PresenceLayer/>`, inside React Flow's `ViewportPortal`): world coordinates of the
  sender's page, so every viewer converts with their own transform and they stay correct at any
  zoom or pan. An arrow + name tag in the person's colour, scaled by `1/var(--z)` to a constant
  screen size, moved with a 90 ms linear transition (20 Hz in, smooth out). Only peers on my page;
  hidden after 10 s without a move, when `x` is null, or when the peer is idle. Cursor positions
  live in a small separate zustand store (`collab/cursors.ts`) — never in the main store.
- **Selections**: other people's selected nodes on my page get a 2 px outline in their colour (screen
  constant, `1/--z`) with a name tag on the top-left corner; their entered frame gets a thicker
  outline + "Mira is inspecting". Geometry comes from the store's laid-out `nodes` (one `Map` per
  `nodes` change), drawn for at most 50 ids per peer. A node hidden by my filters is not outlined.
- **Editing**: `editing` is derived and sent by the client —
  entered proposal node → `{ kind: "proposal", id }`;
  else `editingToken` set while a token set is active → `{ kind: "tokenSet", id }`;
  else a note in text edit (`useAnnoUi.editingNote`) → `{ kind: "note", id }`; else null.
  `<EditingBadge target/>` shows "Mira is editing" (avatar dot + name, their colour) on the proposal
  node caption, the Tokens panel toolbar and a note; entering a proposal someone else edits shows a
  one-line banner "Mira is editing this proposal — your saves may conflict".
- **Idle**: no pointer/key input for 60 s or the tab hidden → `idle: true`; any input → false.
- **Leave**: section 3 (5 s grace).

## 5. Follow and present

- Click an avatar → follow that peer (click again or press Esc to stop). While following, apply the
  leader's state as it arrives: `page` → `setPage`; `filters` → `setFilters`; `view`/`compare` →
  `openCompare(panes)` / `closeCompare()`; `camera` + `size` → fit the leader's visible world rect
  `{ x: -cam.x/zoom, y: -cam.y/zoom, w: size.w/zoom, h: size.h/zoom }` into my canvas
  (`fitCamera(rect, mySize, { padding: 0 })`, `setViewport` with a 120 ms glide);
  `entered` → `enter(id)` if that node is laid out; `activeSet` → `activateTokenSet`.
  My own page/filters/active set/compare state before following are restored when I stop.
- Stop following automatically when I move the camera myself (wheel, pinch, drag, zoom keys,
  `focusNode` from a click): the follow controller marks the moves it applies, any other camera change
  ends the follow. Also stop when the leader leaves. (As built: a stop by my own camera move is a
  take-over — I stay on the leader's page, set and panes where I am; Esc, a click on the avatar, the
  pill's ×, the leader leaving or the presenter stopping restore my own page/filters/set/panes.)
- Indicator: a 2 px frame in the leader's colour around the canvas + a pill at the top centre
  "Following Mira · Esc to stop".
- **Present**: a toolbar button (lucide `Presentation`) sets `presenting: true` in my state. Every
  other board shows a dismissible prompt (bottom centre, toast style): "Mira is presenting —
  [Follow] [Dismiss]". A peer already presenting when I join prompts too. When the presenter stops,
  followers who followed because of the prompt stop and the prompt disappears. Peers following me
  get camera updates at 10 Hz.

## 6. Per-person and shared state

| State | Where | Notes |
|---|---|---|
| Notes, comment threads, token sets, proposals (+ files), user-moved positions | `board.json`, `proposals/` | shared, merged three-way |
| Camera per page | `localStorage["loupe:cameras:<project>"]` | done; old `board.cameras` read as fallback |
| Page + filters | `localStorage["loupe:view:<project>"]` | done |
| Active token set | `localStorage["loupe:active-set:<project>"]` → `TokensSlice.activeSet` | done; `board.activeTokenSet` is only read as the default (and cleared when its set is deleted) |
| Compare panes | `localStorage["loupe:compare:<project>"]` → `CompareSlice.compareView` | |
| Identity | `localStorage["loupe:identity"]`, `sessionStorage["loupe:client-id"]` | |
| Chrome theme, panels (collapsed, widths, folded Pages / Layers) | `localStorage["loupe:ui"]` | done (§8b); a narrow window collapses panels without saving that |
| Presence, cursors, follow | memory + WebSocket only | |

`board-merge.ts` merges an item both sides changed **field by field** (three-way per field; comment
messages united by id; token-set `overrides` / `added` per theme and token). So an agent's `agentAck`
on a thread survives a human editing the same thread, and two people tuning different tokens of one
set both keep their values.

### Proposals: ETag and conflicts

- Proposal files get a strong content ETag: `"<sha1 of the file, 16 hex>"` (cached by size+mtime).
  `GET /api/proposals/<id>` and `/__loupe/proposals/<file>` send it; `GET /api/proposals` lists
  `ProposalFileInfo { id, etag, size, mtime }` for every file.
- `PUT /api/proposals/<id>` takes `If-Match: "<etag>"`. Match → write, `{ ok: true, etag }`, broadcast
  `proposal`. Mismatch → `409 ProposalConflict { error, etag, by?, updatedAt? }`. No header → write
  (old clients, `design-board proposal update --force`). `?touch=1` also sets `updatedAt`/`updatedBy` of the
  proposal in board.json (server-side mutation; the CLI uses it).
- `POST /api/proposals` now also registers the proposal in board.json (server-side mutation) and
  returns `ProposalCreated { proposal, rev, etag }`; the app's local insert stays (idempotent by id).
- Client: `ProposalsSlice.proposalEtag[id]` is filled from the live frame's load (`HEAD
  /api/proposals/<id>`), every own save response and every `proposal` event. `saveProposal` sends it.
  A `proposal` event from someone else: not entered by me → bump `proposalVersion` (the live frame
  reloads) and drop its render; entered by me with no unsaved edit → reload too; entered with unsaved
  edits → keep, the next save conflicts.
- `409` → `proposalConflict` is set and `<ConflictDialog/>` asks: "Mira saved “Planner — calmer
  cards” while you were editing it." **Load theirs** (discard mine, reload) · **Keep mine** (save again
  with their etag — overwrites theirs) · **Save mine as a copy** (`POST /api/proposals` from the same
  source, then `PUT` my HTML into the copy). Nothing is overwritten without that choice.

## 7. The agent as a participant

### Mentions and assignment

- `@Claude` (the agent name from `collab.agent.name`, case-insensitive, not inside a word or an
  e-mail, any script: `(^|[^\p{L}\p{N}_@])@claude(?![\p{L}\p{N}_])`, `mentions()` in
  `src/shared/inbox.ts`) in a comment message or a note assigns the
  thread / note to the agent. The composer autocompletes `@` with the agent first, then people
  (online peers + authors on the board); Enter/Tab inserts `@Name `.
- Posting a message that mentions the agent sets `thread.assignee = "Claude"` (note: `note.assignee`).
  "Unassign" in the thread menu sets `assignee: null` (explicit; a later mention assigns again).
  Boards without the field still work: an absent `assignee` falls back to scanning for mentions.
- Agent-written messages and notes carry `agent: true` and `author: "Claude"`.

### Inbox rules — `inboxOf(board, agentName)` in `src/shared/inbox.ts` (implemented, pure)

Threads (`resolved` threads never count):
1. assigned ⇔ `assignee === agent`, or `assignee === undefined` and some human message mentions the agent.
2. The request starts at the first human message that mentions the agent (index 0 when assigned
   without a mention).
3. Open ⇔ the last message is human (not `agent: true`) and at or after the start. Its text is every
   human message since the agent last spoke.
4. `key = "thread:<id>@<last message id>"`; `status = "working"` when `agentAck.message` is that
   last message id, else `"open"`.
5. Closed when the agent replies (last message is the agent's), when anyone resolves the thread, or
   on unassign. A new human message re-opens it with a new key.

Notes: assigned like threads (on the note text); never when the note is the agent's own;
`version = note.updatedAt`; open unless `agentDone.version === version`; `key = "note:<id>@<version>"`;
`working` when `agentAck.version === version`. Editing the text re-opens it.

Ordered oldest first. The UI uses `threadAgentStatus()` / `noteAgentStatus()` from the same module:
`"none" | "open" | "working" | "answered"`.

UI (agent bridge): the thread header shows "Assigned to Claude" (× to unassign); between the messages
and the composer a status line — "Waiting for Claude" (open) or "Claude is working on it…" with a
subtle pulse (working; "· picked up 2 h ago, not connected" when no agent peer is online). Pins
assigned to the agent get a small Claude badge (a pulsing dot while working). The Comments panel gets
an "Assigned to Claude" filter. A note shows the same status chip and, once done, a footer
"Claude · <reply>".

### Server-side mutations

Every agent write goes through `mutateBoard(config, recipe, meta)` in `src/server/board-store.ts`:
under the board lock read board.json → apply → `repairBoard` → atomic write → new rev →
`broadcast({ t: "board", rev, by })`. Never a whole-doc PUT. The open boards get the change through
their normal 409/merge path. Bodies and results (types in `shared/types.ts`):

| Route | Body | Result |
|---|---|---|
| `GET /api/inbox` | — | `InboxResponse { agent, rev, requests }` (requests decorated with frame title/url and element info from the census) |
| `POST /api/comments` | `NewThreadRequest` | `{ thread, rev }` |
| `POST /api/comments/<id>/messages` | `{ text, author?, agent? }` | `{ thread, message, rev }` |
| `POST /api/comments/<id>/resolve` | `{ resolved? = true }` | `{ thread, rev }` |
| `POST /api/comments/<id>/ack` | `{ message? }` (default: last human message) | `{ thread, rev }` |
| `POST /api/comments/<id>/assign` | `{ assignee: string \| null }` | `{ thread, rev }` |
| `POST /api/notes` | `NewNoteRequest` | `{ note, rev }` |
| `POST /api/notes/<id>/ack` | — | `{ note, rev }` |
| `POST /api/notes/<id>/done` | `{ text? }` | `{ note, rev }` |
| `POST /api/token-sets` | `NewTokenSetRequest` | `{ set, rev }` |
| `PATCH /api/token-sets/<id>` | `PatchTokenSetRequest` | `{ set, rev }` |
| `POST /api/proposals` | `NewProposalRequest` | `ProposalCreated` |
| `GET /api/proposals` | — | `{ proposals: ProposalFileInfo[] }` |
| `GET /api/proposals/<id>` | — | `text/html` + `ETag` |
| `PUT /api/proposals/<id>[?touch=1[&author=<name>]]` | `text/html`, `If-Match` | `{ ok, etag, rev? }` / 409 |
| `PATCH /api/proposals/<id>` (additive) | `{ title?, notes?: string \| null, author? }` | `{ proposal, rev }` |
| `DELETE /api/proposals/<id>` | — | `{ ok: true }` + `proposal` event with `etag: null` |

- Author: CLI writes are agent writes — the CLI always sends `agent: true` and `author` (`--as`,
  default the agent name). The server uses the body's `author`, else the agent name when `agent: true`
  or the request authenticated with `X-Loupe-Password`; `agent: true` is stored on the item.
- `NewThreadRequest`: a full `anchor`, or `frame` (+ `el`, `x`, `y` frame-local). For `el` without
  `x/y` the pin goes 8 px inside the element's census box, else at (24, 24). `page` defaults to the
  frame's target page; the node id is `nodeId.frame(frame)`. Canvas anchors need `page`, `x`, `y`.
- `NewNoteRequest`: `page` + `text`; `x/y` or `near` (a note or canvas-anchored thread id: placed
  40 px right of it); else below the lowest note on that page (or at 0,0).
- Token changes reuse `applyTokenChanges()` (`src/shared/token-sets.ts`, implemented): captured token
  → `overrides`, unknown → `added`, a value equal to the captured declaration → removed; `theme: "*"`
  applies to every theme.
- Ack/reply also update the agent's presence: the hub sets `editing: { kind: "thread"|"note", id }`
  and `page` on every connected peer with `personId: "agent:<name>"` on ack, and clears `editing` on
  reply / done / resolve.

### CLI

Agent commands talk to a running server and do not load a config. Common flags: `--server <url>`
(`LOUPE_SERVER`, default `http://127.0.0.1:4400`), `--password <pw>` (`LOUPE_PASSWORD`; sent as
`X-Loupe-Password`), `--as <name>` (default: the server's agent name), `--json`. A text argument `-`
reads stdin. Output: the human form by default; `--json` prints exactly the API result. Logs and
progress go to stderr, data to stdout. Exit codes: `0` ok, `1` usage/other, `2` unauthorized, `3`
server unreachable, `4` conflict (409), `5` not found.

```
design-board inbox [--json] [--watch [--new-only]]
design-board comment add (--frame <frameId> [--el <id>] [--x n --y n] | --page <id> --x n --y n) <text|->
design-board comment reply <threadId|note:id> <text|->        # closes the request
design-board comment resolve <threadId|note:id> [--reopen]
design-board comment ack <threadId|note:id>                   # "Claude is working on it"
design-board comment assign <threadId> <name|--none>
design-board note add --page <id> [--x n --y n | --near <id>] [--color yellow] <text|->
design-board proposal create --source <frameId> [--title t] [--notes t] [--html <file|->]
design-board proposal update <id> --html <file|-> [--title t] [--notes t] [--force]
design-board proposal get <id> [--out file]                   # --json → { proposal, etag, html }
design-board tokens list [--set <id>] [--json]
design-board tokens create <name> [--from <setId>] [--description d]
design-board tokens set <setId> <token> (<value>|--unset) (--theme <id>|--all-themes)
design-board frame html <frameId> [--out file]
design-board board get [--json]
```

A subcommand directly follows its command (`design-board tokens list`, not `design-board tokens --json list`);
`design-board tokens` without list|create|set keeps its old meaning (rebuild tokens.json, needs a config).
`<token>` is accepted with or without its leading dashes (`brand-700` = `--brand-700`, so it
never reads as a flag); `--theme` (repeatable) or `--all-themes` is required — light and dark rarely
want the same value.
Ids: `c-…` is a thread, `n-…` a note; `thread:<id>` / `note:<id>` are accepted too.

`design-board inbox` (human):

```
2 requests for Claude — http://127.0.0.1:4400

● c-mh2k9x · App › Planner · Desktop/Light › button “Save”                 working · 4 min
  Alex: @Claude make this button use the primary token
  http://127.0.0.1:4400/#page=app&node=frame:planner--default--desktop--light--en&thread=c-mh2k9x

● n-mh2l0a · Foundations · note                                              open · 1 min
  Mira: @Claude propose a calmer green scale
```

`design-board inbox --watch` — for Claude Code's Monitor tool. Connects the WebSocket as `kind: "agent"`
(the board shows Claude online while it runs), prints the open requests once (skip with
`--new-only`), then one line per request key it has not printed yet, and never a line that is not a
request:

```json
{"type":"request","key":"thread:c-mh2k9x@m-mh2kb1","kind":"thread","id":"c-mh2k9x","page":"app","status":"open","text":"@Claude make this button use the primary token","author":"Alex","at":"2026-10-29T14:02:11.000Z","thread":{…},"frame":{"id":"planner--default--desktop--light--en","title":"Planner — Desktop · Light","url":"/planner","el":"1f","element":"button · Button · “Save”"},"link":"/#page=app&node=frame:planner--default--desktop--light--en&thread=c-mh2k9x","url":"http://127.0.0.1:4400/#page=app&node=frame:planner--default--desktop--light--en&thread=c-mh2k9x"}
```

It re-fetches `GET /api/inbox` on every `board` event (and every 30 s), reconnects with backoff, and
after a reconnect prints only keys it has not printed. Status lines (`[inbox] watching … as
Claude`) go to stderr.

The agent loop: `design-board inbox --watch` in Monitor → on a line, `design-board comment ack <id>` → do the
work (`design-board frame html`, `design-board proposal create --html`, `design-board tokens set` …) → `design-board comment reply
<id> "Done — …"`. The board shows "Claude is working on it" from the ack until the reply.

As built (agent bridge, additive to the above):

- `--url` is an alias of `--server`, `LOUPE_URL` of `LOUPE_SERVER`; `4443`, `localhost:4443` and a
  pasted board link all resolve to the origin. No config file is read.
- Without a push channel (an older server) `inbox --watch` polls the inbox every 3 s (no presence).
- `proposal get` / `create` / `update` remember each proposal's etag on this machine
  (`$TMPDIR/loupe-agent`, or `LOUPE_STATE_DIR`); `update` sends it as `If-Match` and refuses to run
  without a known version unless `--etag <etag>` or `--force` is given. `--as` reaches the server as
  `?author=` on the proposal PUT and `author` in the PATCH (title / notes).
- `tokens list --captured [--grep text]` lists the captured tokens (values per theme, usage);
  `--set` and `tokens set` accept a set's name as well as its id; `tokens set` validates `--theme`
  against tokens.json and warns when the token is not captured (it is added).
- `note add` also takes `--w` / `--h`; `comment ack` and `reply` accept inbox keys
  (`thread:c-…@m-…`); an id without a `c-`/`n-` prefix is tried as a thread, then as a note.
- `scripts/check-agent-bridge.ts` runs the whole CLI against an in-process server (synthetic data,
  password on) and asserts outputs and exit codes.

Running it from Claude Code: export `LOUPE_SERVER` (and `LOUPE_PASSWORD` when the board has one),
start `design-board inbox --watch` under the Monitor tool, and treat every stdout line as a request.

Deep links: `#page=<id>&node=<node id>&thread=<thread id>` — the app focuses the node and opens the
thread (`useDeepLinks` in `App.tsx`).

## 8. Compare view

**Approach: a synchronized split canvas.** `openCompare()` replaces the canvas area with 2–3 panes
side by side — default `Captured | <my active set>` or, with two or more sets, `Captured | Set A |
Set B`. Each pane is its own React Flow instance (own `ReactFlowProvider`) over the same laid-out
`nodes` of the current page, with:

- a header strip: the pane's token set picker ("Captured tokens ▾"), × to remove (min 2), + to add
  (max 3), and a close-compare button on the right of the last pane;
- the same camera: panes are equal width, so one transform shows the same world rect in each; a move
  in any pane is applied to the others in the same frame (guard flag against feedback). In compare
  mode `getCanvas()` returns a composite controller (setViewport moves every pane, `size()` is a pane);
- the same selection (store `selection`), outlined in every pane; hover from the layers panel too;
- its own token set: `PaneContext` (`src/app/compare/pane.ts`) gives node views the pane's
  `overrideCss` (live frames) and its re-rendered thumbnails (`frame@set` keys, `POST /api/render`
  with that set's CSS — the server caches by content); with no pane context the node views read the
  store as today;
- a share of the live-iframe budget: `LIVE_BUDGET` split across panes (8 → 4 + 4 or 3 + 3 + 2);
- frames cannot be entered in compare mode — double-click a frame → "Open in canvas with <set>":
  close compare, activate that pane's set, focus + enter the frame;
- comment pins in the first pane only (`CommentLayer` keeps one popover); presence cursors and
  selections in every pane (`<PresenceLayer/>` is mounted per pane).

Toggle: toolbar button `<CompareToggle/>` (lucide `Columns2`, label "Compare token sets") and
`Shift+C`. Compare state is per person (`localStorage["loupe:compare:<project>"]`) and part of
presence (`view`, `compare`), so following someone in compare mode opens the same panes.

**Measure before keeping it** (`scripts/make-scale-data.ts` writes a ~1,000-frame data root from the
demo fixture): pan/zoom frame time with 3 panes on the largest page. Keep the split canvas if p95 ≤
20 ms on the M-series Mac; otherwise fall back to per-frame columns (one canvas; each frame repeated
per set with `frame:<id>@<set>` node ids and a `tokenSet` field on the frame node — additive) and say
so with the numbers.

**Measured, and kept the split canvas.** `scripts/bench-compare.ts` against a real
data root (1,708 frames; largest page "App screens", 1,116 frames, two token sets), 1512×945 @2x,
headless Chromium 153 on Metal (Apple M4 Pro), 150 animation frames per run, one wheel event per frame:

| mode | gesture | fit (zoom 0.02) p95 / work p95 | mid (0.16) | close (0.64) |
|---|---|---|---|---|
| canvas | pan | 16.7 / 3.4 ms | 16.7 / 1.9 | 16.7 / 1.8 |
| canvas | zoom | 16.8 / 4.9 | 16.7 / 2.8 | 16.7 / 2.1 |
| 2 panes | pan | 16.7 / 5.5 | 16.7 / 2.8 | 16.8 / 1.8 |
| 2 panes | zoom | 16.8 / 9.9 | 16.8 / 2.7 | 16.7 / 2.8 |
| 3 panes | pan | 16.8 / 10.0 | 16.7 / 2.9 | 16.7 / 1.8 |
| 3 panes | zoom | 16.7 / 14.8 | 16.8 / 4.0 | 16.8 / 2.6 |

p95 = time between animation frames (16.7 ms = no dropped frame); work = main-thread time per frame.
No 3-pane run dropped a frame (0/150 over 33 ms). The worst case is the far-zoomed page in 3 panes
(~144 nodes per pane, 14.8 ms work p95), which still fits a 60 Hz frame. What keeps it there: panes
render only visible nodes, no new live frame mounts while the shared camera moves (what is live stays,
one more per pane per 120 ms once it rests), a zooming pane promotes its viewport layer instead of
re-rasterizing live documents at every step, and pane thumbnails are re-rendered only for visible
frames (480 px while small on screen, ≤ 960 px when large, at most a fixed number kept per set).

**Proposal vs source, one click**: `compareProposal(id)` goes to the Proposals page and fits the
source and the proposal side by side (they already sit next to each other there), selecting both.
Buttons: "Compare with source" in the Design panel's Proposal section (`<CompareWithSourceButton/>`)
and on a proposal node's caption.

## 8b. Side panels and the screens layout

- **Panels** (`shell/panels.tsx`, `UiSlice`): the left panel (Pages, Layers) and the right panel
  (Design, Tokens, Audit, Comments) collapse from a button in their headers, the toolbar buttons, or
  the keyboard — `⌘\` both, `⌥⌘[` left, `⌥⌘]` right (Ctrl / Ctrl+Alt elsewhere; listed in the `?`
  sheet). A collapsed panel leaves a slim handle at the canvas edge. Drag the inner edge to resize
  (left 200–420 px, right 272–480 px; double-click or Enter on the focused edge resets; arrows nudge).
  Pages and Layers fold independently. All of it is per person (`loupe:ui`). Below 1100 px of window
  width the right panel collapses on its own, below 760 px the left too; widening restores them; a
  panel opened by hand in a narrow window stays open; none of this is saved.
- **Stable canvas**: when the left panel opens, closes or resizes, the camera shifts by the same amount
  so nothing on the canvas moves on screen (the right edge does not move content). Presence reacts to
  `leftWidth` / `rightWidth` / collapsed changes (follow refits, the canvas size goes out).
- **Screens layout** (`pages/screens.ts` + `pages/flow-sections.ts`): sections still stack in one
  column when that fits well; a page much taller than wide flows its sections into columns (in order,
  top to bottom), and a section much taller than wide wraps its rows into sub-columns. Each variant is
  scored by the "fit all" zoom on a typical canvas, with bonuses when the section names (chips, ≥ 120 px
  wide) and the compact row labels (≥ 2.5 %, ≥ 96 px of room) stay legible. Row labels in later columns
  carry `LabelNodeData.roomLeft` and never spill over the column on their left (cramped ones hide).
  (`MIN_ZOOM` is now 1 %). Positions people dragged by hand
  (`board.positions`) are absolute and keep their old coordinates.

## 9. Performance (~1,000 frames)

- Nothing in presence touches the laid-out nodes or `board`: cursors live in their own store, each
  cursor element subscribes to one peer, positions move with CSS transforms.
- Selection outlines: one `Map(id → node)` per `nodes` change, ≤ 50 outlines per peer.
- Board events cost one conditional GET; `adoptRemote` already shares unchanged sub-trees (no
  relayout unless layout inputs changed). The server may cache board.json text + rev in memory
  (invalidated by its own writes and the watcher).
- Throttles: cursor 20 Hz, camera 2 Hz (10 Hz when followed/presenting), presence patches only for
  changed fields.
- Compare panes render only visible nodes (`onlyRenderVisibleElements`) and share the live budget.

## 10. Security model

| Threat | Answer |
|---|---|
| Someone on the LAN / tailnet opens the board | intended: open access while shared. Nothing listens beyond loopback until this Mac turns a share on; only this Mac can turn it on or off; an optional password gates every route incl. the WebSocket |
| Password guessing | per-key exponential lockout, global cap, 400 ms per failure, constant-time compare |
| Stolen cookie | HttpOnly (no JS), expires in 30 d; changing the password revokes every session; can't be brute-forced offline (server secret in the key) |
| DNS rebinding | Host allowlist following the active shares (loopback, shared IPs, MagicDNS, Bonjour); with a password, a rebinding host has no cookie |
| CSRF | SameSite=Lax + same-origin `Origin` + non-simple content types on writes |
| Cross-site WebSocket hijacking | `Origin` must equal `Host`; Lax cookie not sent cross-site |
| Script in board content | React text rendering; proposals sanitized server-side + script-free CSP |
| The render browser (SSRF) | fetches from this server only; other origins aborted; the frame CSP keeps viewers' iframes on this server too |
| A visitor posing as the agent / queuing work for it | agent writes, acks and agent sockets only from this Mac; every request stamped with its network; the inbox flags non-local requests |
| Terminal escapes in board text | stripped on the server and again by the CLI |
| A visitor wipes the board | rolling snapshots in `<outDir>/board-history`, `design-board board restore`; proposal trash; If-Match required from shared networks |
| The laptop moves to another network | the Wi-Fi share stops instead of following; VPN / VM interfaces are never shared |
| The render browser | internal token from loopback only, never sent to clients |
| Secrets in logs | password, cookie values and tokens are never printed |

Everyone who can reach a shared board (or has the password, when one is set) is trusted as an editor
(no roles). Names are self-declared.
