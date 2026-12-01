import { randomBytes } from "node:crypto"
import { createReadStream } from "node:fs"
import { lstat, realpath } from "node:fs/promises"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { extname, isAbsolute, relative, resolve, sep } from "node:path"

const mediaTypes: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json", ".xml": "application/xml", ".svg": "image/svg+xml",
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp",
  ".avif": "image/avif", ".gif": "image/gif", ".ico": "image/x-icon",
  ".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf", ".pdf": "application/pdf",
}

export interface NativePreviewServer {
  readonly url: string
  readonly port: number
  setOutput(path: string): Promise<void>
  close(): Promise<void>
}

function isWithin(root: string, path: string): boolean {
  const child = relative(root, path)
  return Boolean(child) && child !== ".." && !child.startsWith(".." + sep) && !isAbsolute(child)
}

export async function openNativePreviewServer(): Promise<NativePreviewServer> {
  const prefix = "/" + randomBytes(16).toString("hex") + "/"
  let output: string | undefined
  let originHost: string | undefined
  let closing: Promise<void> | undefined
  const reply = (res: ServerResponse, status: number) => res.writeHead(status).end()
  async function serve(req: IncomingMessage, res: ServerResponse): Promise<void> {
    res.setHeader("Cache-Control", "no-store")
    res.setHeader("X-Content-Type-Options", "nosniff")
    res.setHeader("Referrer-Policy", "same-origin")
    const requestUrl = req.url ?? ""
    const pathname = requestUrl.split("?", 1)[0] ?? ""
    if (req.headers.host !== originHost || !pathname.startsWith("/")) {
      reply(res, 404)
      return
    }
    if (!pathname.startsWith(prefix)) {
      const referer = req.headers.referer ? new URL(req.headers.referer) : undefined
      if (
        (req.method === "GET" || req.method === "HEAD") &&
        referer?.origin === "http://" + originHost && referer.pathname.startsWith(prefix)
      ) {
        res.writeHead(307, { Location: prefix + requestUrl.slice(1) }).end()
      } else reply(res, 404)
      return
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.setHeader("Allow", "GET, HEAD")
      reply(res, 405)
      return
    }
    const root = output
    if (!root) {
      reply(res, 503)
      return
    }
    const decoded = decodeURIComponent(pathname.slice(prefix.length))
    const parts = decoded.split("/").filter(Boolean)
    if (parts.some((part) => part.startsWith(".") || /[\\:\u0000-\u001f\u007f]/.test(part))) {
      reply(res, 404)
      return
    }
    const stem = parts.join("/")
    const candidates = decoded.endsWith("/") || !stem
      ? [resolve(root, stem, "index.html")]
      : [resolve(root, stem), resolve(root, stem, "index.html"), resolve(root, stem + ".html")]
    for (const path of candidates) {
      const canonical = await realpath(path).catch(() => undefined)
      if (!canonical || !isWithin(root, canonical)) continue
      const details = await lstat(path).catch(() => undefined)
      if (!details?.isFile() || details.isSymbolicLink()) continue
      if (stem && !decoded.endsWith("/") && path === resolve(root, stem, "index.html")) {
        res.writeHead(308, { Location: pathname + "/" }).end()
        return
      }
      res.writeHead(200, {
        "Content-Type": mediaTypes[extname(path).toLowerCase()] ?? "application/octet-stream",
        "Content-Length": details.size,
      })
      if (req.method === "HEAD") res.end()
      else {
        const stream = createReadStream(canonical)
        stream.on("error", () => res.destroy())
        res.on("close", () => stream.destroy())
        stream.pipe(res)
      }
      return
    }
    reply(res, 404)
  }
  const service = createServer((req, res) => {
    void serve(req, res).catch(() => res.headersSent ? res.destroy() : reply(res, 404))
  })
  await new Promise<void>((ready, fail) => {
    service.once("error", fail)
    service.listen(0, "127.0.0.1", () => {
      service.off("error", fail)
      ready()
    })
  })
  const address = service.address()
  if (!address || typeof address === "string") {
    service.close()
    throw new Error("Native preview could not get a loopback port.")
  }
  originHost = "127.0.0.1:" + address.port
  return {
    url: "http://" + originHost + prefix,
    port: address.port,
    async setOutput(path) {
      const details = await lstat(path)
      if (!details.isDirectory() || details.isSymbolicLink()) {
        throw new Error("Native preview output is not an ordinary directory.")
      }
      output = await realpath(path)
    },
    close() {
      output = undefined
      closing ??= new Promise<void>((done, fail) => {
        service.close((error) => error ? fail(error) : done())
        service.closeAllConnections()
      })
      return closing
    },
  }
}
