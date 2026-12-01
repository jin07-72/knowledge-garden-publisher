import { createHash } from "node:crypto"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, it } from "vitest"
import { createNativeArticles } from "../../src/main/services/nativeArticles"

it("checks the complete native revision and returns the editor checksum while preserving metadata", async () => {
  const root = await mkdtemp(join(tmpdir(), "kg-native-articles-"))
  try {
    await mkdir(join(root, "content", "课程"), { recursive: true })
    await writeFile(join(root, "hugo.toml"), 'title = "课程"\n')
    const path = "content/课程/第一页.md"
    const absolute = join(root, path)
    const prefix = '\uFEFF+++\r\ntitle = "物理"\r\ndraft = true\r\n+++\r\n'
    await writeFile(absolute, prefix + "原文\r\n")
    const articles = createNativeArticles(root, "hugo")
    await expect(articles.list()).resolves.toEqual([
      expect.objectContaining({ path, title: "物理", visibility: "private" }),
    ])
    const before = await articles.read(path)
    const markdown = "新正文\n"
    const receipt = await articles.save({
      path, markdown, expectedContentHash: before.contentHash, expectedMtimeMs: before.mtimeMs,
    })
    expect(await readFile(absolute, "utf8")).toBe(prefix + "新正文\r\n")
    expect(receipt.editorContentHash).toBe(createHash("sha256").update(markdown).digest("hex"))
    expect(receipt.editorContentHash).not.toBe(receipt.contentHash)
    await expect(articles.read(path)).resolves.toMatchObject({
      contentHash: receipt.contentHash, mtimeMs: receipt.mtimeMs,
    })
    await writeFile(absolute, prefix.replace("物理", "电路") + "新正文\r\n")
    await expect(articles.save({
      path, markdown: "不应写入", expectedContentHash: receipt.contentHash,
      expectedMtimeMs: receipt.mtimeMs,
    })).rejects.toMatchObject({ code: "EXTERNAL_EDIT" })
    expect(await readFile(absolute, "utf8")).toContain('title = "电路"')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
