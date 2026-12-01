// @vitest-environment node
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, it } from "vitest"
import { inspectBlogFramework } from "../../src/main/services/blogFramework"
import { detectNativeAppearanceTheme } from "../../src/main/services/appearance/nativeAppearanceAdapter"
import { createLocalBlogProject } from "../../src/main/services/localBlogCreation"
import { scanNotes } from "../../src/main/services/noteIndex"

it("creates complete local starters and refuses a duplicate folder", async () => {
  const parent = await mkdtemp(join(tmpdir(), "publisher-blog-creation-"))
  try {
    const quartzTemplate = new URL("../../../../", import.meta.url)
    const expected = {
      quartz: "content/life/getting-started.md",
      hugo: "content/posts/getting-started.md",
      hexo: "source/_posts/getting-started.md",
      jekyll: "_posts/2026-12-01-getting-started.md",
      astro: "src/content/blog/getting-started.md",
    } as const
    for (const framework of Object.keys(expected) as (keyof typeof expected)[]) {
      const request = { framework, name: "我的博客", slug: framework }
      const path = await createLocalBlogProject(request, { parent, quartzTemplate, date: "2026-12-01" })
      expect((await inspectBlogFramework(path)).framework).toBe(framework)
      if (framework === "quartz") {
        await expect(access(join(path, "quartz", ".quartz-cache"))).rejects.toMatchObject({ code: "ENOENT" })
        expect(await scanNotes(path)).toEqual([
          expect.objectContaining({ title: "开始写作", path: expected.quartz, domain: "life" }),
        ])
      }
      if (framework === "hugo" || framework === "astro") {
        expect(await detectNativeAppearanceTheme(path, await inspectBlogFramework(path)))
          .toBe(framework === "hugo" ? "hugo-starter" : "astro-blog")
      }
      expect(await readFile(join(path, expected[framework]), "utf8")).toContain("开始写作")
      await writeFile(join(path, "my-file.txt"), "keep")
      await expect(createLocalBlogProject(request, { parent, quartzTemplate, date: "2026-12-01" }))
        .rejects.toMatchObject({ code: "DESTINATION_EXISTS" })
      expect(await readFile(join(path, "my-file.txt"), "utf8")).toBe("keep")
    }
    await expect(createLocalBlogProject({ framework: "hugo", name: "Bad", slug: "con" }, { parent, quartzTemplate }))
      .rejects.toMatchObject({ code: "INVALID_INPUT" })
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
}, 15_000)
