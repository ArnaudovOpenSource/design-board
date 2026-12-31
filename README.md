<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/icon-dark.png"><img src="docs/icon.png" width="128" alt=""></picture></p>
<h1 align="center">Design Board</h1>
<p align="center">Every screen, component and colour of your real web app on one canvas, where you can comment, try changes and compare.</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/app-dark.png">
  <img src="docs/screenshots/app-light.png" alt="A board with the screens of an app side by side: desktop and mobile, light and dark">
</picture>

Design files drift away from the app. Design Board starts from the app: it opens your running site, saves every screen you list (each state, size, theme and language) as a real page, and lays them out on a canvas like the ones in design tools. The pages stay real, so you can click into one, read its styles and change them.

*The app in the pictures is made up.*

## What it does

- **All screens at once**, in every size, theme and language you list, with the parts they are built from.
- **Colours, type, spacing and corners**, read from the app, with an audit of where they drift: near-duplicate colours, values outside the scale, weak contrast.
- **Try a change everywhere**: change a colour once and see it on every screen, then compare two sets side by side.
- **Edit a copy of a screen** next to the original.
- **Versions**: capture again and see what changed, in words and on the picture.
- **Comments and notes**, alone or with others on the same Wi-Fi or Tailscale.
- **Claude Code** can read comments that mention it, answer them and draw proposals, through the same command line tool.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/foundations-dark.png">
  <img src="docs/screenshots/foundations-light.png" alt="The page with the colours, type, corners, shadows and spacing found in the app">
</picture>

## Try it

You need [Node.js](https://nodejs.org) 22 or later and [pnpm](https://pnpm.io). It has been used on macOS only so far.

```bash
git clone https://github.com/ArnaudovOpenSource/design-board.git
cd design-board
pnpm install
pnpm exec playwright install chromium   # the browser that takes the pictures
pnpm build
pnpm demo                               # makes the made-up app, then opens its board
```

The board is at http://127.0.0.1:4400/. Press Ctrl+C to stop it.

## Use it on your app

Put a `design-board.config.mjs` in your project:

```js
export default {
  name: "My app",
  baseURL: "http://localhost:3000",
  viewports: {
    desktop: { width: 1440, height: 900 },
    mobile: { width: 390, height: 844, isMobile: true, hasTouch: true },
  },
  themes: { light: { colorScheme: "light", selector: ":root" } },
  defaults: { viewports: ["desktop", "mobile"] },
  pages: [
    { id: "overview", title: "Overview", kind: "overview" },
    { id: "foundations", title: "Foundations", kind: "foundations" },
    { id: "app", title: "App", kind: "screens" },
    { id: "audit", title: "Audit", kind: "audit" },
    { id: "proposals", title: "Proposals", kind: "proposals" },
  ],
  targets: [
    { id: "home", page: "app", section: "Public", title: "Home", path: "/" },
  ],
}
```

Start your app, then run these from the `design-board` folder:

```bash
node bin/design-board.mjs capture --config path/to/design-board.config.mjs
node bin/design-board.mjs serve   --config path/to/design-board.config.mjs
```

The captured pages go to `.loupe/` in your project: add it to `.gitignore`, since they hold whatever was on the screen. Comments, notes and edited copies are in `board.json` and `proposals/` next to the config.

Signing in, opening menus and dialogs, dark mode and languages are options in the same file: see [fixtures/demo.config.mjs](fixtures/demo.config.mjs) for an example and `LoupeConfig` in [src/shared/types.ts](src/shared/types.ts) for all of them. Steps you write run against your real app, so never let one submit, delete or pay.

Everything stays on your computer. Nothing is sent anywhere, and the board can only be reached from your own machine until you turn sharing on.

## Versions, choices, drawings

A capture never writes over a screen that changed: the old one stays as a version with its day.

```
design-board changes                                   what changed, in words
design-board versions [<screen>]                       earlier versions; "use <version>" makes one current again
design-board pick create "<title>" --option "A name=<screen or drawing>" --option "…" --screen <screen>
design-board selection                                 what the person has selected on the board: "this one"
design-board draw page.html --title "…" --brand brand.css --widths 1440,390
design-board reference <address> --beside <screen>     freeze a page of the web beside yours and measure both
design-board work set <screen> waiting                 todo, progress, waiting (approved is the person's)
```

Every command has `--help`.

## Collaboration

Several people and a Claude Code session can work on the same board at the same time: live avatars and
cursors, follow and present, comments and notes that sync in about a second, and a view that compares token
sets side by side. The full design is in [docs/COLLAB.md](docs/COLLAB.md).

### Sharing over Wi-Fi or Tailscale

`design-board serve` listens on this Mac only (`127.0.0.1`). The **Share** button in the toolbar turns sharing
on and off while the board runs:

- **Same Wi-Fi** listens on the Mac's Wi-Fi / Ethernet address (VPN and virtual-machine interfaces are
  never opened). The popover names the network ("192.168.1.0/24"); if the Mac joins another network
  (a café, a hotel) the share **stops by itself** and says so — turn it on again to share there.
- **Tailscale** listens on the Mac's tailnet address; the popover shows the short MagicDNS name
  (`my-mac:4400`), copies the full URL, and says when Tailscale is missing or stopped.
- Each row has copy buttons and a QR code for phones; "Connected" lists who is on and over which network.
- Only the Mac running the board can turn sharing on or off. Turning it off closes those connections.
- Start shared: `design-board serve --share wifi,tailscale` (or `--share wifi`, `--share tailscale`).

### Open access

No sign-in: whoever can reach a shared URL can view and edit. Your name and colour are kept in your
browser (they are not a login). `--password` still exists as an optional flag. What protects the board
without a password:

- a Host allowlist (DNS rebinding) and Origin checks on every write and on the WebSocket (other web
  sites cannot write to the board);
- frames and proposals run without scripts and can only load files from the board server — not from
  other hosts, so a proposal or a token value cannot reach your LAN or loopback services;
- text from the board is cleaned of terminal control characters before anyone's terminal shows it;
- **history**: board.json is snapshotted before it is overwritten (`<outDir>/board-history`), deleted
  proposals go to `<outDir>/proposals-trash`. `design-board board history` lists the snapshots and
  `design-board board restore <n>` puts one back (from this Mac only);
- unsaved edits are never lost silently: closing a tab with unsaved edits asks first, and the edits stay
  in the browser and come back on the next visit if they could not be saved.

### The agent inbox (Claude Code)

Mention `@Claude` in a comment or note (or assign it from the note toolbar) and it lands in the agent's
inbox:

```bash
design-board inbox                       # open requests
design-board inbox --watch               # one JSON line per new request (for Claude Code's Monitor tool)
design-board comment ack <id>            # the board shows "Claude is working on it"
design-board comment reply <id> "Done — …"
design-board note add / design-board proposal create|update / design-board tokens list|create|set / design-board frame html <id>
```

Only this Mac can act as the agent (connect as Claude, acknowledge or finish requests). Every request
says where it came from: one written on another device (Wi-Fi / Tailscale) is marked
"! from the shared Wi-Fi, not this Mac" (a `warning` field with `--watch`) — the agent checks with you
before acting on those. `--local-only` (or `LOUPE_AGENT_TRUST=local`) shows only requests written on
this Mac.

### Shortcuts

| | |
|---|---|
| Show / hide both side panels | ⌘\ |
| Pages & layers panel | ⌥⌘[ |
| Inspector panel (Design, Tokens, Audit, Comments) | ⌥⌘] |
| Zoom to fit / selection / 100 % | ⇧1 / ⇧2 / ⇧0 |
| Undo / redo board edits | ⌘Z / ⇧⌘Z |
| All shortcuts | ? |

Panels also collapse from the buttons in their headers and the slim handles at the canvas edges;
drag a panel's inner edge to resize it. Undo never reverts what a teammate changed after you — the
toast says when part of an undo stayed.

## Development

```bash
pnpm typecheck
pnpm check         # the checks that need no network
LOUPE_CONFIG=fixtures/demo.config.mjs pnpm dev
```

How it is built: [ARCHITECTURE.md](ARCHITECTURE.md). The project was first called Loupe, so that name is still in the code, in settings like `LOUPE_PASSWORD` and in the `.loupe` folder.

## Licence and credit

Copy it, study it, change it, build on it and sell what you make. In return, credit it where people can see it, and cite it if you publish something based on it:

> Design Board by Anton Arnaudov, Arnaudov Open Source
> https://github.com/ArnaudovOpenSource/design-board

The [licence](LICENSE) is the MIT text with that one condition added. Private use and study need no credit. For papers and articles, GitHub's "Cite this repository" button gives a ready citation.

Part of [Arnaudov Open Source](https://github.com/ArnaudovOpenSource).
