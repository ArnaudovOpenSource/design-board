// the collaboration runtime — the push channel
// at /__loupe/ws and, when LOUPE_PASSWORD is set, sign-in for /__loupe/* (the Vite shell stays open).
/** Mounts the same API/data handlers as `design-board serve` inside the Vite dev server (config from $LOUPE_CONFIG). */
import { resolve } from "node:path"
import type { Plugin } from "vite"
import { loadConfig } from "../cli/config"
import type { ResolvedConfig } from "../shared/types"
import { WS_URL } from "../shared/types"
import { createLoupeHandler } from "./api"
import { createCollab, type CollabRuntime } from "./collab"
import { sendError } from "./http"
import { closeRenderer, setRenderAccess } from "./render-service"

export function loupeDevServer(): Plugin {
  let pending: Promise<ResolvedConfig> | null = null
  let runtimeP: Promise<CollabRuntime> | null = null
  let runtime: CollabRuntime | null = null

  const getConfig = (): Promise<ResolvedConfig> => {
    if (!pending) {
      const configPath = process.env.LOUPE_CONFIG
      if (!configPath) {
        return Promise.reject(new Error("LOUPE_CONFIG is not set — start the dev server with LOUPE_CONFIG=path/to/design-board.config.mjs pnpm dev"))
      }
      pending = loadConfig(resolve(process.cwd(), configPath)).catch((err: unknown) => {
        pending = null // retry on the next request (e.g. after fixing the config)
        throw err
      })
    }
    return pending
  }

  /** The runtime needs the config (key file, board file) and the port the dev server got. */
  const getRuntime = (port: number): Promise<CollabRuntime> => {
    if (!runtimeP) {
      runtimeP = getConfig().then(
        (config) => {
          runtime = createCollab(config, { password: process.env.LOUPE_PASSWORD || null, port, scope: "loupe" })
          setRenderAccess(runtime.auth.internalHeaders())
          return runtime
        },
        (err: unknown) => {
          runtimeP = null
          throw err
        },
      )
    }
    return runtimeP
  }

  const resetRuntime = () => {
    const old = runtime
    runtime = null
    runtimeP = null
    void old?.close()
  }

  return {
    name: "loupe-dev-server",
    // Added directly in configureServer (not in a returned post hook) → runs before Vite's own middleware.
    configureServer(server) {
      const handler = createLoupeHandler(getConfig, { collab: () => runtime })
      server.middlewares.use((req, res, next) => {
        if (!req.url?.startsWith("/__loupe/")) {
          next()
          return
        }
        void (async () => {
          const rt = await getRuntime(req.socket.localPort ?? 0)
          if (await rt.gate(req, res)) return
          if (!(await handler(req, res))) next()
        })().catch((err: unknown) => {
          if (!res.headersSent) sendError(res, 500, err instanceof Error ? err.message : String(err))
        })
      })
      // the push channel shares Vite's HTTP server; Vite's own HMR socket has another path and protocol
      server.httpServer?.on("upgrade", (req, socket, head) => {
        if ((req.url ?? "").split("?")[0] !== WS_URL) return
        getRuntime(req.socket.localPort ?? 0).then(
          (rt) => rt.upgrade(req, socket, head),
          () => socket.destroy(),
        )
      })
      server.httpServer?.once("close", () => {
        resetRuntime()
        void closeRenderer()
      })
      // Re-read the config after it is edited, without restarting Vite.
      const configPath = process.env.LOUPE_CONFIG
      if (configPath) {
        const abs = resolve(process.cwd(), configPath)
        server.watcher.add(abs)
        server.watcher.on("change", (file) => {
          if (resolve(file) !== abs) return
          pending = null
          resetRuntime()
        })
      }
    },
  }
}
