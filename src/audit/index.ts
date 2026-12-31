/**
 * Build audit.json from census/*.json + tokens.json + a static source scan; also fills TokenEntry.usage
 * (written back into tokens.json). Every write is atomic (tmp + rename).
 */
import { existsSync } from "node:fs"
import { mkdir, readFile, rename, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import type { AuditReport, Manifest, ResolvedConfig, SourceAudit, TokensFile } from "../shared/types"
import { auditCensus } from "./census"
import { scanSource } from "./source-scan"

export { auditCensus, canonicalShadow } from "./census"
export { scanSource } from "./source-scan"

const log = (msg: string) => console.log(`[audit] ${msg}`)

export interface RunAuditOptions {
  /** run the static source scan (default true) */
  source?: boolean
}

async function readJson<T>(file: string): Promise<T | null> {
  if (!existsSync(file)) return null
  try {
    return JSON.parse(await readFile(file, "utf8")) as T
  } catch (e) {
    log(`could not read ${file}: ${(e as Error).message}`)
    return null
  }
}

/** Write a file atomically: tmp file in the same directory, then rename over the target. */
export async function writeFileAtomic(file: string, data: string): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${Date.now().toString(36)}.tmp`
  await writeFile(tmp, data)
  await rename(tmp, file)
}

const EMPTY_SOURCE: SourceAudit = { files: 0, byRule: {}, topFiles: [], findings: [] }

export async function runAudit(config: ResolvedConfig, opts: RunAuditOptions = {}): Promise<AuditReport | null> {
  const t0 = Date.now()
  const outDir = config.outDir
  if (!existsSync(outDir)) {
    log(`no capture data at ${outDir} — run a capture first`)
    return null
  }
  const manifest = await readJson<Manifest>(join(outDir, "manifest.json"))
  const tokensPath = join(outDir, "tokens.json")
  const tokens = await readJson<TokensFile>(tokensPath)
  if (!manifest) log("no manifest.json — auditing every census/*.json found")
  if (!tokens) log("no tokens.json — colors cannot be matched to tokens")

  const census = await auditCensus(config, manifest, tokens)
  const source = opts.source === false ? EMPTY_SOURCE : await scanSource(config)
  const sourceFindings = Object.values(source.byRule).reduce((a, b) => a + (b ?? 0), 0)

  const report: AuditReport = {
    version: 1,
    generatedAt: new Date().toISOString(),
    summary: {
      frames: census.frames,
      elements: census.elements,
      distinctColors: census.colors.length,
      offTokenColors: census.offTokenColors,
      nearDuplicateClusters: census.colorClusters.length,
      fontSizes: census.fontSizes.length,
      typeStyles: census.type.length,
      radii: census.radii.length,
      shadows: census.shadows.length,
      spacingOffScale: census.spacingOffScale,
      contrastFailures: census.contrastFailures,
      sourceFindings,
    },
    colors: census.colors,
    colorClusters: census.colorClusters,
    type: census.type,
    fontSizes: census.fontSizes,
    radii: census.radii,
    shadows: census.shadows,
    spacing: census.spacing,
    contrast: census.contrast,
    source,
    perFrame: census.perFrame,
  }
  await writeFileAtomic(join(outDir, "audit.json"), JSON.stringify(report))

  // usage back into tokens.json (0 = audited, never matched)
  if (tokens) {
    for (const t of tokens.tokens) {
      t.usage = census.usage.get(t.name) ?? 0
      const r = census.refUsage.get(t.name)
      t.refElements = r?.elements ?? 0
      t.refFrames = r?.frames ?? 0
    }
    await writeFileAtomic(tokensPath, JSON.stringify(tokens, null, 2) + "\n")
    const used = tokens.tokens.filter((t) => t.refElements).length
    log(`token usage: ${used}/${tokens.tokens.length} tokens painted from by census elements (${tokens.tokens.filter((t) => t.usage).length} share a value with one)`)
  }

  const s = report.summary
  log(
    `${s.frames} frames, ${(s.elements / 1000).toFixed(1)}k elements · ${s.distinctColors} colors (${s.offTokenColors} off-token) · ` +
      `${s.contrastFailures} contrast failures · ${s.sourceFindings} source findings · ${((Date.now() - t0) / 1000).toFixed(1)} s`,
  )
  return report
}
