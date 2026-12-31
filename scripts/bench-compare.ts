/**
 * bench-compare — frame times of the board canvas and of the Compare view (2 and 3 panes) while
 * panning and zooming, on the largest page (docs/COLLAB.md §8: keep the synchronized split canvas
 * while p95 ≤ 20 ms with 3 panes; else fall back to per-frame columns).
 *
 *   pnpm exec tsx scripts/bench-compare.ts --url http://127.0.0.1:4444/ [--page app]
 *        [--modes canvas,compare2,compare3] [--zooms fit,mid,close] [--gestures pan,zoom]
 *        [--frames 180] [--dpr 2] [--width 1512 --height 945] [--gpu metal|off] [--json results.json]
 *
 * Needs a running `design-board serve` with a production build (dist/) and, for the compare modes, two token
 * sets on the board (the first two are used). Use a private board: the bench writes nothing, but the
 * render cache of the data root fills up with the frames it looks at (scripts/make-scale-data.ts makes
 * a ~1,000-frame root for this). Each scenario loads the board fresh (mode in localStorage), frames the
 * page (Shift+1, then zooms in with +), lets live frames and re-renders settle, then dispatches one
 * wheel event per animation frame at the canvas centre — pan = two-finger scroll, zoom = pinch
 * (ctrl+wheel) — and records the time between animation frames (vsync-quantised: 16.7 ms = no frame
 * dropped) and the main-thread work of each frame (from the animation frame callback until a task
 * posted from it runs: the wheel handlers, React, style, layout and paint of the board and its live
 * frames — the number that says how much headroom is left under 16.7 ms).
 * Raster matters: the headless shell rasterizes with SwiftShader (CPU) unless told otherwise, far slower
 * than a Mac's GPU — on macOS the bench asks for Metal (--gpu metal, the default there); --gpu off
 * measures the software-raster worst case.
 */
import { writeFileSync } from "node:fs"
import { chromium, type Page } from "playwright"

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith("--") ? process.argv[i + 1] : fallback
}

const url = arg("url", "http://127.0.0.1:4444/").replace(/\/?$/, "/")
const modes = arg("modes", "canvas,compare2,compare3").split(",")
const zooms = arg("zooms", "fit,mid,close").split(",")
const gestures = arg("gestures", "pan,zoom").split(",")
const frames = Number(arg("frames", "180"))
const dpr = Number(arg("dpr", "2"))
const viewport = { width: Number(arg("width", "1512")), height: Number(arg("height", "945")) }
const jsonOut = arg("json", "")
const gpu = arg("gpu", process.platform === "darwin" ? "metal" : "off")
const GPU_ARGS = gpu === "metal" ? ["--use-angle=metal", "--enable-gpu-rasterization", "--ignore-gpu-blocklist"] : []
/** "+" presses after fit-all (each zooms ×2 around the centre) */
const ZOOM_STEPS: Record<string, number> = { fit: 0, mid: 3, close: 5 }

interface Stats {
  mode: string
  zoom: string
  gesture: string
  camera: number
  frames: number
  p50: number
  p95: number
  p99: number
  max: number
  over33: number
  /** main-thread work per frame, ms */
  workP50: number
  workP95: number
  workMax: number
  nodes: number[]
  live: number[]
  loafP95: number | null
}

const q = (sorted: number[], p: number) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? 0
const r1 = (n: number) => Math.round(n * 10) / 10

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(url + path)
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`)
  return (await res.json()) as T
}

const state = await getJson<{ project: { name: string }; manifest: { pages: { id: string; kind: string }[]; targets: { page: string; id: string }[]; frames: { target: string }[] } | null }>("__loupe/api/state")
if (!state.manifest) throw new Error("no captures on this server")
const project = state.project.name
const largest = (() => {
  const count = new Map<string, number>()
  const pageOf = new Map(state.manifest.targets.map((t) => [t.id, t.page]))
  for (const f of state.manifest.frames) {
    const p = pageOf.get(f.target)
    if (p) count.set(p, (count.get(p) ?? 0) + 1)
  }
  return [...count.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? state.manifest.pages[0].id
})()
const page = arg("page", largest)
const board = await getJson<{ board: { tokenSets: { id: string; name: string }[] } }>("__loupe/api/board")
const sets = board.board.tokenSets.map((t) => t.id)
if (modes.some((m) => m.startsWith("compare")) && sets.length < 2) throw new Error("the compare modes need two token sets on the board")

const browser = await chromium.launch({ args: GPU_ARGS })
const results: Stats[] = []
{
  const probe = await browser.newPage()
  await probe.setContent("<canvas></canvas>")
  const renderer = await probe.evaluate(() => {
    const gl = document.querySelector("canvas")!.getContext("webgl")
    const ext = gl?.getExtension("WEBGL_debug_renderer_info")
    return gl ? String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)) : "no WebGL"
  })
  await probe.close()
  console.log(`[bench] ${url} page "${page}" · ${viewport.width}×${viewport.height} @${dpr}x · ${browser.version()} · ${renderer}`)
}

async function settle(p: Page): Promise<void> {
  await p.waitForTimeout(1500)
  // live frames loaded and their number stable for 1.5 s (compare panes add them one at a time),
  // re-renders of the visible frames done — or 30 s
  const until = Date.now() + 30_000
  let last = ""
  let stableSince = Date.now()
  while (Date.now() < until) {
    const s = await p.evaluate(() => {
      const frames = [...document.querySelectorAll("iframe.lp-live")]
      const loading = frames.some((f) => !f.hasAttribute("data-loaded"))
      const rendering = !!document.querySelector('.lp-cmp-head [data-tip^="Re-rendering frames"]')
      return { key: String(frames.length), busy: loading || rendering }
    })
    if (s.key !== last || s.busy) {
      last = s.key
      stableSince = Date.now()
    } else if (Date.now() - stableSince > 1500) break
    await p.waitForTimeout(250)
  }
  await p.waitForTimeout(400)
}

for (const mode of modes) {
  for (const zoom of zooms) {
    const panes = mode === "compare2" ? [null, sets[0]] : mode === "compare3" ? [null, sets[0], sets[1]] : null
    const ctx = await browser.newContext({ viewport, deviceScaleFactor: dpr })
    // tsx (esbuild keepNames) wraps the named functions of evaluated code in __name(): give the page one
    await ctx.addInitScript("window.__name = (f) => f")
    await ctx.addInitScript(
      ({ project, page, panes }) => {
        localStorage.setItem("loupe:identity", JSON.stringify({ personId: "p-bench", name: "Bench", color: "#0d99ff" }))
        localStorage.setItem(`loupe:view:${project}`, JSON.stringify({ page }))
        localStorage.setItem(`loupe:compare:${project}`, JSON.stringify({ open: !!panes, panes: panes ?? [] }))
        localStorage.removeItem(`loupe:cameras:${project}`)
        localStorage.removeItem(`loupe:active-set:${project}`)
      },
      { project, page, panes },
    )
    const p = await ctx.newPage()
    await p.goto(`${url}#page=${encodeURIComponent(page)}`)
    await p.waitForSelector(".react-flow__node", { timeout: 30_000 })
    if (panes) await p.waitForSelector(".lp-cmp-pane", { timeout: 10_000 })
    await p.waitForTimeout(800)
    await p.keyboard.press("Shift+Digit1")
    await p.waitForTimeout(500)
    for (let i = 0; i < (ZOOM_STEPS[zoom] ?? 0); i++) {
      await p.keyboard.press("Equal")
      await p.waitForTimeout(350)
    }
    await settle(p)
    for (const gesture of gestures) {
      const run = await p.evaluate(
        async ({ gesture, frames }) => {
          const host = (document.querySelector(".lp-cmp-pane .react-flow") ?? document.querySelector(".react-flow")) as HTMLElement
          const r = host.getBoundingClientRect()
          const cx = r.left + r.width / 2
          const cy = r.top + r.height / 2
          const deltas: number[] = []
          const work: number[] = []
          const loaf: number[] = []
          const mc = new MessageChannel()
          let t0 = 0
          mc.port1.onmessage = () => work.push(performance.now() - t0)
          let po: PerformanceObserver | null = null
          try {
            po = new PerformanceObserver((l) => {
              for (const e of l.getEntries()) loaf.push(e.duration)
            })
            po.observe({ type: "long-animation-frame", buffered: false })
          } catch {
            po = null
          }
          await new Promise<void>((done) => {
            let i = 0
            let last = 0
            const step = (t: number) => {
              if (last) deltas.push(t - last)
              last = t
              if (i >= frames) return done()
              t0 = performance.now()
              mc.port2.postMessage(null)
              const first = i < frames / 2
              const target = document.elementFromPoint(cx, cy) ?? host
              const init: WheelEventInit =
                gesture === "pan"
                  ? { deltaX: first ? 4 : -4, deltaY: first ? 16 : -16, deltaMode: 0, clientX: cx, clientY: cy, bubbles: true, cancelable: true }
                  : { deltaX: 0, deltaY: first ? -1.6 : 1.6, deltaMode: 0, ctrlKey: true, clientX: cx, clientY: cy, bubbles: true, cancelable: true }
              target.dispatchEvent(new WheelEvent("wheel", init))
              i++
              requestAnimationFrame(step)
            }
            requestAnimationFrame(step)
          })
          po?.disconnect()
          const panes = [...document.querySelectorAll(".lp-cmp-pane")]
          const scopes = panes.length ? panes : [document.body]
          const vp = document.querySelector(".react-flow__viewport") as HTMLElement | null
          const z = Number(/scale\(([^)]+)\)/.exec(vp?.style.transform ?? "")?.[1] ?? 0)
          await new Promise((r) => setTimeout(r, 50))
          mc.port1.close()
          return {
            deltas,
            work,
            loaf,
            camera: z,
            nodes: scopes.map((s) => s.querySelectorAll(".react-flow__node").length),
            live: scopes.map((s) => s.querySelectorAll("iframe.lp-live").length),
          }
        },
        { gesture, frames },
      )
      const sorted = [...run.deltas].sort((a, b) => a - b)
      const loafSorted = [...run.loaf].sort((a, b) => a - b)
      const workSorted = [...run.work].sort((a, b) => a - b)
      const s: Stats = {
        mode,
        zoom,
        gesture,
        camera: Math.round(run.camera * 1000) / 1000,
        frames: sorted.length,
        p50: r1(q(sorted, 0.5)),
        p95: r1(q(sorted, 0.95)),
        p99: r1(q(sorted, 0.99)),
        max: r1(sorted[sorted.length - 1] ?? 0),
        over33: sorted.filter((d) => d > 33.4).length,
        workP50: r1(q(workSorted, 0.5)),
        workP95: r1(q(workSorted, 0.95)),
        workMax: r1(workSorted[workSorted.length - 1] ?? 0),
        nodes: run.nodes,
        live: run.live,
        loafP95: loafSorted.length ? r1(q(loafSorted, 0.95)) : null,
      }
      results.push(s)
      console.log(
        `${mode.padEnd(9)} ${zoom.padEnd(6)} ${gesture.padEnd(5)} zoom ${String(s.camera).padEnd(6)} p50 ${String(s.p50).padStart(5)}  p95 ${String(s.p95).padStart(5)}  p99 ${String(s.p99).padStart(5)}  max ${String(s.max).padStart(6)} ms  >33ms ${String(s.over33).padStart(3)}/${s.frames}  work p50 ${String(s.workP50).padStart(5)} p95 ${String(s.workP95).padStart(5)} max ${String(s.workMax).padStart(6)}  nodes ${s.nodes.join("+")}  live ${s.live.join("+")}${s.loafP95 !== null ? `  LoAF p95 ${s.loafP95}` : ""}`,
      )
      // the next gesture starts from a settled board again (live frames back, renders done)
      await settle(p)
    }
    await ctx.close()
  }
}
await browser.close()
if (jsonOut) writeFileSync(jsonOut, JSON.stringify({ url, page, viewport, dpr, gpu, frames, results }, null, 2))
