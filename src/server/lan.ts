/**
 * The networks a board can be shared on (docs/COLLAB.md §1): the Mac's private LAN addresses
 * ("Same Wi-Fi"), its Tailscale address + MagicDNS name, and the Bonjour name. Also the URL list
 * `design-board serve --host` prints.
 */
import { execFile } from "node:child_process"
import { existsSync } from "node:fs"
import { hostname, networkInterfaces } from "node:os"

export interface LanAddress {
  url: string
  /** "en0", "tailscale", "mdns" */
  label: string
}

/** 100.64.0.0/10 (Tailscale's CGNAT range). */
export function isTailscaleIp(ip: string): boolean {
  const m = /^100\.(\d+)\./.exec(ip)
  return !!m && Number(m[1]) >= 64 && Number(m[1]) <= 127
}

/** 10/8, 172.16/12, 192.168/16. */
export function isPrivateIp(ip: string): boolean {
  const p = ip.split(".").map(Number)
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false
  return p[0] === 10 || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) || (p[0] === 192 && p[1] === 168)
}

/** Non-internal IPv4 addresses (Tailscale ones labelled) and <hostname>.local, for a server on `port`. */
export function lanAddresses(port: number): LanAddress[] {
  const out: LanAddress[] = []
  for (const [name, list] of Object.entries(networkInterfaces())) {
    for (const ni of list ?? []) {
      if (ni.internal || ni.family !== "IPv4") continue
      out.push({ url: `http://${ni.address}:${port}/`, label: isTailscaleIp(ni.address) ? "tailscale" : name })
    }
  }
  const b = bonjourName()
  if (b) out.push({ url: `http://${b}:${port}/`, label: "mdns" })
  return out
}

export interface IfaceAddress {
  ip: string
  iface: string
  netmask?: string
}

/**
 * Physical Wi-Fi / Ethernet interfaces: en* on macOS (eth*, wlan*, wl*, enp…/wlp… on Linux). VPN
 * tunnels (utun*, ppp*, ipsec*), VM and container bridges (bridge*, vmnet*, docker*, vboxnet*) also
 * carry private addresses, but "Same Wi-Fi" must not open the board to a whole corporate VPN or VM net.
 */
export const isLanInterface = (name: string) => /^(en\d|eth\d|wlan\d|wl[a-z0-9]|enp|eno|ens|enx|wlp)/.test(name)

/** The Mac's private IPv4 addresses on Wi-Fi / Ethernet ("Same Wi-Fi"): not loopback, not Tailscale,
 *  not link-local, and not VPN or virtual-machine interfaces (isLanInterface). */
export function wifiAddresses(): IfaceAddress[] {
  const out: IfaceAddress[] = []
  try {
    for (const [iface, list] of Object.entries(networkInterfaces())) {
      if (!isLanInterface(iface)) continue
      for (const ni of list ?? []) {
        if (ni.internal || ni.family !== "IPv4" || !isPrivateIp(ni.address)) continue
        out.push({ ip: ni.address, iface, netmask: ni.netmask })
      }
    }
  } catch {
    // no interfaces: nothing to share on
  }
  return out.sort((a, b) => a.iface.localeCompare(b.iface) || a.ip.localeCompare(b.ip))
}

/** "192.168.0.0/22" for 192.168.1.20 / 255.255.252.0. */
export function subnetOf(ip: string, netmask: string | undefined): string {
  const a = ip.split(".").map(Number)
  const m = (netmask ?? "255.255.255.0").split(".").map(Number)
  if (a.length !== 4 || m.length !== 4) return ip
  const bits = m.reduce((n, o) => n + (o >>> 0).toString(2).replace(/0/g, "").length, 0)
  return `${a.map((o, i) => o & m[i]).join(".")}/${bits}`
}

export interface LanNetwork {
  /** identity of the network: the subnets, plus the router's hardware address when it can be read */
  id: string
  /** what the person sees: "192.168.0.0/22" */
  label: string
  subnets: string[]
  /** the default router's MAC ("5c:e9:31:90:df:b8"), when known — tells two networks with the same
   *  subnet apart (home and café are both 192.168.1.0/24 surprisingly often) */
  router?: string
}

function run(bin: string, args: string[]): Promise<string> {
  return new Promise((done) => {
    execFile(bin, args, { timeout: 2000, maxBuffer: 256 * 1024 }, (_err, stdout) => done(String(stdout ?? "")))
  })
}

/** The router's MAC on the default route (macOS: route + arp), or undefined. */
async function routerMac(): Promise<string | undefined> {
  if (process.platform !== "darwin") return undefined
  const route = await run("/sbin/route", ["-n", "get", "default"])
  const gw = /gateway:\s*([0-9.]+)/.exec(route)?.[1]
  if (!gw) return undefined
  const parse = (text: string) => /\bat\s+([0-9a-f]{1,2}(?::[0-9a-f]{1,2}){5})\b/i.exec(text)?.[1]?.toLowerCase()
  let mac = parse(await run("/usr/sbin/arp", ["-n", gw]))
  if (!mac) {
    // the ARP entry expired: one ping refreshes it
    await run("/sbin/ping", ["-c", "1", "-t", "1", "-q", gw])
    mac = parse(await run("/usr/sbin/arp", ["-n", gw]))
  }
  return mac
}

/** The Wi-Fi / Ethernet network this Mac is on now (null without a LAN address). */
export async function currentLanNetwork(addrs: IfaceAddress[] = wifiAddresses()): Promise<LanNetwork | null> {
  if (!addrs.length) return null
  const subnets = [...new Set(addrs.map((a) => subnetOf(a.ip, a.netmask)))].sort()
  const router = await routerMac().catch(() => undefined)
  return { id: `${subnets.join(",")}${router ? `@${router}` : ""}`, label: subnets.join(", "), subnets, ...(router ? { router } : {}) }
}

/** Is `now` the network a share was turned on for? Subnets must match; routers too when both are known. */
export function sameLanNetwork(was: LanNetwork, now: LanNetwork): boolean {
  if (was.subnets.join(",") !== now.subnets.join(",")) return false
  return !was.router || !now.router || was.router === now.router
}

/** "my-mac.local" — the Bonjour name other Macs and phones on the LAN resolve. */
export function bonjourName(): string | null {
  try {
    const h = hostname().trim()
    if (!h || !/^[A-Za-z0-9.-]+$/.test(h)) return null
    return h.endsWith(".local") ? h : `${h}.local`
  } catch {
    return null
  }
}

export interface TailscaleInfo {
  /** the CLI was found (or a tailnet address exists) */
  installed: boolean
  /** connected to the tailnet (BackendState "Running") */
  running: boolean
  /** "Running", "Stopped", "NeedsLogin", … (CLI) */
  state?: string
  /** this Mac's tailnet IPv4 */
  ip?: string
  /** MagicDNS name without the trailing dot: "my-mac.tail1234.ts.net" */
  dnsName?: string
  /** why it cannot be shared on */
  note?: string
}

const TAILSCALE_BINARIES = ["tailscale", "/usr/local/bin/tailscale", "/opt/homebrew/bin/tailscale", "/Applications/Tailscale.app/Contents/MacOS/Tailscale"]

type RunResult = { ok: true; out: string } | { ok: false; missing: boolean; out: string }

function runTailscale(bin: string): Promise<RunResult> {
  return new Promise((resolveRun) => {
    execFile(bin, ["status", "--json"], { timeout: 3000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
      if (!err) return resolveRun({ ok: true, out: String(stdout) })
      const code = (err as NodeJS.ErrnoException).code
      // `tailscale status --json` exits non-zero when stopped but may still print the JSON
      resolveRun({ ok: false, missing: code === "ENOENT" || code === "EACCES", out: String(stdout ?? "") })
    })
  })
}

function tailnetInterfaceIp(): string | undefined {
  try {
    for (const list of Object.values(networkInterfaces())) for (const ni of list ?? []) if (ni.family === "IPv4" && isTailscaleIp(ni.address)) return ni.address
  } catch {
    // ignore
  }
  return undefined
}

interface TailscaleStatusJson {
  BackendState?: string
  Self?: { DNSName?: string; TailscaleIPs?: string[] }
}

const NOT_RUNNING = "Tailscale is not running — start it from the menu bar"

let tsCache: { at: number; info: Promise<TailscaleInfo> } | null = null

/** Tailscale's state from `tailscale status --json` (cached 5 s), falling back to a 100.64/10 interface. */
export function tailscaleInfo(): Promise<TailscaleInfo> {
  if (tsCache && Date.now() - tsCache.at < 5_000) return tsCache.info
  const info = (async (): Promise<TailscaleInfo> => {
    const ifaceIp = tailnetInterfaceIp()
    let found = false
    for (const bin of TAILSCALE_BINARIES) {
      if (bin.startsWith("/") && !existsSync(bin)) continue
      const r = await runTailscale(bin)
      if (!r.ok && r.missing) continue
      found = true
      let j: TailscaleStatusJson | null = null
      try {
        j = JSON.parse(r.out) as TailscaleStatusJson
      } catch {
        j = null
      }
      if (!j) continue
      const state = j.BackendState
      const ip = j.Self?.TailscaleIPs?.find((a) => isTailscaleIp(a)) ?? ifaceIp
      const dns = j.Self?.DNSName?.replace(/\.$/, "").toLowerCase() || undefined
      const running = state === "Running" && !!ip
      return {
        installed: true,
        running,
        state,
        ip: running ? ip : undefined,
        dnsName: running && dns && /^[a-z0-9.-]+$/.test(dns) ? dns : undefined,
        note: running ? undefined : state === "NeedsLogin" ? "Tailscale needs you to sign in" : NOT_RUNNING,
      }
    }
    // no usable CLI: a tailnet address on an interface still works (no MagicDNS name)
    if (ifaceIp) return { installed: true, running: true, ip: ifaceIp }
    return found ? { installed: true, running: false, note: NOT_RUNNING } : { installed: false, running: false, note: "Tailscale is not installed on this Mac" }
  })()
  tsCache = { at: Date.now(), info }
  return info
}
