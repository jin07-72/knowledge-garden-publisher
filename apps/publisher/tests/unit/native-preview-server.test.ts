// @vitest-environment node
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, it } from "vitest"
import { openNativePreviewServer } from "../../src/main/services/nativePreviewServer"

it("only serves artifacts over loopback inside the unguessable session path", async () => {
  const root = await mkdtemp(join(tmpdir(), "publisher-native-server-"))
  try {
    await mkdir(join(root, "public", "article"), { recursive: true })
    await writeFile(join(root, "outside.txt"), "outside")
    await writeFile(join(root, "public", "article", "index.html"), "<title>Article</title>")
    const server = await openNativePreviewServer()
    try {
      const url = new URL(server.url)
      expect(url.hostname).toBe("127.0.0.1")
      await expect(fetch(new URL("article/", server.url)).then((r) => r.status)).resolves.toBe(503)
      await server.setOutput(join(root, "public"))
      const result = await fetch(new URL("article/", server.url))
      expect(result.headers.get("content-type")).toContain("text/html")
      expect(await result.text()).toBe("<title>Article</title>")
      expect((await fetch(new URL("/article/", server.url))).status).toBe(404)
      const rootRelative = await fetch(new URL("/article/?mode=preview", server.url), {
        headers: { Referer: server.url }, redirect: "manual",
      })
      expect(rootRelative.status).toBe(307)
      expect(rootRelative.headers.get("location")).toBe(url.pathname + "article/?mode=preview")
      expect((await fetch(new URL("/article/", server.url), {
        headers: { Referer: "https://example.com" + url.pathname },
      })).status).toBe(404)
      expect((await fetch(server.url + "%2e%2e%2foutside.txt")).status).toBe(404)
      expect((await fetch(server.url, { method: "POST" })).status).toBe(405)
    } finally {
      await server.close()
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
