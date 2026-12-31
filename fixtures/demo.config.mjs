// Design Board demo project — "Taskly", a small synthetic task-management product.
//
// There is no live app behind this config: `baseURL` points nowhere on purpose and every
// prepare/run/login step is a no-op. The data root (./demo) is produced by
//   pnpm exec tsx scripts/make-demo-data.ts
// so the board app can be developed against realistic capture output before the capture engine
// exists. Paths are relative to this file (fixtures/).

/** @typedef {import("../src/shared/types").LoupeConfig} LoupeConfig */

const noop = async () => {}

/** @type {LoupeConfig} */
const config = {
  name: "Demo",
  baseURL: "http://localhost:9",
  // Fake source tree written by the generator (component files + source-audit findings).
  projectRoot: "./demo/_project",
  outDir: "./demo",
  boardFile: "./demo-board.json",
  proposalsDir: "./demo-proposals",

  viewports: {
    desktop: { width: 1440, height: 900, label: "Desktop" },
    mobile: { width: 390, height: 844, isMobile: true, hasTouch: true, label: "Mobile" },
  },
  themes: {
    light: { label: "Light", colorScheme: "light", selector: ":root", localStorage: { theme: "light" } },
    dark: { label: "Dark", colorScheme: "dark", selector: ".dark", localStorage: { theme: "dark" } },
  },
  locales: {
    en: { label: "English", prefix: "" },
    bg: { label: "Български", prefix: "/bg", cookies: [{ name: "NEXT_LOCALE", value: "bg" }] },
  },
  sessions: {
    guest: { label: "Guest" },
    member: { label: "Signed-in member", login: noop },
  },
  defaults: {
    viewports: ["desktop", "mobile"],
    themes: ["light", "dark"],
    locales: ["en", "bg"],
    session: "guest",
    settleMs: 0,
    maxFrameHeight: 6000,
    concurrency: 4,
  },
  hide: ["[data-nextjs-toast]", "#__next-build-watcher"],

  components: {
    scan: ["components/**/*.tsx"],
    primitiveGlobs: ["components/ui/**"],
    exclude: ["Providers", "ThemeProvider"],
  },

  pages: [
    { id: "overview", title: "Overview", kind: "overview", description: "What was captured and how to read the board." },
    { id: "foundations", title: "Foundations", kind: "foundations", description: "Color, type, radius and shadow tokens in light and dark." },
    { id: "components", title: "Components", kind: "components", description: "Every component variant found on the captured screens." },
    { id: "marketing", title: "Marketing site", kind: "screens", description: "Public pages." },
    { id: "app", title: "App", kind: "screens", description: "Signed-in product screens." },
    { id: "audit", title: "Audit", kind: "audit", description: "Where the design language drifts." },
    { id: "references", title: "References", kind: "references", description: "Inspiration and target look." },
    { id: "proposals", title: "Proposals", kind: "proposals", description: "Forked screens being reworked." },
  ],

  targets: [
    {
      id: "landing",
      page: "marketing",
      section: "Marketing",
      title: "Landing page",
      path: "/",
      session: "guest",
      fullPage: true,
      notes: "Long scrolling page: hero, features, testimonial, pricing, CTA.",
      tags: ["public"],
      prepare: noop,
      states: [
        {
          id: "signup-open",
          title: "Sign-up dialog open",
          fullPage: false,
          notes: "Opened from the hero CTA; body scroll is locked.",
          run: noop,
        },
      ],
    },
    {
      id: "board",
      page: "app",
      section: "Workspace",
      title: "Project board",
      path: "/board",
      session: "member",
      waitFor: "[data-slot=board]",
      fullPage: false,
      notes: "Kanban board; the To do column is scrolled.",
      tags: ["app", "core"],
      prepare: noop,
      states: [
        { id: "new-task", title: "New task dialog", notes: "Form filled in, not submitted.", run: noop },
      ],
    },
    {
      id: "inbox",
      page: "app",
      section: "Inbox",
      title: "Inbox",
      path: "/inbox",
      session: "member",
      fullPage: false,
      tags: ["app"],
      prepare: noop,
      states: [
        { id: "empty", title: "Empty inbox", notes: "Everything read.", run: noop },
      ],
    },
  ],

  references: [
    {
      id: "inspiration",
      title: "Inspiration",
      dir: "./demo/_refs-src",
      groupBy: "folder",
      notesFile: "_NOTES.txt",
      width: 390,
      page: "references",
    },
  ],

  audit: {
    sourceGlobs: ["components/**/*.tsx", "app/**/*.tsx"],
    ignoreGlobs: ["**/*.test.tsx"],
    spacingBase: 4,
  },
}

export default config
