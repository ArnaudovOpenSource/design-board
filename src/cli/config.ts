/** Load a project's design-board.config.mjs into a ResolvedConfig: absolute paths, defaults, env files. */
import { existsSync, readFileSync } from "node:fs"
import { dirname, isAbsolute, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import type { LoupeConfig, ResolvedConfig } from "../shared/types"

const CANDIDATES = ["design-board.config.mjs", "loupe.config.mjs", "design/loupe/loupe.config.mjs", "loupe.config.js"]

export function findConfig(cwd = process.cwd()): string | null {
  for (const c of CANDIDATES) {
    const p = resolve(cwd, c)
    if (existsSync(p)) return p
  }
  return null
}

function findProjectRoot(from: string): string {
  let dir = from
  for (;;) {
    if (existsSync(resolve(dir, "package.json"))) return dir
    const up = dirname(dir)
    if (up === dir) return from
    dir = up
  }
}

/** KEY=VALUE lines; quotes stripped; comments ignored. Values are never logged. */
function readEnvFile(file: string): Record<string, string> {
  if (!existsSync(file)) return {}
  const out: Record<string, string> = {}
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const t = line.trim()
    if (!t || t.startsWith("#") || !t.includes("=")) continue
    const i = t.indexOf("=")
    out[t.slice(0, i).trim()] = t.slice(i + 1).trim().replace(/^["']|["']$/g, "")
  }
  return out
}

export async function loadConfig(configPath?: string): Promise<ResolvedConfig> {
  const file = configPath ? resolve(configPath) : findConfig()
  if (!file || !existsSync(file)) throw new Error(`design-board: config not found (${configPath ?? CANDIDATES.join(", ")})`)
  const configDir = dirname(file)
  const mod = await import(pathToFileURL(file).href + `?t=${Date.now()}`)
  const raw: LoupeConfig = mod.default ?? mod
  const abs = (p: string | undefined, base: string, fallback: string) => (p ? (isAbsolute(p) ? p : resolve(base, p)) : fallback)

  const projectRoot = abs(raw.projectRoot, configDir, findProjectRoot(configDir))
  const env: Record<string, string | undefined> = { ...process.env }
  for (const f of raw.envFiles ?? []) Object.assign(env, readEnvFile(abs(f, configDir, "")))

  const d = raw.defaults ?? {}
  const locales = raw.locales ?? { default: { prefix: "" } }
  return {
    ...raw,
    baseURL: (process.env.LOUPE_BASE_URL ?? raw.baseURL).replace(/\/$/, ""),
    configFile: file,
    configDir,
    projectRoot,
    // LOUPE_OUT_DIR lets parallel test captures write to separate data roots.
    outDir: abs(process.env.LOUPE_OUT_DIR ?? raw.outDir, configDir, resolve(projectRoot, ".loupe")),
    boardFile: abs(raw.boardFile, configDir, resolve(configDir, "board.json")),
    proposalsDir: abs(raw.proposalsDir, configDir, resolve(configDir, "proposals")),
    locales,
    sessions: raw.sessions ?? { guest: {} },
    defaults: {
      viewports: d.viewports ?? Object.keys(raw.viewports).slice(0, 1),
      themes: d.themes ?? Object.keys(raw.themes),
      locales: d.locales ?? Object.keys(locales).slice(0, 1),
      session: d.session ?? Object.keys(raw.sessions ?? { guest: {} })[0],
      settleMs: d.settleMs ?? 600,
      // 390 px marketing pages routinely run past 6000 px; a capped frame is flagged either way
      maxFrameHeight: d.maxFrameHeight ?? 12000,
      concurrency: d.concurrency ?? 4,
      reducedMotion: d.reducedMotion === "reduce" ? "reduce" : "no-preference",
      stretchRails: d.stretchRails !== false,
    },
    env,
  }
}
