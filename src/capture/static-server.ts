/**
 * A tiny static file server for the data root, with the same URL shape as `design-board serve`
 * (`/__loupe/data/<path>` → `<root>/<path>`). The capture render pass and token extraction load
 * frozen frames from it, so a frame behaves exactly as it will on the board.
 */
import { createReadStream } from "node:fs"
import { stat } from "node:fs/promises"
import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { extname, resolve, sep } from "node:path"
import { DATA_URL } from "../shared/types"

export const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".bmp": "image/bmp",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".eot": "application/vnd.ms-fontobject",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mp3": "audio/mpeg",
  ".wasm": "application/wasm",
  ".pdf": "application/pdf",
}

export function mimeFor(file: string): string {
  return MIME[extname(file).toLowerCase()] ?? "application/octet-stream"
}

export interface StaticServer {
  /** "http://127.0.0.1:<port>" */
  origin: string
  /** "http://127.0.0.1:<port>/__loupe/data/" — frames load from `${dataBaseURL}frames/<id>.html` */
  dataBaseURL: string
  close(): Promise<void>
}

/** Frames and proposals are script-free by contract; the header keeps it that way if one is not. Their
 *  assets come from this server only (frozen frames reference /__loupe/data/assets): a proposal or a
 *  token value that points at another host — a tracking pixel, a LAN router — is not fetched. */
export const FRAME_CSP =
  "default-src 'self' data: blob:; script-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; worker-src 'none'; " +
  "img-src 'self' data: blob:; media-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; connect-src 'none'"

/**
 * `rel` (URL-encoded, "/"-separated) inside `base`, or null: no escaping the root, no NUL or backslash,
 * and no dot-segments — `.sessions/` holds the login storage state (cookies, tokens).
 */
function safeResolve(base: string, rel: string): string | null {
  let decoded: string
  try {
    decoded = decodeURIComponent(rel)
  } catch {
    return null
  }
  if (decoded.includes("\0") || decoded.includes("\\")) return null
  const parts = decoded.split("/").filter((p) => p.length > 0)
  if (parts.some((p) => p.startsWith("."))) return null
  const file = resolve(base, ...parts)
  return file === base || file.startsWith(base + sep) ? file : null
}

/** Serve `root` under /__loupe/data/ on 127.0.0.1 (random free port unless one is given). Same-origin
 *  only (no CORS header): the render pass and the token probe load frames from this origin. */
export async function startStaticServer(root: string, opts: { port?: number; host?: string } = {}): Promise<StaticServer> {
  const base = resolve(root)
  const server: Server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://x")
      if (req.method !== "GET" && req.method !== "HEAD") {
        res.writeHead(405).end()
        return
      }
      if (!url.pathname.startsWith(DATA_URL)) {
        res.writeHead(404, { "content-type": "text/plain" }).end("not found")
        return
      }
      const rel = url.pathname.slice(DATA_URL.length)
      const file = safeResolve(base, rel)
      if (!file) {
        res.writeHead(404, { "content-type": "text/plain" }).end("not found")
        return
      }
      const st = await stat(file).catch(() => null)
      if (!st || !st.isFile()) {
        res.writeHead(404, { "content-type": "text/plain" }).end("not found")
        return
      }
      const type = mimeFor(file)
      const immutable = rel.startsWith("assets/")
      const headers: Record<string, string> = {
        "content-type": type,
        "content-length": String(st.size),
        "cache-control": immutable ? "public, max-age=31536000, immutable" : "no-cache",
        "x-content-type-options": "nosniff",
      }
      if (type.startsWith("text/html")) headers["content-security-policy"] = FRAME_CSP
      res.writeHead(200, headers)
      if (req.method === "HEAD") {
        res.end()
        return
      }
      createReadStream(file).on("error", () => res.destroy()).pipe(res)
    } catch {
      if (!res.headersSent) res.writeHead(500)
      res.end()
    }
  })
  const host = opts.host ?? "127.0.0.1"
  await new Promise<void>((ok, fail) => {
    server.once("error", fail)
    server.listen(opts.port ?? 0, host, () => ok())
  })
  const port = (server.address() as AddressInfo).port
  const origin = `http://${host}:${port}`
  return {
    origin,
    dataBaseURL: origin + DATA_URL,
    close: () =>
      new Promise<void>((ok) => {
        server.closeAllConnections?.()
        server.close(() => ok())
      }),
  }
}
