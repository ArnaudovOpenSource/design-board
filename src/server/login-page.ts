/**
 * The login page HTML (docs/COLLAB.md §1): board chrome (dark tokens; light when the board's chrome
 * theme is light), Inter from /__loupe/auth/inter.woff2, Design Board mark, project name, one password field,
 * "Open board", an error / throttle line. Self-contained: no other external resources. The one inline
 * script (chrome theme, keeping the deep-link fragment in `next`, the throttle countdown) is allowed
 * by its hash in LOGIN_CSP — nothing else can run on the page.
 */
import { createHash } from "node:crypto"

export interface LoginPageOptions {
  project: string
  /** where to go after signing in (validated relative path) */
  next: string
  error?: string
  /** seconds until another attempt is accepted (429) */
  retryAfter?: number
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c)

/** Chrome theme from the board's own setting; the URL fragment (a deep link) rides along in `next`; a
 *  throttled form counts down before it can be sent again. */
const SCRIPT = `(function () {
  try {
    var ui = JSON.parse(localStorage.getItem("loupe:ui") || "null");
    if (ui && ui.uiTheme === "light") document.documentElement.setAttribute("data-ui", "light");
  } catch (e) {}
  document.addEventListener("DOMContentLoaded", function () {
    var form = document.querySelector("form");
    if (!form) return;
    var next = form.elements.namedItem("next");
    if (next && location.hash && next.value.indexOf("#") < 0) next.value += location.hash;
    var left = Number(form.getAttribute("data-retry")) || 0;
    var button = form.querySelector("button");
    var line = document.getElementById("err");
    if (left > 0 && button) {
      button.disabled = true;
      var timer = setInterval(function () {
        left--;
        if (left > 0) { if (line) line.textContent = "Too many attempts \\u2014 try again in " + left + " s"; return; }
        clearInterval(timer);
        button.disabled = false;
        if (line) line.textContent = "";
      }, 1000);
    }
    form.addEventListener("submit", function () { if (button) { button.disabled = true; button.textContent = "Opening\\u2026"; } });
  });
})();`

/** Content-Security-Policy of the login page: only its own script (by hash), inline styles and the font. */
export const LOGIN_CSP = [
  "default-src 'none'",
  `script-src 'sha256-${createHash("sha256").update(SCRIPT).digest("base64")}'`,
  "style-src 'unsafe-inline'",
  "font-src 'self'",
  "img-src 'self' data:",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
].join("; ")

const CSS = `
@font-face { font-family: "Inter Variable"; src: url(/__loupe/auth/inter.woff2) format("woff2"); font-weight: 100 900; font-display: swap; }
:root, [data-ui="dark"] {
  --mark-tile: #17161f; --mark-line: rgb(255 255 255 / 0.18);
  --canvas: #1e1e1e; --panel: #2c2c2c; --panel-2: #252525; --line: #383838; --line-strong: #4b4b4b;
  --fg: #f2f2f2; --fg-2: #b3b3b3; --fg-3: #9a9a9a; --accent: #0d99ff; --accent-fill: #0b78c9; --accent-fill-hover: #0a6fbd;
  --danger: #f3604a; --on-accent: #fff;
  --shadow-pop: 0 0 0 1px rgb(0 0 0 / 0.35), 0 10px 32px rgb(0 0 0 / 0.5), 0 2px 6px rgb(0 0 0 / 0.3);
  color-scheme: dark;
}
[data-ui="light"] {
  --mark-tile: #f3f1fb; --mark-line: rgb(30 30 60 / 0.14);
  --canvas: #f3f3f3; --panel: #ffffff; --panel-2: #f5f5f5; --line: #e6e6e6; --line-strong: #d0d0d0;
  --fg: #1f1f1f; --fg-2: #5e5e5e; --fg-3: #6e6e6e; --danger: #dc3b23;
  --shadow-pop: 0 0 0 1px rgb(0 0 0 / 0.07), 0 10px 32px rgb(0 0 0 / 0.13), 0 2px 6px rgb(0 0 0 / 0.06);
  color-scheme: light;
}
* { box-sizing: border-box; }
html, body { height: 100%; margin: 0; }
body {
  display: grid; place-items: center; padding: 24px; background: var(--canvas); color: var(--fg);
  font: 11px/16px "Inter Variable", "Inter", ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
  font-feature-settings: "cv11", "ss03"; -webkit-font-smoothing: antialiased;
}
main { width: 320px; max-width: 100%; border-radius: 12px; background: var(--panel); box-shadow: var(--shadow-pop); overflow: hidden; }
.head { display: flex; align-items: center; gap: 8px; height: 48px; padding: 0 20px; border-bottom: 1px solid var(--line); }
.head svg { flex: none; }
.brand { display: flex; min-width: 0; align-items: baseline; gap: 6px; font-size: 12px; }
.brand b { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
.brand span { color: var(--fg-3); }
.brand i { font-style: normal; color: var(--fg-2); white-space: nowrap; }
form { padding: 18px 20px 20px; }
h1 { margin: 0 0 4px; font-size: 13px; line-height: 18px; font-weight: 600; letter-spacing: -0.003em; }
.hint { margin: 0 0 16px; color: var(--fg-2); }
label { display: block; margin-bottom: 6px; color: var(--fg-2); font-weight: 500; }
.field {
  display: flex; align-items: center; gap: 8px; height: 32px; padding: 0 10px; border-radius: 6px;
  background: var(--panel-2); border: 1px solid var(--line-strong); color: var(--fg-3);
  transition: border-color 100ms, box-shadow 100ms;
}
.field:focus-within { border-color: var(--accent); box-shadow: 0 0 0 1px var(--accent); color: var(--fg-2); }
.field.invalid { border-color: var(--danger); }
.field.invalid:focus-within { box-shadow: 0 0 0 1px var(--danger); }
input[type="password"] {
  flex: 1; min-width: 0; height: 100%; padding: 0; border: 0; outline: 0; background: transparent;
  color: var(--fg); font: inherit; font-size: 12px; letter-spacing: 0.04em;
}
.error { min-height: 16px; margin: 8px 0 0; color: var(--danger); }
button {
  display: flex; align-items: center; justify-content: center; gap: 6px; width: 100%; height: 32px; margin-top: 10px;
  border: 0; border-radius: 6px; background: var(--accent-fill); color: var(--on-accent);
  font: inherit; font-size: 12px; font-weight: 500; cursor: pointer; transition: background-color 100ms;
}
button:hover { background: var(--accent-fill-hover); }
button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
button:disabled { opacity: 0.5; cursor: default; }
`

/** The Design Board mark (same drawing as shell/ui.tsx BoardMark). */
const MARK = `<svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true"><defs><linearGradient id="lp-mark-c" x1="0" y1="0" x2=".7" y2="1"><stop offset="0" stop-color="#f6b26b"/><stop offset=".6" stop-color="#ee4a6b"/><stop offset="1" stop-color="#e2409a"/></linearGradient><linearGradient id="lp-mark-s" x1=".7" y1="0" x2=".3" y2="1"><stop offset="0" stop-color="#bd6bf7"/><stop offset="1" stop-color="#5a35e6"/></linearGradient><linearGradient id="lp-mark-t" x1="0" y1="1" x2=".8" y2=".2"><stop offset="0" stop-color="#5fd4fb"/><stop offset="1" stop-color="#3f7df6"/></linearGradient></defs><rect width="20" height="20" rx="4.5" fill="var(--mark-tile)"/><rect x=".25" y=".25" width="19.5" height="19.5" rx="4.25" fill="none" stroke="var(--mark-line)" stroke-width=".5"/><rect x="8.6" y="5.2" width="9.6" height="9.4" rx="2.3" fill="url(#lp-mark-s)"/><circle cx="7.1" cy="7.6" r="5.3" fill="url(#lp-mark-c)" fill-opacity=".88"/><path d="M8.3 9.8 12.2 16.2H4.4Z" fill="url(#lp-mark-t)" stroke="url(#lp-mark-t)" stroke-width="2.2" stroke-linejoin="round"/></svg>`

/** lucide "lock-keyhole" at 14 px. */
const LOCK = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="16" r="1"/><rect x="3" y="10" width="18" height="12" rx="2"/><path d="M7 10V7a5 5 0 0 1 10 0v3"/></svg>`

export function loginPage(opts: LoginPageOptions): string {
  const project = opts.project || "Design Board"
  const retry = opts.retryAfter && opts.retryAfter > 0 ? Math.ceil(opts.retryAfter) : 0
  const invalid = !!opts.error
  return `<!doctype html>
<html lang="en" data-ui="dark">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Sign in · ${esc(project)} — Design Board</title>
<script>${SCRIPT}</script>
<style>${CSS}</style>
</head>
<body>
<main>
  <div class="head">${MARK}<div class="brand"><b>${esc(project)}</b><span>/</span><i>Design Board</i></div></div>
  <form method="post" action="/__loupe/login"${retry ? ` data-retry="${retry}"` : ""}>
    <h1>Sign in to the board</h1>
    <p class="hint">This board is protected with a password. Ask the person who shared the link.</p>
    <input type="hidden" name="next" value="${esc(opts.next)}">
    <label for="pw">Password</label>
    <div class="field${invalid ? " invalid" : ""}">${LOCK}<input id="pw" type="password" name="password" autocomplete="current-password" autofocus required${invalid ? ' aria-invalid="true"' : ""} aria-describedby="err"></div>
    <p class="error" id="err" role="alert">${opts.error ? esc(opts.error) : ""}</p>
    <button type="submit">Open board</button>
  </form>
</main>
</body>
</html>
`
}
