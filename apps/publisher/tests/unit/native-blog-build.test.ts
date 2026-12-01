// @vitest-environment node
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, expect, it, vi } from "vitest"
import type { CommandRequest } from "../../src/main/lib/commandRunner"
import { buildNativeBlog } from "../../src/main/services/nativeBlogBuild"

const roots: string[] = []
async function fixture(framework: "hugo" | "hexo") {
  const root = await mkdtemp(join(tmpdir(), "publisher-native-build-"))
  roots.push(root)
  const source = join(root, "source")
  const output = join(root, "public")
  await mkdir(source)
  await mkdir(join(source, framework === "hugo" ? "content" : "source"))
  if (framework === "hugo") {
    await writeFile(join(source, "hugo.toml"), 'title = "Example"\n')
  } else {
    await writeFile(join(source, "_config.yml"), "title: Example\nrender_drafts: true\n")
    await writeFile(join(source, "package.json"), '{"dependencies":{"hexo":"^7"}}')
    await mkdir(join(source, "node_modules", "hexo-cli", "bin"), { recursive: true })
    await writeFile(join(source, "node_modules", "hexo-cli", "bin", "hexo"), "")
  }
  return { root, source, output }
}
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

it("calls native Hugo with a temporary destination and enables drafts only for preview", async () => {
  const { root, output } = await fixture("hugo")
  const run = vi.fn(async (_request: CommandRequest) => {
    await writeFile(join(output, "index.html"), "<html></html>")
    return { exitCode: 0, stdout: "", stderr: "" }
  })
  await expect(
    buildNativeBlog({
      root,
      hugoExecutable: process.execPath,
      mode: "preview",
      baseUrl: "http://127.0.0.1:8123/preview-123/",
      runner: { run },
    }),
  ).resolves.toEqual({ framework: "hugo", output })
  expect(run.mock.calls[0]?.[0].args).toEqual(
    expect.arrayContaining([
      "build",
      "--destination",
      output,
      "--buildDrafts=true",
      "--baseURL",
      "http://127.0.0.1:8123/preview-123/",
    ]),
  )
})

it("uses the staged Hexo CLI and overrides draft output for public verification", async () => {
  const { root, source, output } = await fixture("hexo")
  const run = vi.fn(async ({ args }: CommandRequest) => {
    const config = args.at(-1)?.split(",")[1]
    expect(config).toBeDefined()
    expect(JSON.parse(await readFile(join(source, config!), "utf8"))).toEqual({
      public_dir: "../public",
      render_drafts: false,
    })
    await writeFile(join(output, "index.html"), "<html></html>")
    return { exitCode: 0, stdout: "", stderr: "" }
  })
  await expect(
    buildNativeBlog({ root, nodeExecutable: process.execPath, mode: "public", runner: { run } }),
  ).resolves.toEqual({ framework: "hexo", output })
  expect(run.mock.calls[0]?.[0].args[0]).toBe(
    join(source, "node_modules", "hexo-cli", "bin", "hexo"),
  )
  expect(await readFile(join(source, "_config.yml"), "utf8")).toContain("render_drafts: true")
})

it("rejects a successful exit with no site output and refuses an existing destination", async () => {
  const { root } = await fixture("hugo")
  const run = vi.fn().mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" })
  const request = {
    root,
    hugoExecutable: process.execPath,
    mode: "public",
    runner: { run },
  } as const
  await expect(buildNativeBlog(request)).rejects.toThrow(/index\.html/)
  await expect(buildNativeBlog(request)).rejects.toThrow(/destination/)
  expect(run).toHaveBeenCalledOnce()
})

it("rejects cancellation and non-loopback preview URLs before starting the generator", async () => {
  const { root } = await fixture("hugo")
  const run = vi.fn()
  const request = {
    root,
    hugoExecutable: process.execPath,
    mode: "preview",
    runner: { run },
  } as const
  await expect(buildNativeBlog({ ...request, baseUrl: "https://example.test/" })).rejects.toThrow(
    /loopback/,
  )
  await expect(
    buildNativeBlog({
      ...request,
      baseUrl: "http://127.0.0.1:8123/preview/",
      signal: AbortSignal.abort(),
    }),
  ).rejects.toMatchObject({ name: "AbortError" })
  expect(run).not.toHaveBeenCalled()
})

it("isolates Jekyll drafts and the preview base URL in a temporary config overlay", async () => {
  const root = await mkdtemp(join(tmpdir(), "publisher-jekyll-build-"))
  roots.push(root)
  const source = join(root, "source")
  const output = join(root, "public")
  await mkdir(source)
  await writeFile(join(source, "Gemfile"), 'gem "jekyll"\n')
  await writeFile(join(source, "_config.yml"), "title: Jekyll site\n")
  const run = vi.fn(async ({ args }: CommandRequest) => {
    expect(args.slice(0, 5)).toEqual(["-S", "bundle", "exec", "jekyll", "build"])
    const overlay = args.at(-1)!.split(",")[1]!
    expect(JSON.parse(await readFile(join(source, overlay), "utf8"))).toEqual({
      show_drafts: true, url: "http://127.0.0.1:8123", baseurl: "/generated",
    })
    await writeFile(join(output, "index.html"), "<title>Jekyll</title>")
    return { exitCode: 0, stdout: "", stderr: "" }
  })
  await expect(buildNativeBlog({
    root, rubyExecutable: process.execPath, mode: "preview",
    baseUrl: "http://127.0.0.1:8123/generated/", runner: { run },
  })).resolves.toEqual({ framework: "jekyll", output })
})
