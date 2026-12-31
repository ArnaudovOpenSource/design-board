/**
 * The toolbar's Share button and popover (docs/COLLAB.md §1): turn sharing on the same Wi-Fi and on
 * Tailscale on or off (only from the Mac running the board), the URLs with copy buttons, a QR code,
 * and who is connected over which network. Open access: whoever opens a link can edit.
 * Hidden on servers without sharing (the Vite dev server).
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react"
import { Check, Copy, Laptop, Share2, Wifi } from "lucide-react"
import type { ShareChannel, ShareConnection, ShareKind, ShareStatus } from "../../shared/types"
import { SHARE_API } from "../../shared/types"
import { useStore } from "../store"
import { cx } from "../shell/ui"
import { Avatar, Popover } from "../collab/ui"
import { useShell } from "../shell/state"
import { QrCode } from "./qr"

async function getStatus(): Promise<ShareStatus | null> {
  const res = await fetch(SHARE_API, { cache: "no-store", headers: { Accept: "application/json" } })
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`share status: HTTP ${res.status}`)
  return (await res.json()) as ShareStatus
}

async function postShare(body: Partial<Record<ShareKind, boolean>>): Promise<ShareStatus> {
  const res = await fetch(SHARE_API, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify(body) })
  const json = (await res.json().catch(() => ({}))) as ShareStatus & { error?: string }
  if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`)
  return json
}

/** navigator.clipboard needs a secure context — a LAN address over http is not one. */
async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // fall through to the textarea
  }
  const ta = document.createElement("textarea")
  ta.value = text
  ta.setAttribute("readonly", "")
  ta.style.cssText = "position:fixed;top:-1000px;opacity:0"
  document.body.appendChild(ta)
  ta.select()
  let ok = false
  try {
    ok = document.execCommand("copy")
  } catch {
    ok = false
  }
  ta.remove()
  return ok
}

const pretty = (url: string) => url.replace(/^https?:\/\//, "").replace(/\/$/, "")

function TailscaleIcon({ size = 14 }: { size?: number }) {
  // the nine-dot mark, drawn plainly (no brand colours)
  const dots = [
    [3, 3, 0.35], [8, 3, 0.35], [13, 3, 0.35],
    [3, 8, 1], [8, 8, 1], [13, 8, 1],
    [3, 13, 0.35], [8, 13, 1], [13, 13, 0.35],
  ]
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      {dots.map(([x, y, o], i) => (
        <circle key={i} cx={x} cy={y} r={1.7} fill="currentColor" opacity={o} />
      ))}
    </svg>
  )
}

function Switch({ on, disabled, busy, label, onChange }: { on: boolean; disabled?: boolean; busy?: boolean; label: string; onChange(v: boolean): void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      aria-busy={busy || undefined}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className={cx(
        "relative h-4 w-7 shrink-0 rounded-full transition-colors duration-150 outline-none focus-visible:ring-2 focus-visible:ring-[var(--ui-accent)] focus-visible:ring-offset-1 focus-visible:ring-offset-[var(--ui-raised)] disabled:cursor-not-allowed",
        on ? "bg-accent" : "bg-[var(--ui-line-strong)]",
        disabled && "opacity-45",
      )}
    >
      <span className={cx("absolute left-0 top-0.5 h-3 w-3 rounded-full bg-white shadow-sm transition-transform duration-150", on ? "translate-x-[14px]" : "translate-x-0.5", busy && "animate-pulse")} />
    </button>
  )
}

function CopyRow({ url, label, display, selected, onSelect }: { url: string; label: string; display?: string; selected: boolean; onSelect(): void }) {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const t = setTimeout(() => setCopied(false), 1400)
    return () => clearTimeout(t)
  }, [copied])
  return (
    <div className={cx("group flex h-7 items-center gap-1 rounded-md pl-2 pr-0.5", selected ? "bg-[var(--ui-accent-soft)]" : "hover:bg-hover")}>
      <button type="button" onClick={onSelect} className="flex min-w-0 flex-1 items-baseline gap-2 text-left outline-none" data-tip={display ? `${pretty(url)} — show its QR code` : "Show its QR code"} aria-pressed={selected}>
        <span className="min-w-0 truncate font-mono text-[11px] text-fg">{display ?? pretty(url)}</span>
        <span className="shrink-0 text-[10px] text-fg-3">{label}</span>
      </button>
      <button
        type="button"
        aria-label={`Copy ${pretty(url)}`}
        data-tip={copied ? "Copied" : "Copy link"}
        onClick={() => void copyText(url).then(setCopied)}
        className="grid h-6 w-6 shrink-0 place-items-center rounded text-fg-2 hover:bg-active hover:text-fg"
      >
        {copied ? <Check size={13} strokeWidth={2.25} className="text-ok" /> : <Copy size={13} strokeWidth={1.75} />}
      </button>
    </div>
  )
}

function ChannelBlock({
  ch,
  icon,
  title,
  canManage,
  everywhere,
  busy,
  selectedUrl,
  onSelect,
  onToggle,
}: {
  ch: ShareChannel
  icon: ReactNode
  title: string
  canManage: boolean
  everywhere: boolean
  busy: boolean
  selectedUrl: string | null
  onSelect(url: string): void
  onToggle(on: boolean): void
}) {
  const hint = !ch.available ? ch.note : ch.enabled || !ch.urls[0] ? null : `Off — turn on to open it at ${ch.urls[0].display ?? pretty(ch.urls[0].url)}`
  return (
    <section className="px-2 py-1.5">
      <div className="flex h-7 items-center gap-2">
        <span className={cx("grid h-5 w-5 place-items-center rounded", ch.enabled ? "text-accent-fg" : "text-fg-3")}>{icon}</span>
        <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
          <span className="shrink-0 text-xs font-medium text-fg">{title}</span>
          {ch.network && (
            <span className="min-w-0 truncate font-mono text-[10px] text-fg-3" data-tip={ch.enabled ? "The network shared — sharing stops if this Mac joins another one" : "The network this Mac is on"}>
              {ch.network}
            </span>
          )}
        </span>
        {ch.enabled && <span className="text-[10px] font-medium text-ok">Shared</span>}
        <Switch
          on={ch.enabled}
          busy={busy}
          disabled={!canManage || everywhere || busy || (!ch.available && !ch.enabled)}
          label={`Share on ${title}`}
          onChange={onToggle}
        />
      </div>
      {ch.stopped && <p className="mb-1 ml-7 text-[11px] leading-4 text-warn">{ch.stopped}</p>}
      {ch.error && <p className="mb-1 ml-7 text-[11px] text-danger">{ch.error}</p>}
      {hint && <p className="ml-7 text-[11px] leading-4 text-fg-3">{hint}</p>}
      {ch.enabled && ch.urls.length > 0 && (
        <div className="ml-5 mt-0.5 flex flex-col">
          {ch.urls.map((u) => (
            <CopyRow key={u.url} url={u.url} label={u.label} display={u.display} selected={selectedUrl === u.url} onSelect={() => onSelect(u.url)} />
          ))}
        </div>
      )}
    </section>
  )
}

/** "local" is the Mac running the board: "this Mac" only for a viewer on that Mac, else "host". */
const viaLabel = (via: ShareConnection["via"], viewer: ShareStatus["viewer"]) =>
  via === "local" ? (viewer === "local" ? "this Mac" : "host") : via === "wifi" ? "Wi-Fi" : via === "tailscale" ? "Tailscale" : "network"

function People({ list, selfId, mePerson, viewer }: { list: ShareConnection[]; selfId: string | null; mePerson: string | null; viewer: ShareStatus["viewer"] }) {
  const VIA = (via: ShareConnection["via"]) => viaLabel(via, viewer)
  // one row per person (a person with two tabs shows once)
  const byPerson = new Map<string, { c: ShareConnection; tabs: number; me: boolean; vias: Set<string> }>()
  for (const c of list) {
    const cur = byPerson.get(c.personId)
    const me = c.id === selfId || c.personId === mePerson
    if (cur) {
      cur.tabs++
      cur.me ||= me
      cur.vias.add(VIA(c.via))
      if (!c.idle) cur.c = { ...cur.c, idle: false }
    } else byPerson.set(c.personId, { c, tabs: 1, me, vias: new Set([VIA(c.via)]) })
  }
  const rows = [...byPerson.values()].sort((a, b) => Number(b.me) - Number(a.me) || Number(a.c.kind === "agent") - Number(b.c.kind === "agent") || a.c.name.localeCompare(b.c.name))
  return (
    <section className="px-2 pb-1.5 pt-1">
      <div className="flex h-6 items-center text-[10px] font-semibold uppercase tracking-[0.06em] text-fg-3">
        Connected <span className="ml-1.5 font-medium normal-case tracking-normal tabular-nums">{rows.length}</span>
      </div>
      {rows.length === 0 ? (
        <p className="pb-1 text-[11px] text-fg-3">Nobody yet</p>
      ) : (
        <ul className="flex max-h-[148px] flex-col overflow-y-auto">
          {rows.map(({ c, tabs, me, vias }) => (
            <li key={c.personId} className="flex h-7 items-center gap-2">
              <Avatar name={c.name} color={c.color} size={20} agent={c.kind === "agent"} idle={c.idle} />
              <span className={cx("min-w-0 truncate text-xs", c.idle ? "text-fg-2" : "text-fg")}>
                {c.name}
                {me && <span className="text-fg-3"> (you)</span>}
              </span>
              <span className="ml-auto shrink-0 text-[11px] text-fg-3">
                {[...vias].join(" · ")}
                {tabs > 1 ? ` · ${tabs} tabs` : ""}
                {c.idle ? " · idle" : ""}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

export function ShareButton() {
  const [status, setStatus] = useState<ShareStatus | null>(null)
  const [supported, setSupported] = useState(true)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState<ShareKind | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [qrUrl, setQrUrl] = useState<string | null>(null)
  const btn = useRef<HTMLButtonElement>(null)
  const selfId = useStore((s) => s.selfId)
  const mePerson = useStore((s) => s.me?.personId ?? null)
  // while the push channel is down the last status may be stale (the share this tab came in on may
  // be the one that closed): show the plain button, and re-read the status once it reconnects
  const offline = useStore((s) => s.connection === "closed")

  const lastStopped = useRef<string | undefined>(undefined)
  const refresh = useCallback(async () => {
    try {
      const s = await getStatus()
      if (!s) setSupported(false)
      else {
        setStatus(s)
        // the Wi-Fi share stopped by itself (this Mac joined another network): say so once
        const stopped = s.wifi.stopped
        if (stopped && stopped !== lastStopped.current) useShell.getState().toast(stopped, "info")
        lastStopped.current = stopped
      }
    } catch {
      // the server is restarting; keep the last status
    }
  }, [])

  useEffect(() => {
    void refresh()
    const t = setInterval(() => void refresh(), open ? 2500 : 15000)
    return () => clearInterval(t)
  }, [open, refresh])

  useEffect(() => {
    if (!offline) void refresh()
  }, [offline, refresh])

  const toggle = async (kind: ShareKind, on: boolean) => {
    setBusy(kind)
    setError(null)
    try {
      const s = await postShare({ [kind]: on })
      setStatus(s)
      if (on && s[kind].enabled && s[kind].urls[0]) setQrUrl(s[kind].urls[0].url)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(null)
    }
  }

  const close = useCallback(() => setOpen(false), [])
  if (!supported) return null

  const shared = !offline && !!status && (status.wifi.enabled || status.tailscale.enabled)
  const urls = status ? [...(status.wifi.enabled ? status.wifi.urls : []), ...(status.tailscale.enabled ? status.tailscale.urls : [])] : []
  const qr = urls.find((u) => u.url === qrUrl) ?? urls[0] ?? null
  // people here besides me (one per person, the agent included)
  const myPerson = mePerson ?? status?.connections.find((c) => c.id === selfId)?.personId
  const others = new Set(status?.connections.filter((c) => c.personId !== myPerson && c.id !== selfId).map((c) => c.personId)).size
  const tip = shared ? `Shared on ${[status?.wifi.enabled && "Wi-Fi", status?.tailscale.enabled && "Tailscale"].filter(Boolean).join(" and ")}` : "Share this board on your Wi-Fi or Tailscale"

  return (
    <>
      <button
        ref={btn}
        type="button"
        data-tip={open ? undefined : tip}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          setOpen((o) => !o)
          void refresh()
        }}
        className={cx(
          "relative mx-1 flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-2xs font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-[var(--ui-accent)] focus-visible:ring-offset-1 focus-visible:ring-offset-[var(--ui-panel)]",
          shared ? "bg-[var(--ui-accent-soft)] text-accent-fg hover:bg-[var(--ui-accent-soft)]/80" : "bg-accent text-on-accent hover:bg-accent-hover",
        )}
      >
        {shared ? <span className="h-[7px] w-[7px] rounded-full bg-ok" style={{ boxShadow: "0 0 0 2px var(--ui-accent-soft)" }} /> : <Share2 size={13} strokeWidth={2} />}
        <span className="max-[1439px]:sr-only">{shared ? "Shared" : "Share"}</span>
        {shared && others > 0 && (
          <span className="tabular-nums opacity-80" aria-label={`${others} other ${others === 1 ? "person" : "people"} connected`}>
            · {others}
          </span>
        )}
      </button>
      <Popover anchor={btn.current} open={open} onClose={close} label="Share this board" width={336}>
        <div className="px-2 pb-1 pt-2">
          <div className="text-xs font-semibold text-fg">Share this board</div>
          <p className="mt-0.5 text-[11px] leading-4 text-fg-2">
            {status?.auth ? "People on these networks can open it with the board password." : "Anyone who opens a link can view and edit — no sign-in."}
          </p>
        </div>
        {!status ? (
          <div className="px-2 py-3 text-[11px] text-fg-3">Looking for networks…</div>
        ) : (
          <>
            {status.everywhere && <p className="mx-2 my-1 rounded-md bg-hover px-2 py-1.5 text-[11px] text-fg-2">Started with --host: the board listens on every network.</p>}
            {!status.canManage && !status.everywhere && <p className="mx-2 my-1 rounded-md bg-hover px-2 py-1.5 text-[11px] text-fg-2">Only the Mac running the board can turn sharing on or off.</p>}
            <ChannelBlock
              ch={status.wifi}
              icon={<Wifi size={14} strokeWidth={2} />}
              title="Same Wi-Fi"
              canManage={status.canManage}
              everywhere={status.everywhere}
              busy={busy === "wifi"}
              selectedUrl={qr?.url ?? null}
              onSelect={setQrUrl}
              onToggle={(on) => void toggle("wifi", on)}
            />
            <div className="mx-2 h-px bg-line-soft" />
            <ChannelBlock
              ch={status.tailscale}
              icon={<TailscaleIcon />}
              title="Tailscale"
              canManage={status.canManage}
              everywhere={status.everywhere}
              busy={busy === "tailscale"}
              selectedUrl={qr?.url ?? null}
              onSelect={setQrUrl}
              onToggle={(on) => void toggle("tailscale", on)}
            />
            {error && <p className="mx-2 mb-1 text-[11px] text-danger">{error}</p>}
            {qr ? (
              <div className="mx-2 my-1.5 flex items-center gap-3 rounded-md bg-[var(--ui-panel-2)] p-2.5">
                <QrCode text={qr.url} size={112} label={`QR code for ${qr.url}`} />
                <div className="min-w-0 text-[11px] leading-4 text-fg-2">
                  <div className="font-medium text-fg">Open on a phone or tablet</div>
                  <div className="mt-1 break-all font-mono text-[10.5px] text-fg">{pretty(qr.url)}</div>
                  <div className="mt-1.5 text-fg-3">{status.tailscale.urls.some((u) => u.url === qr.url) ? "The device must be on your tailnet." : "The device must be on the same Wi-Fi."}</div>
                </div>
              </div>
            ) : (
              <div className="mx-2 my-1.5 flex items-center gap-2 rounded-md bg-[var(--ui-panel-2)] px-2.5 py-2 text-[11px] text-fg-3">
                <Laptop size={13} strokeWidth={1.75} className="shrink-0" />
                <span>Not shared — only this Mac can open the board.</span>
              </div>
            )}
            <div className="mx-2 h-px bg-line-soft" />
            <People list={status.connections} selfId={selfId} mePerson={mePerson} viewer={status.viewer ?? (status.canManage ? "local" : "other")} />
          </>
        )}
      </Popover>
    </>
  )
}
