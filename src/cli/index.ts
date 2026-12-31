/** `design-board <command> [--config path] [options]` — see HELP below and ARCHITECTURE.md.
 *  `serve` lives in ./serve-command.ts (server agent); the agent commands (inbox, comment, note,
 *  proposal, tokens list|create|set, frame, board) in ./agent-commands.ts (agent-bridge agent) —
 *  docs/COLLAB.md. */
import { join } from "node:path"
import { runAudit } from "../audit/index"
import { errorMessage, launchBrowser } from "../capture/browser"
import { writeJsonAtomic } from "../capture/fsutil"
import { collectGarbage, manifestFromConfig, readManifest, runCapture, writeManifest } from "../capture/index"
import { ingestReferences } from "../capture/references"
import { startStaticServer } from "../capture/static-server"
import { extractTokens } from "../capture/tokens"
import { loadConfig } from "./config"
import { AGENT_HELP, isAgentInvocation, runAgentCommand } from "./agent-commands"
import { DESIGN_HELP, isDesignCommand, runDesignCommand } from "./design-commands"
import { runServe } from "./serve-command"

const HELP = `design-board — a Figma-like design board for real apps

Usage: design-board <command> [--config path/to/design-board.config.mjs] [options]

Commands
  capture      Capture every target × state × viewport × theme × locale of the running app
                 --only a,b        target ids, "target:state" or globs ("plan*"); merges into the manifest
                 --viewports a,b   --themes a,b   --locales a,b   (filters; also merge)
                 --concurrency n   parallel pages (default from config)
                 --no-render       skip thumbnails, census, instance rects and fidelity
                 --no-audit        skip audit.json
  serve        Serve the board            --port 4400  --share wifi,tailscale  --host [addr]  --password <pw>  --open
                 (open access; listens on this Mac only until shared — --share or the toolbar's Share button)
  audit        Rebuild audit.json from the captured census and tokens
  tokens       Rebuild tokens.json from the captured frames
  references   Re-ingest the reference image folders into the manifest
  gc           Delete unreferenced assets, thumbnails, originals, census, instances and renders
                 --dry-run         only report
  help         This text

The config defaults to ./design-board.config.mjs.`

interface Args {
  cmd: string
  /** index of `cmd` in argv (-1 when there is none) */
  cmdIndex: number
  flags: Map<string, string | true>
}

const VALUE_FLAGS = ["config", "only", "viewports", "themes", "locales", "concurrency", "port", "host", "password", "server", "share"]

function parseArgs(argv: string[]): Args {
  const flags = new Map<string, string | true>()
  let cmd = ""
  let cmdIndex = -1
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === "-h") {
      flags.set("help", true)
      continue
    }
    if (a.startsWith("--")) {
      const eq = a.indexOf("=")
      if (eq > 0) {
        flags.set(a.slice(2, eq), a.slice(eq + 1))
        continue
      }
      const name = a.slice(2)
      const next = argv[i + 1]
      if (next !== undefined && !next.startsWith("--") && VALUE_FLAGS.includes(name)) {
        flags.set(name, next)
        i++
      } else flags.set(name, true)
      continue
    }
    if (!cmd) {
      cmd = a
      cmdIndex = i
    }
  }
  return { cmd, cmdIndex, flags }
}

function list(v: string | true | undefined): string[] | undefined {
  if (typeof v !== "string") return undefined
  const items = v
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
  return items.length ? items : undefined
}

function str(v: string | true | undefined): string | undefined {
  return typeof v === "string" ? v : undefined
}

async function main(argv: string[]): Promise<number> {
  const { cmd, cmdIndex, flags } = parseArgs(argv)
  // agent commands talk to a running board (no config) and parse their own arguments (incl. --help);
  // a subcommand (`tokens list`) directly follows the command
  const rest = cmdIndex >= 0 ? [...argv.slice(0, cmdIndex), ...argv.slice(cmdIndex + 1)] : []
  if (cmd && isAgentInvocation(cmd, argv.slice(cmdIndex + 1))) return runAgentCommand(cmd, rest)
  if (cmd && isDesignCommand(cmd)) return runDesignCommand(cmd, rest)
  if (!cmd || cmd === "help" || flags.has("help")) {
    console.log(`${HELP}\n\n${DESIGN_HELP}\n\n${AGENT_HELP}`)
    return 0
  }
  const known = ["capture", "serve", "audit", "tokens", "references", "gc"]
  if (!known.includes(cmd)) {
    console.error(`design-board: unknown command "${cmd}"\n`)
    console.log(`${HELP}\n\n${DESIGN_HELP}\n\n${AGENT_HELP}`)
    return 1
  }
  const config = await loadConfig(str(flags.get("config")))

  switch (cmd) {
    case "capture": {
      const concurrency = str(flags.get("concurrency"))
      const manifest = await runCapture(config, {
        only: list(flags.get("only")),
        viewports: list(flags.get("viewports")),
        themes: list(flags.get("themes")),
        locales: list(flags.get("locales")),
        concurrency: concurrency ? Math.max(1, parseInt(concurrency, 10) || 1) : undefined,
        render: !flags.has("no-render"),
        audit: !flags.has("no-audit"),
      })
      // exit 2 when some frame is missing (failed and no earlier capture of it)
      const missing = manifest.errors.filter((e) => e.frame && manifest.frames.every((f) => f.id !== e.frame)).length
      return missing ? 2 : 0
    }

    case "serve":
      return runServe(config, flags)

    case "audit": {
      const report = await runAudit(config)
      if (!report) {
        console.log("[audit] no report (capture first?)")
        return 1
      }
      await writeJsonAtomic(join(config.outDir, "audit.json"), report)
      console.log(`[audit] audit.json: ${report.summary.frames} frames, ${report.summary.distinctColors} colors, ${report.summary.contrastFailures} contrast failures`)
      return 0
    }

    case "tokens": {
      const manifest = await readManifest(config.outDir)
      if (!manifest) throw new Error(`no manifest in ${config.outDir} — run "design-board capture" first`)
      const browser = await launchBrowser()
      const server = await startStaticServer(config.outDir)
      try {
        const tokens = await extractTokens({ config, manifest, browser, dataBaseURL: server.dataBaseURL })
        await writeJsonAtomic(join(config.outDir, "tokens.json"), tokens)
        console.log(`[tokens] tokens.json: ${tokens.tokens.length} tokens`)
      } finally {
        await server.close()
        await browser.close()
      }
      return 0
    }

    case "references": {
      const prev = await readManifest(config.outDir)
      const manifest = manifestFromConfig(config, prev)
      manifest.references = await ingestReferences(config)
      await writeManifest(config.outDir, manifest)
      console.log(`[references] ${manifest.references.length} group(s), ${manifest.references.reduce((s, g) => s + g.images.length, 0)} image(s)`)
      return 0
    }

    case "gc": {
      await collectGarbage(config, { dryRun: flags.has("dry-run") })
      return 0
    }
  }
  return 0
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (err) => {
    console.error(`design-board: ${errorMessage(err)}`)
    if (process.env.LOUPE_DEBUG && err instanceof Error && err.stack) console.error(err.stack)
    process.exit(1)
  },
)
