import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { detectBlogFramework, inspectBlogFramework } from "../../src/main/services/blogFramework"

const roots: string[] = []
async function fixture(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "publisher-framework-"))
  roots.push(root)
  return root
}
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe("shared blog framework discovery", () => {
  it.each(["hugo.toml", "hugo.yaml", "hugo.yml", "hugo.json"])(
    "identifies an existing Hugo site using %s without changing it",
    async (configPath) => {
      const root = await fixture()
      await mkdir(join(root, "content"))
      await writeFile(join(root, configPath), "{}")
      await expect(inspectBlogFramework(root)).resolves.toEqual({ framework: "hugo", configPath })
      await expect(readFile(join(root, configPath), "utf8")).resolves.toBe("{}")
    },
  )

  it("recognizes Hexo only with both its config and declared package dependency", async () => {
    const root = await fixture()
    await mkdir(join(root, "source"))
    await writeFile(join(root, "_config.yml"), "title: Test\n")
    await expect(detectBlogFramework(root)).resolves.toBe("unknown")
    await writeFile(join(root, "package.json"), '{"dependencies":{"hexo":"^7"}}')
    await expect(inspectBlogFramework(root)).resolves.toEqual({
      framework: "hexo",
      configPath: "_config.yml",
    })
  })
})
