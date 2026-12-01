import { cleanup, render, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { inspectWorkspace, repairWorkspace } from "../../src/main/services/workspace"
import { App } from "../../src/renderer/src/App"
import { FirstRun } from "../../src/renderer/src/components/FirstRun"
import type { GardenApi, WorkspaceInspection } from "../../src/shared/contracts"

const temporaryDirectories: string[] = []
afterEach(async () => {
  cleanup()
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true })))
})

async function repository(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "garden-first-run-"))
  temporaryDirectories.push(root)
  await mkdir(join(root, "content"))
  await mkdir(join(root, "private"))
  await mkdir(join(root, "scripts"))
  await writeFile(join(root, "package-lock.json"), "{}")
  await writeFile(join(root, "quartz.config.yaml"), "configuration: {}")
  await writeFile(join(root, "scripts", "validate-content.mjs"), "")
  return root
}

const diagnostics: WorkspaceInspection = {
  ok: false,
  root: "C:/garden",
  capabilities: { files: false, preview: false, git: false, publish: false },
  issues: [
    { code: "GIT_UNAVAILABLE", message: "Git is unavailable." },
    { code: "GIT_NOT_REPOSITORY", message: "Not a repository." },
    { code: "GIT_ORIGIN_MISSING", message: "Origin is missing." },
    { code: "GIT_FETCH_AUTH_FAILED", message: "Credentialed fetch failed." },
    {
      code: "DEPENDENCIES_MISSING",
      message: "Dependencies are missing.",
      repair: "install-dependencies",
    },
    { code: "PREVIEW_PORT_UNAVAILABLE", message: "Preview port is unavailable." },
  ],
}

describe("first-run diagnostics", () => {
  it("shows concrete, non-secret repair guidance for every startup boundary", () => {
    render(<FirstRun inspection={diagnostics} busy={false} onRetry={vi.fn()} onRepair={vi.fn()} />)

    const region = screen.getByRole("region", { name: "启动检查" })
    expect(within(region).getByText(/安装 Git/)).toBeVisible()
    expect(within(region).getByText(/Git 仓库/)).toBeVisible()
    expect(within(region).getByText(/origin/)).toBeVisible()
    expect(within(region).getByText(/Windows 凭据管理器/)).toBeVisible()
    expect(within(region).getByText(/关闭占用预览端口/)).toBeVisible()
    expect(region).not.toHaveTextContent(/粘贴.*token|输入.*令牌/i)
  })

  it("offers an accessible close action only when dismissal is supported", async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    const view = render(
      <FirstRun
        compact
        inspection={diagnostics}
        busy={false}
        onRetry={vi.fn()}
        onRepair={vi.fn()}
        onClose={onClose}
      />,
    )

    await user.click(screen.getByRole("button", { name: "关闭启动检查提示" }))
    expect(onClose).toHaveBeenCalledOnce()

    view.rerender(
      <FirstRun inspection={diagnostics} busy={false} onRetry={vi.fn()} onRepair={vi.fn()} />,
    )
    expect(screen.queryByRole("button", { name: "关闭启动检查提示" })).not.toBeInTheDocument()
  })

  it("runs dependency installation only after the explicit repair button is pressed", async () => {
    const user = userEvent.setup()
    const onRepair = vi.fn(async () => undefined)
    render(<FirstRun inspection={diagnostics} busy={false} onRetry={vi.fn()} onRepair={onRepair} />)

    expect(onRepair).not.toHaveBeenCalled()
    await user.click(screen.getByRole("button", { name: "安装仓库依赖" }))
    expect(onRepair).toHaveBeenCalledWith("install-dependencies")
  })

  it("checks dependencies and credentialed origin/main access without flagging an occupied preferred port", async () => {
    const root = await repository()
    const runner = {
      run: vi.fn(async ({ args }: { args: readonly string[] }) => {
        if (args.includes("--show-toplevel")) return { exitCode: 0, stdout: root, stderr: "" }
        if (args[0] === "remote" && args.length === 1)
          return { exitCode: 0, stdout: "origin\n", stderr: "" }
        if (args.includes("get-url"))
          return { exitCode: 0, stdout: "https://github.com/a/b.git\n", stderr: "" }
        if (args[0] === "status") return { exitCode: 0, stdout: "", stderr: "" }
        if (args[0] === "ls-remote")
          return { exitCode: 128, stdout: "", stderr: "Authentication failed" }
        if (args.includes("ls")) return { exitCode: 1, stdout: "", stderr: "missing" }
        throw new Error(`unexpected ${args.join(" ")}`)
      }),
    }

    const inspection = await inspectWorkspace(root, {
      checkGit: true,
      runner,
      runtime: { nodePath: "bundled-node.exe", npmCliPath: "bundled-npm-cli.js" },
      checkRemote: true,
    })
    expect(inspection.ok).toBe(false)
    if (inspection.ok) throw new Error("expected startup issues")
    expect(inspection.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "DEPENDENCIES_MISSING", repair: "install-dependencies" }),
        expect.objectContaining({ code: "GIT_FETCH_AUTH_FAILED" }),
      ]),
    )
    expect(inspection.issues).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ code: "PREVIEW_PORT_UNAVAILABLE" })]),
    )
  })

  it("repairs dependencies only through the injected bundled Node/npm runtime", async () => {
    const root = await repository()
    const run = vi.fn(async () => ({ exitCode: 0, stdout: "", stderr: "" }))
    await expect(
      repairWorkspace(
        root,
        { action: "install-dependencies" },
        {
          runner: { run },
          runtime: { nodePath: "C:/app/node/node.exe", npmCliPath: "C:/app/node/npm-cli.js" },
        },
      ),
    ).resolves.toEqual({
      action: "install-dependencies",
      message: expect.stringContaining("installed"),
    })
    expect(run).toHaveBeenCalledWith(
      expect.objectContaining({
        executable: "C:/app/node/node.exe",
        args: ["C:/app/node/npm-cli.js", "ci", "--no-audit", "--no-fund"],
        cwd: root,
      }),
    )
  })

  it("rejects a semver-compatible installed tree whose hidden lock differs from package-lock", async () => {
    const root = await repository()
    await mkdir(join(root, "node_modules"))
    await writeFile(
      join(root, "package-lock.json"),
      JSON.stringify({
        lockfileVersion: 3,
        packages: { "": {}, "node_modules/example": { version: "1.2.3" } },
      }),
    )
    await writeFile(
      join(root, "node_modules", ".package-lock.json"),
      JSON.stringify({
        lockfileVersion: 3,
        packages: { "node_modules/example": { version: "1.2.4" } },
      }),
    )
    const runner = { run: vi.fn(async () => ({ exitCode: 0, stdout: "{}", stderr: "" })) }

    const inspection = await inspectWorkspace(root, {
      checkGit: false,
      runner,
      runtime: { nodePath: "bundled-node.exe", npmCliPath: "bundled-npm-cli.js" },
    })

    expect(inspection.ok).toBe(false)
    if (inspection.ok) throw new Error("expected dependency mismatch")
    expect(inspection.issues).toContainEqual(
      expect.objectContaining({
        code: "DEPENDENCIES_INVALID",
        repair: "install-dependencies",
      }),
    )
    expect(runner.run).not.toHaveBeenCalled()
  })

  it("rejects a copied matching hidden lock when the live installed package version differs", async () => {
    const root = await repository()
    await mkdir(join(root, "node_modules", "@scope", "example"), { recursive: true })
    const lock = {
      lockfileVersion: 3,
      packages: { "": {}, "node_modules/@scope/example": { version: "1.2.3" } },
    }
    await writeFile(join(root, "package-lock.json"), JSON.stringify(lock))
    await writeFile(join(root, "node_modules", ".package-lock.json"), JSON.stringify(lock))
    await writeFile(
      join(root, "node_modules", "@scope", "example", "package.json"),
      JSON.stringify({ version: "1.2.4" }),
    )
    const runner = { run: vi.fn(async () => ({ exitCode: 0, stdout: "{}", stderr: "" })) }

    const inspection = await inspectWorkspace(root, {
      checkGit: false,
      runner,
      runtime: { nodePath: "bundled-node.exe", npmCliPath: "bundled-npm-cli.js" },
    })

    expect(inspection.ok).toBe(false)
    if (inspection.ok) throw new Error("expected live dependency mismatch")
    expect(inspection.issues).toContainEqual(
      expect.objectContaining({
        code: "DEPENDENCIES_INVALID",
        repair: "install-dependencies",
      }),
    )
  })

  it("checks every source-lock package even when the hidden lock omits a nested scoped package", async () => {
    const root = await repository()
    await mkdir(join(root, "node_modules", "parent"), { recursive: true })
    const sourceLock = {
      lockfileVersion: 3,
      packages: {
        "": {},
        "node_modules/parent": { version: "2.0.0" },
        "node_modules/parent/node_modules/@scope/child": { version: "1.2.3" },
      },
    }
    const installedLock = {
      lockfileVersion: 3,
      packages: {
        "": {},
        "node_modules/parent": { version: "2.0.0" },
      },
    }
    await writeFile(join(root, "package-lock.json"), JSON.stringify(sourceLock))
    await writeFile(join(root, "node_modules", ".package-lock.json"), JSON.stringify(installedLock))
    await writeFile(
      join(root, "node_modules", "parent", "package.json"),
      JSON.stringify({ version: "2.0.0" }),
    )
    const runner = { run: vi.fn(async () => ({ exitCode: 0, stdout: "{}", stderr: "" })) }

    const inspection = await inspectWorkspace(root, {
      checkGit: false,
      runner,
      runtime: { nodePath: "bundled-node.exe", npmCliPath: "bundled-npm-cli.js" },
    })

    expect(inspection.ok).toBe(false)
    if (inspection.ok) throw new Error("expected missing nested package")
    expect(inspection.issues).toContainEqual(
      expect.objectContaining({
        code: "DEPENDENCIES_INVALID",
        repair: "install-dependencies",
      }),
    )
    expect(runner.run).not.toHaveBeenCalled()
  })

  it("allows source-lock packages omitted because they are optional platform variants", async () => {
    const root = await repository()
    await mkdir(join(root, "node_modules"), { recursive: true })
    const sourceLock = {
      lockfileVersion: 3,
      packages: {
        "": {},
        "node_modules/@native/linux-only": {
          version: "1.2.3",
          optional: true,
          os: ["linux"],
          cpu: ["x64"],
        },
      },
    }
    const installedLock = { lockfileVersion: 3, packages: { "": {} } }
    await writeFile(join(root, "package-lock.json"), JSON.stringify(sourceLock))
    await writeFile(join(root, "node_modules", ".package-lock.json"), JSON.stringify(installedLock))
    const runner = { run: vi.fn(async () => ({ exitCode: 0, stdout: "{}", stderr: "" })) }

    await expect(
      inspectWorkspace(root, {
        checkGit: false,
        runner,
        runtime: { nodePath: "bundled-node.exe", npmCliPath: "bundled-npm-cli.js" },
      }),
    ).resolves.toMatchObject({ ok: true })
    expect(runner.run).toHaveBeenCalledWith(
      expect.objectContaining({
        executable: "bundled-node.exe",
        args: ["bundled-npm-cli.js", "ls", "--depth=0", "--ignore-scripts", "--json"],
        cwd: root,
      }),
    )
  })

  it("allows bundled npm verification to exceed the Git startup deadline on Windows", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    try {
      const root = await repository()
      await mkdir(join(root, "node_modules", "example"), { recursive: true })
      const lock = {
        lockfileVersion: 3,
        packages: { "": {}, "node_modules/example": { version: "1.2.3" } },
      }
      await writeFile(join(root, "package-lock.json"), JSON.stringify(lock))
      await writeFile(join(root, "node_modules", ".package-lock.json"), JSON.stringify(lock))
      await writeFile(
        join(root, "node_modules", "example", "package.json"),
        JSON.stringify({ version: "1.2.3" }),
      )
      const run = vi.fn(
        () =>
          new Promise<{ exitCode: number; stdout: string; stderr: string }>((resolvePromise) => {
            setTimeout(() => resolvePromise({ exitCode: 0, stdout: "{}", stderr: "" }), 16_000)
          }),
      )

      const inspection = inspectWorkspace(root, {
        checkGit: false,
        runner: { run },
        runtime: { nodePath: "bundled-node.exe", npmCliPath: "bundled-npm-cli.js" },
      })
      while (run.mock.calls.length === 0)
        await new Promise<void>((resolvePromise) => setImmediate(resolvePromise))
      await vi.advanceTimersByTimeAsync(16_000)

      await expect(inspection).resolves.toMatchObject({ ok: true })
    } finally {
      vi.useRealTimers()
    }
  })

  it("gates production renderer operations behind the startup inspection", async () => {
    const inspect = vi.fn(async () => ({ ok: true as const, value: diagnostics }))
    const list = vi.fn()
    const listBlogs = vi.fn(async () => ({
      ok: true as const,
      value: {
        version: 1 as const,
        activeBlogId: "00000000-0000-4000-8000-000000000000",
        blogs: [
          {
            id: "00000000-0000-4000-8000-000000000000",
            name: "Knowledge Garden",
            path: String.raw`C:\garden`,
            canonicalPath: String.raw`C:\garden`,
            createdAt: "2026-10-01T00:00:00.000Z",
            lastOpenedAt: "2026-10-01T00:00:00.000Z",
          },
        ],
      },
    }))
    Object.defineProperty(window, "garden", {
      configurable: true,
      value: {
        blogs: { list: listBlogs },
        lifecycle: { onBeforeClose: vi.fn(() => () => undefined) },
        workspace: { inspectSafety: inspect, inspect: vi.fn(), repair: vi.fn() },
        notes: { list },
        images: {
          open: vi.fn(),
          select: vi.fn(),
          commit: vi.fn(),
          preview: vi.fn(),
          delete: vi.fn(),
          copyMarkdown: vi.fn(),
        },
      } as unknown as GardenApi,
    })

    render(<App />)

    expect(await screen.findByRole("region", { name: "启动检查" })).toBeVisible()
    expect(listBlogs).toHaveBeenCalledOnce()
    expect(inspect).toHaveBeenCalledOnce()
    expect(list).not.toHaveBeenCalled()
  })
})
