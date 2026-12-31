/**
 * Assertions for open access and runtime sharing (docs/COLLAB.md §1): `design-board serve` in-process on a
 * tiny synthetic data root, no password. Turns the Wi-Fi and Tailscale shares on and off and fetches the
 * board through the real LAN / tailnet addresses, MagicDNS and Bonjour names; checks the Host
 * allowlist follows the shares, cross-site writes and WebSocket upgrades are refused, a peer that is
 * not this Mac (or a forwarded request) cannot toggle sharing, and `share` at start works.
 *   pnpm exec tsx scripts/check-share.ts [--port 4441]
 * A network that is unavailable on this machine (no Wi-Fi, Tailscale stopped) is skipped with a note.
 * Writes nothing outside its temp dir; the port must be free, and every share is off when it ends.
 */
import assert from "node:assert/strict"
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises"
import { request, type IncomingMessage, type ServerResponse } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Readable } from "node:stream"
import WebSocket from "ws"
import { loadConfig } from "../src/cli/config"
import { startServer, type StartedServer } from "../src/server/index"
import type { ShareStatus } from "../src/shared/types"

const portArg = process.argv.indexOf("--port")
const PORT = portArg > 0 ? Number(process.argv[portArg + 1]) : 4441
const LOCAL = `http://127.0.0.1:${PORT}`

let passed = 0
const ok = (what: string) => {
  passed++
  console.log(`  ✓ ${what}`)
}
const skip = (what: string) => console.log(`  – ${what}`)

interface Res {
  status: number
  body: string
  json<T = unknown>(): T
}

/** One request; `url` names where to connect, `host` overrides the Host header. Rejects on a refused connection. */
function fetchRaw(url: string, opts: { method?: string; headers?: Record<string, string>; body?: string; host?: string } = {}): Promise<Res> {
  return new Promise((resolveReq, reject) => {
    const u = new URL(url)
    const headers: Record<string, string> = { ...opts.headers }
    if (opts.host) headers.Host = opts.host
    if (opts.body !== undefined) headers["Content-Length"] = String(Buffer.byteLength(opts.body))
    const req = request({ host: u.hostname, port: u.port, path: u.pathname + u.search, method: opts.method ?? "GET", headers, timeout: 4000, agent: false }, (res) => {
      let body = ""
      res.setEncoding("utf8")
      res.on("data", (c: string) => (body += c))
      res.on("end", () => resolveReq({ status: res.statusCode ?? 0, body, json: <T>() => JSON.parse(body) as T }))
    })
    req.on("timeout", () => req.destroy(new Error("timeout")))
    req.on("error", reject)
    if (opts.body !== undefined) req.write(opts.body)
    req.end()
  })
}

async function refused(url: string): Promise<boolean> {
  try {
    await fetchRaw(url)
    return false
  } catch (err) {
    return ["ECONNREFUSED", "ECONNRESET", "EHOSTUNREACH"].includes((err as NodeJS.ErrnoException).code ?? "") || /timeout/.test(String(err))
  }
}

const toggle = (body: Record<string, boolean>, origin = LOCAL) =>
  fetchRaw(`${LOCAL}/__loupe/api/share`, { method: "POST", headers: { "Content-Type": "application/json", Origin: origin }, body: JSON.stringify(body) })

/** Calls the share handler with a request that claims to come from `remote` to `local` (a peer that is not this Mac). */
async function handleAs(server: StartedServer, remote: string, local: string, method: string, body?: string, headers: Record<string, string> = {}): Promise<{ status: number; json: Record<string, unknown> }> {
  const req = Object.assign(Readable.from(body ? [Buffer.from(body)] : []), {
    method,
    url: "/__loupe/api/share",
    headers: { host: `${local}:${PORT}`, "content-type": "application/json", origin: `http://${local}:${PORT}`, ...(body ? { "content-length": String(Buffer.byteLength(body)) } : {}), ...headers },
    socket: { remoteAddress: remote, localAddress: local },
  }) as unknown as IncomingMessage
  let status = 0
  let text = ""
  const res: { headersSent: boolean; writeHead(s: number): unknown; setHeader(): void; end(t?: string): void } = {
    headersSent: false,
    writeHead(s: number) {
      status = s
      res.headersSent = true
      return res
    },
    setHeader() {},
    end(t?: string) {
      text = t ?? ""
    },
  }
  await server.share.handle(req, res as unknown as ServerResponse)
  return { status, json: JSON.parse(text || "{}") as Record<string, unknown> }
}

function wsOpen(url: string, origin: string): Promise<WebSocket> {
  return new Promise((resolveWs, reject) => {
    const ws = new WebSocket(url, { origin })
    ws.once("open", () => resolveWs(ws))
    ws.once("error", reject)
    ws.once("unexpected-response", (_req, res) => reject(new Error(`HTTP ${res.statusCode}`)))
  })
}

const dir = await mkdtemp(join(tmpdir(), "loupe-share-check-"))
process.env.LOUPE_SESSION_KEY_FILE = join(dir, "session.key")
delete process.env.LOUPE_PASSWORD
const data = join(dir, "data")
await mkdir(data, { recursive: true })
const configFile = join(dir, "loupe.config.mjs")
await writeFile(
  configFile,
  `export default { name: "Share check", baseURL: "http://localhost:9", projectRoot: ${JSON.stringify(dir)}, outDir: ${JSON.stringify(data)}, envFiles: [],
  boardFile: ${JSON.stringify(join(dir, "board.json"))}, proposalsDir: ${JSON.stringify(join(dir, "proposals"))},
  viewports: { desktop: { label: "Desktop", width: 1440, height: 900 } },
  themes: { light: { label: "Light", colorScheme: "light", selector: ":root" } },
  pages: [{ id: "app", title: "App", kind: "screens" }], targets: [] }\n`,
)
const config = await loadConfig(configFile)

let server: StartedServer | null = null
try {
  console.log(`check-share on ${LOCAL}`)
  server = await startServer(config, { port: PORT })
  assert.equal(server.auth, false)
  ok("open access: no password by default")

  let st = (await fetchRaw(`${LOCAL}/__loupe/api/share`)).json<ShareStatus>()
  assert.equal(st.canManage, true)
  assert.equal(st.wifi.enabled, false)
  assert.equal(st.tailscale.enabled, false)
  ok("starts on loopback only; this Mac may manage sharing")

  const state = await fetchRaw(`${LOCAL}/__loupe/api/state`)
  assert.equal(state.status, 200)
  ok("the board API answers without signing in")

  // ── the Host allowlist without shares
  assert.equal((await fetchRaw(`${LOCAL}/`, { host: `evil.example:${PORT}` })).status, 403)
  assert.equal((await fetchRaw(`${LOCAL}/__loupe/api/state`, { host: `evil.example:${PORT}` })).status, 403)
  ok("DNS rebinding: a foreign Host is refused (app shell and API)")

  // ── cross-site writes
  assert.equal((await fetchRaw(`${LOCAL}/__loupe/api/board`, { method: "PUT", headers: { "Content-Type": "application/json", Origin: "http://evil.example" }, body: "{}" })).status, 403)
  assert.equal((await toggle({ wifi: true }, "http://evil.example")).status, 403)
  assert.equal((await fetchRaw(`${LOCAL}/__loupe/api/share`, { method: "POST", headers: { "Content-Type": "text/plain" }, body: '{"wifi":true}' })).status, 415)
  ok("cross-site writes are refused (foreign Origin, simple content type)")

  // ── who may toggle
  const lan = st.wifi.urls[0] ? new URL(st.wifi.urls[0].url).hostname : "192.168.1.10"
  const foreign = await handleAs(server, "192.168.1.250", lan, "POST", '{"wifi":true}')
  assert.equal(foreign.status, 403)
  assert.equal((await handleAs(server, "192.168.1.250", lan, "GET")).json.canManage, false)
  assert.equal((await handleAs(server, "100.70.1.2", "100.112.0.1", "POST", '{"tailscale":true}')).status, 403)
  ok("a peer on the network sees the URLs but cannot turn sharing on or off")
  const tunneled = await fetchRaw(`${LOCAL}/__loupe/api/share`, { method: "POST", headers: { "Content-Type": "application/json", "X-Forwarded-For": "8.8.8.8" }, body: '{"wifi":true}' })
  assert.equal(tunneled.status, 403)
  ok("a forwarded request (tunnel on loopback) cannot toggle sharing either")

  // ── Wi-Fi
  if (st.wifi.available) {
    const res = await toggle({ wifi: true })
    assert.equal(res.status, 200)
    st = res.json<ShareStatus>()
    assert.equal(st.wifi.enabled, true, st.wifi.error)
    for (const u of st.wifi.urls) {
      const r = await fetchRaw(u.url).catch((e: unknown) => ({ status: String(e) }))
      if (u.label === "Bonjour" && r.status !== 200) {
        skip(`Bonjour name did not resolve here (${u.url}) — ${r.status}`)
        continue
      }
      assert.equal(r.status, 200, `${u.url} → ${r.status}`)
    }
    ok(`Wi-Fi on: the board answers at ${st.wifi.urls.map((u) => u.url).join(", ")}`)
    assert.equal((await fetchRaw(`http://${lan}:${PORT}/`, { host: `evil.example:${PORT}` })).status, 403)
    ok("Wi-Fi on: a foreign Host on the LAN address is still refused")

    // a WebSocket that came in over the LAN is cut when the share stops
    const ws = await wsOpen(`ws://${lan}:${PORT}/__loupe/ws`, `http://${lan}:${PORT}`)
    await assert.rejects(wsOpen(`ws://${lan}:${PORT}/__loupe/ws`, "http://evil.example"))
    ok("WebSocket over the LAN opens same-origin; a cross-site upgrade is refused")
    const closed = new Promise<void>((r) => ws.once("close", () => r()))
    assert.equal((await toggle({ wifi: false })).json<ShareStatus>().wifi.enabled, false)
    await closed
    for (const u of st.wifi.urls.filter((x) => x.label !== "Bonjour")) assert.ok(await refused(u.url), `${u.url} still answers`)
    assert.equal((await fetchRaw(`${LOCAL}/`, { host: `${lan}:${PORT}` })).status, 403)
    ok("Wi-Fi off: the LAN address refuses, its WebSocket closed, its Host is no longer allowed")
  } else skip(`Wi-Fi: ${st.wifi.note ?? "unavailable"} — skipped`)

  // ── Tailscale
  if (st.tailscale.available) {
    const res = await toggle({ tailscale: true })
    st = res.json<ShareStatus>()
    assert.equal(st.tailscale.enabled, true, st.tailscale.error)
    for (const u of st.tailscale.urls) assert.equal((await fetchRaw(u.url)).status, 200, u.url)
    ok(`Tailscale on: the board answers at ${st.tailscale.urls.map((u) => u.url).join(", ")}`)
    assert.equal((await toggle({ tailscale: false })).json<ShareStatus>().tailscale.enabled, false)
    for (const u of st.tailscale.urls) assert.ok(await refused(u.url), `${u.url} still answers`)
    ok("Tailscale off: the tailnet IP and MagicDNS name refuse")
  } else skip(`Tailscale: ${st.tailscale.note ?? "unavailable"} — skipped`)

  await server.close()
  server = null

  // ── share at start (`design-board serve --share wifi,tailscale`)
  server = await startServer(config, { port: PORT, share: ["wifi", "tailscale"] })
  st = await server.share.status()
  if (st.wifi.available) assert.equal(st.wifi.enabled, true)
  if (st.tailscale.available) assert.equal(st.tailscale.enabled, true)
  ok("share at start turns the available networks on")
  await server.close()
  server = null
  if (st.wifi.available) assert.ok(await refused(st.wifi.urls[0].url))
  ok("closing the server closes the shared listeners")

  // ── with a password: still optional, still works on loopback
  server = await startServer(config, { port: PORT, password: "check-share-password" })
  assert.equal(server.auth, true)
  assert.equal((await fetchRaw(`${LOCAL}/__loupe/api/state`)).status, 401)
  ok("a password stays optional: with one the API needs a session")
  await server.close()
  server = null

  console.log(`check-share: ${passed} passed`)
} finally {
  if (server) await server.close()
  await rm(dir, { recursive: true, force: true })
}
