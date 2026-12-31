import { resolve } from "node:path"
import { defineConfig } from "vite"
import react from "@vitejs/plugin-react"
import tailwindcss from "@tailwindcss/vite"
import { loupeDevServer } from "./src/server/vite-plugin"

// `pnpm dev` serves the board with the API mounted for the project at $LOUPE_CONFIG.
export default defineConfig({
  root: "src/app",
  // Parallel dev servers (one per agent/port) must not share the dep-optimizer cache. A relative
  // VITE_CACHE_DIR is taken from the repo root (where pnpm runs), not from `root` (src/app).
  cacheDir: process.env.VITE_CACHE_DIR ? resolve(process.env.VITE_CACHE_DIR) : "../../node_modules/.vite",
  plugins: [react(), tailwindcss(), loupeDevServer()],
  build: {
    outDir: "../../dist",
    emptyOutDir: true,
    // vendor code in its own chunks: smaller app chunk, and rebuilding the board keeps the vendor files cached
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes("node_modules")) return undefined
          if (/[\\/]node_modules[\\/](react|react-dom|scheduler|zustand|use-sync-external-store)[\\/]/.test(id)) return "react"
          if (/[\\/]node_modules[\\/](@xyflow|d3-[a-z]+|classcat)[\\/]/.test(id)) return "flow"
          if (id.includes("lucide-react")) return "icons"
          if (id.includes("culori")) return "color"
          return undefined
        },
      },
    },
  },
  server: { port: 4400, strictPort: false },
})
