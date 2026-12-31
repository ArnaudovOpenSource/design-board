/**
 * `design-board serve [--port 4400] [--host [addr]] [--share wifi,tailscale] [--password <pw>] [--open]`
 * (docs/COLLAB.md §1).
 *
 * Open access by default: whoever can reach the board can edit it. The server listens on loopback;
 * `--share` (or the toolbar's Share button, from this Mac) also listens on the Wi-Fi / Tailscale
 * address on the same port. `--host` alone = every interface (0.0.0.0, always shared). A password is
 * optional (`LOUPE_PASSWORD`, or `--password` — the flag wins, but shows up in `ps`): then every route,
 * the WebSocket included, needs a session. The password is never printed or logged.
 */
import type { ResolvedConfig, ShareChannel, ShareKind } from "../shared/types"
import { SHARE_KINDS } from "../shared/types"
import { startServer, type StartedServer } from "../server/index"

export type CliFlags = Map<string, string | true>

const str = (v: string | true | undefined): string | undefined => (typeof v === "string" ? v : undefined)

export async function runServe(config: ResolvedConfig, flags: CliFlags): Promise<number> {
  const port = parseInt(str(flags.get("port")) ?? "4400", 10)
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    console.error(`[serve] --port must be a port number (got ${str(flags.get("port"))})`)
    return 1
  }
  const hostFlag = flags.get("host")
  const host = hostFlag === true ? "0.0.0.0" : (str(hostFlag)?.trim() || "127.0.0.1")
  const passwordFlag = flags.get("password")
  if (passwordFlag === true) {
    console.error("[serve] --password needs a value — or set LOUPE_PASSWORD (an environment variable stays out of `ps`)")
    return 1
  }
  // never printed or logged; the flag wins over the env var
  const password = passwordFlag || process.env.LOUPE_PASSWORD || undefined
  if (password && password.length < 8) console.warn("[serve] ! the password is shorter than 8 characters — anyone who can reach the port can try to guess it")
  if (typeof passwordFlag === "string") console.warn("[serve] ! --password is visible to other users of this machine (ps); LOUPE_PASSWORD is not")

  const shareFlag = flags.get("share")
  let share: ShareKind[] = []
  if (shareFlag !== undefined) {
    const parts = shareFlag === true ? [...SHARE_KINDS] : shareFlag.split(",").map((p) => p.trim().toLowerCase()).filter(Boolean)
    const map: Record<string, ShareKind> = { wifi: "wifi", "wi-fi": "wifi", lan: "wifi", tailscale: "tailscale", ts: "tailscale" }
    for (const p of parts) {
      const k = p === "all" ? null : map[p]
      if (p === "all") share = [...SHARE_KINDS]
      else if (!k) {
        console.error(`[serve] --share takes wifi, tailscale or both (wifi,tailscale) — got "${p}"`)
        return 1
      } else if (!share.includes(k)) share.push(k)
    }
  }

  const server = await startServer(config, { port, host, open: flags.has("open"), password, share })
  await printBanner(config, server, share)

  await new Promise<void>((resolve) => {
    const stop = () => {
      void server.close().finally(resolve)
    }
    process.once("SIGINT", stop)
    process.once("SIGTERM", stop)
  })
  return 0
}

/**
 * [serve] Taskly board — open access
 *           local      http://localhost:4400/
 *           wi-fi      http://192.168.1.20:4400/    (en0)
 *                      http://my-mac.local:4400/
 *           tailscale  http://my-mac.tail1234.ts.net:4400/
 *                      http://100.64.0.10:4400/
 *           data       /…/.loupe
 */
async function printBanner(config: ResolvedConfig, server: StartedServer, asked: ShareKind[]): Promise<void> {
  const lines = [`[serve] ${config.name} board — ${server.auth ? "password required" : "open access"}`]
  const pad = " ".repeat(10)
  const row = (label: string, url: string, note = "") => `${pad}${label.padEnd(11)}${url}${note}`.trimEnd()
  const [local, ...network] = server.urls
  if (local) lines.push(row("local", local.url))
  const status = await server.share.status()
  if (status.everywhere) {
    // --host 0.0.0.0: every interface is reachable
    network.forEach((u, i) => lines.push(row(i === 0 ? "network" : "", u.url, u.label === "mdns" ? "" : `    (${u.label})`)))
  } else {
    const show = (ch: ShareChannel, label: string) => {
      if (ch.enabled) ch.urls.forEach((u, i) => lines.push(row(i === 0 ? label : "", u.url, /^(en|eth|wl|bridge)/.test(u.label) ? `    (${u.label})` : "")))
      else if (asked.includes(ch.kind)) lines.push(row(label, `not shared — ${ch.error ?? ch.note ?? "no address"}`))
    }
    show(status.wifi, "wi-fi")
    show(status.tailscale, "tailscale")
  }
  lines.push(row("data", config.outDir))
  if (!status.everywhere && !status.wifi.enabled && !status.tailscale.enabled) lines.push(`${pad}this Mac only — share from the toolbar (Share) or start with --share wifi,tailscale`)
  else if (!server.auth) lines.push(`${pad}anyone who can open these addresses can edit the board`)
  console.log(lines.join("\n"))
}
