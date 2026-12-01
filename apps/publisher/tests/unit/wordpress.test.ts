// @vitest-environment node
import { expect, it, vi } from "vitest"
import { createWordPressService } from "../../src/main/services/wordpress"

it("creates drafts on the connected site, rejects stale writes and uses WordPress trash", async () => {
  const requests: { href: string; init?: RequestInit }[] = []
  const raw = { id: 5, status: "draft", title: { raw: "日志" }, content: { raw: "<p>原文</p>" },
    modified_gmt: "2026-12-01T00:00:00" }
  const request = vi.fn(async (url: URL, init?: RequestInit) => {
    requests.push({ href: url.href, init })
    if (url.pathname.endsWith("/users/me")) return Response.json({ id: 1 })
    if (init?.method === "DELETE") return Response.json({ ...raw, status: "trash" })
    return Response.json(raw)
  })
  const wordpress = createWordPressService(request as typeof fetch)
  await wordpress({ method: "connect", url: "https://blog.example.test/journal/", username: "demo", password: "test only" })
  const result = await wordpress({ method: "save", kind: "posts", title: "日志", body: "<p>原文</p>" })
  expect(result).toMatchObject({ id: 5, status: "draft" })
  expect(JSON.parse(requests.at(-1)!.init?.body as string)).toMatchObject({ status: "draft" })
  await expect(wordpress({ method: "save", kind: "posts", id: 5, revision: "a".repeat(64), title: "外部改动", body: "" }))
    .rejects.toThrow(/变化/)
  await wordpress({ method: "trash", kind: "posts", id: 5, revision: (result as { revision: string }).revision })
  expect(requests.at(-1)?.href).toBe("https://blog.example.test/journal/wp-json/wp/v2/posts/5?force=false")
  expect(requests.every(({ init }) => init?.redirect === "error")).toBe(true)
})

it("applies only selected WordPress style fields and restores the previous styles", async () => {
  const original = { styles: { color: { text: "#123456" }, spacing: { blockGap: "1rem" } },
    settings: { color: { custom: false } } }
  let snapshot = original
  const site = "https://blog.example.test/"
  const wordpress = createWordPressService((async (url: URL, init?: RequestInit) => {
    if (url.pathname.endsWith("/users/me")) return Response.json({ id: 1 })
    if (url.pathname.endsWith("/themes")) return Response.json([{ is_block_theme: true,
      _links: { "wp:user-global-styles": [{ href: site + "wp-json/wp/v2/global-styles/21" }] } }])
    if (!url.pathname.endsWith("/global-styles/21")) throw new Error("Unexpected URL")
    if (init?.method === "POST") snapshot = JSON.parse(init.body as string)
    return Response.json({ id: 21, ...snapshot })
  }) as typeof fetch)

  await wordpress({ method: "connect", url: site, username: "demo", password: "fake" })
  const before = await wordpress({ method: "appearance" })
  if (before.type !== "appearance") throw new Error("Missing style snapshot")
  await expect(wordpress({ method: "applyAppearance", revision: before.revision, values: { background: "#ccddee", width: 70 } }))
    .resolves.toMatchObject({ type: "appearance", canUndo: true, values: { background: "#ccddee", width: 70 } })
  expect(snapshot).toMatchObject(original)
  await wordpress({ method: "undoAppearance" })
  expect(snapshot).toEqual(original)
})
