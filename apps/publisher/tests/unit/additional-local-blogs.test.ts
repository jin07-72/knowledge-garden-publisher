import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, it } from "vitest"
import { inspectBlogFramework } from "../../src/main/services/blogFramework"
import { createNativeArticles } from "../../src/main/services/nativeArticles"

for (const framework of ["jekyll", "astro"] as const) {
  it(`${framework} manages articles in the source directory and trashes the exact file`, async () => {
    const root = await mkdtemp(join(tmpdir(), "kg-extra-framework-"))
    try {
      if (framework === "jekyll") {
        await mkdir(join(root, "_posts"))
        await writeFile(join(root, "_config.yml"), "theme: minima\n")
        await writeFile(join(root, "Gemfile"), 'gem "jekyll"\n')
      } else {
        await mkdir(join(root, "src/content/blog"), { recursive: true })
        await writeFile(join(root, "package.json"), '{"dependencies":{"astro":"*"}}')
        await writeFile(join(root, "astro.config.mjs"), "export default {}")
        await writeFile(join(root, "src/content.config.ts"),
          "const blog = defineCollection({ loader: glob({ pattern: '**/*.{md,mdx}', base: './src/content/blog' }) }); export const collections = { blog };",
        )
      }
      expect((await inspectBlogFramework(root)).framework).toBe(framework)
      const articles = createNativeArticles(root, framework)
      const receipt = await articles.create({
        title: "课程", description: "导读", tags: ["物理"], slug: "lesson", domain: "articles",
        date: "2026-12-01", visibility: "public", body: "初稿",
      })
      expect(receipt.path).toBe(framework === "jekyll"
        ? "_posts/2026-12-01-lesson.md" : "src/content/blog/lesson.md")
      const original = await articles.read(receipt.path)
      await articles.save({
        path: receipt.path, markdown: "更新", expectedContentHash: original.contentHash,
        expectedMtimeMs: original.mtimeMs,
      })
      expect(await readFile(join(root, receipt.path), "utf8")).toMatch(/title: 课程[\s\S]+更新$/)
      await expect(articles.list()).resolves.toEqual([expect.objectContaining({ title: "课程" })])
      const trash = join(root, "trash.md")
      await articles.trash(receipt.path, { trashItem: (path) => rename(path, trash) })
      await expect(articles.list()).resolves.toEqual([])
      expect(await readFile(trash, "utf8")).toContain("更新")
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
}

it("keeps the article outside the blog source when the system recycle bin is unavailable", async () => {
  const root = await mkdtemp(join(tmpdir(), "kg-jekyll-recovery-"))
  try {
    const site = join(root, "site")
    const recovery = join(root, "recovery")
    await mkdir(join(site, "_drafts"), { recursive: true })
    await writeFile(join(site, "Gemfile"), 'gem "jekyll"\n')
    await writeFile(join(site, "_config.yml"), "title: Lab\n")
    const path = "_drafts/test.md"
    const raw = "---\r\ntitle: Draft\r\n---\r\nOriginal"
    await writeFile(join(site, path), raw)
    const articles = createNativeArticles(site, "jekyll")
    const receipt = await articles.trash(path, { trashItem: async () => { throw new Error("No recycle bin") } }, recovery)
    expect(receipt.recoveryPath).toBeDefined()
    expect(await readFile(receipt.recoveryPath!, "utf8")).toBe(raw)
    await expect(readFile(join(site, path), "utf8")).rejects.toMatchObject({ code: "ENOENT" })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
