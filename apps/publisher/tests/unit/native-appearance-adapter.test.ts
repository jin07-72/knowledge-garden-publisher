// @vitest-environment node
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { afterEach, expect, it } from "vitest"
import { DEFAULT_APPEARANCE } from "../../src/shared/appearance"
import { NativeAppearanceAdapter } from "../../src/main/services/appearance/nativeAppearanceAdapter"
import { createAppearanceAdapter } from "../../src/main/services/appearance/appearanceAdapter"
import {
  executeAppearancePlan,
  undoAppearanceTransaction,
} from "../../src/main/services/appearance/appearanceTransaction"

const roots: string[] = []
async function hugoFixture() {
  const root = await mkdtemp(join(tmpdir(), "publisher-native-appearance-"))
  roots.push(root)
  await mkdir(join(root, "content"))
  await mkdir(join(root, "assets/css/extended"), { recursive: true })
  await writeFile(join(root, "hugo.toml"), 'theme = "PaperMod"\n')
  return root
}
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

it("uses the managed native settings and only plans theme stylesheet writes", async () => {
  const root = await hugoFixture()
  const adapter = new NativeAppearanceAdapter(root, "papermod")
  const before = await adapter.read()
  const settings = {
    ...DEFAULT_APPEARANCE,
    typography: { ...DEFAULT_APPEARANCE.typography, baseSizePx: 19 },
  }
  const plan = await adapter.plan(settings, before.baselineHash)
  expect(plan.writes.map(({ path }) => path)).toEqual([
    "garden-publisher-appearance.json",
    "assets/css/extended/garden-publisher-appearance.css",
  ])
  expect(plan.writes.every(({ expectedHash }) => expectedHash === null)).toBe(true)
  for (const entry of plan.writes) {
    const path = join(root, entry.path)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, entry.bytes)
  }
  await expect(adapter.read()).resolves.toMatchObject({ framework: "hugo", settings })
  await expect(adapter.plan(settings, before.baselineHash)).rejects.toMatchObject({
    code: "APPEARANCE_CHANGED",
  })
})

it("refuses to take ownership of a pre-existing stylesheet", async () => {
  const root = await hugoFixture()
  const adapter = new NativeAppearanceAdapter(root, "papermod")
  const path = join(root, "assets/css/extended/garden-publisher-appearance.css")
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, ".existing { color: black; }")
  await expect(
    adapter.plan(DEFAULT_APPEARANCE, (await adapter.read()).baselineHash),
  ).rejects.toMatchObject({ code: "APPEARANCE_CONFLICT" })
})

it("applies and undoes the native appearance files through the existing transaction", async () => {
  const root = await hugoFixture()
  const adapter = new NativeAppearanceAdapter(root, "papermod")
  const before = await adapter.read()
  const settings = {
    ...DEFAULT_APPEARANCE,
    typography: { ...DEFAULT_APPEARANCE.typography, baseSizePx: 21 },
  }
  const plan = await adapter.plan(settings, before.baselineHash)
  await executeAppearancePlan(root, plan, async () => {
    expect((await adapter.read()).settings.typography.baseSizePx).toBe(21)
  })
  const applied = await adapter.read()
  expect(applied.settings.typography.baseSizePx).toBe(21)
  await undoAppearanceTransaction(root, applied.baselineHash, async () => {
    expect((await adapter.read()).settings.typography.baseSizePx).toBe(
      before.settings.typography.baseSizePx,
    )
  })
  await expect(adapter.read()).resolves.toMatchObject({ baselineHash: before.baselineHash })
}, 20_000)

it("integrates Minima 2 through its stylesheet while leaving Sass syntax outside the preview", async () => {
  const root = await mkdtemp(join(tmpdir(), "publisher-minima-"))
  roots.push(root)
  await writeFile(join(root, "_config.yml"), "theme: minima\n")
  await writeFile(join(root, "Gemfile"), 'gem "jekyll"\n')
  await writeFile(join(root, "Gemfile.lock"), "GEM\n  specs:\n    minima (2.5.2)\n")
  const adapter = await createAppearanceAdapter(root)
  const before = await adapter.read()
  expect(before).toMatchObject({ framework: "jekyll", supported: true })
  const plan = await adapter.plan(DEFAULT_APPEARANCE, before.baselineHash)
  const stylesheet = plan.writes.find((write) => write.path === "assets/main.scss")
  expect(Buffer.from(stylesheet!.bytes).toString("utf8")).toMatch(/^---\n---\n@import "minima";/)
  expect(adapter.previewCss?.(DEFAULT_APPEARANCE)).toContain("--kgp-native-appearance")
  expect(adapter.previewCss?.(DEFAULT_APPEARANCE)).not.toContain('@import "minima"')
})

it("preserves Astro starter custom CSS through a transactional apply and undo", async () => {
  const root = await mkdtemp(join(tmpdir(), "publisher-astro-appearance-"))
  roots.push(root)
  await mkdir(join(root, "src/styles"), { recursive: true })
  await writeFile(join(root, "package.json"), '{"dependencies":{"astro":"*"}}')
  await writeFile(join(root, "astro.config.mjs"), "export default {}")
  const stylesheet = join(root, "src/styles/global.css")
  const original = "body { margin: 0; }\r\n"
  await writeFile(stylesheet, original)
  const adapter = new NativeAppearanceAdapter(root, "astro-blog")
  const before = await adapter.read()
  const plan = await adapter.plan(DEFAULT_APPEARANCE, before.baselineHash)
  await executeAppearancePlan(root, plan, async () => {
    const applied = await readFile(stylesheet, "utf8")
    expect(applied.startsWith(original)).toBe(true)
    expect(applied).toContain("--kgp-native-appearance")
  })
  const applied = await adapter.read()
  await undoAppearanceTransaction(root, applied.baselineHash, async () => {
    expect(await readFile(stylesheet, "utf8")).toBe(original)
  })
}, 20_000)
