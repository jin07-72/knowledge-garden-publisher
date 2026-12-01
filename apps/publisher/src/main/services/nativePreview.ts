import { cp, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { delimiter, isAbsolute, join, relative, sep } from "node:path"
import type { PreviewStatus } from "../../shared/contracts"
import { isNativeBlogFramework, type NativeBlogFramework } from "../../shared/appearance"
import type { PreviewServicePort } from "../publisherServices"
import { inspectBlogFramework } from "./blogFramework"
import { buildNativeBlog } from "./nativeBlogBuild"
import { openNativePreviewServer, type NativePreviewServer } from "./nativePreviewServer"
import { createSystemBoundedCommandRunner, PublishCommandFailure } from "./publish"

const hugoEntries = new Set([
  "archetypes", "assets", "config", "content", "data", "i18n", "layouts", "static", "themes",
  "go.mod", "go.sum", "package.json", "package-lock.json",
])
const hexoEntries = new Set([
  "source", "scripts", "themes", "scaffolds", "package.json", "package-lock.json", "node_modules",
])
const astroEntries = new Set(["src", "public", "node_modules", "package.json", "package-lock.json", "tsconfig.json", "jsconfig.json"])
const jekyllEntries = new Set([
  "_posts", "_drafts", "_layouts", "_includes", "_plugins", "_data", "_sass",
  "assets", "blog", "css", "images", "pages", "vendor", "Gemfile", "Gemfile.lock",
])
const previewEntries = { hugo: hugoEntries, hexo: hexoEntries, astro: astroEntries, jekyll: jekyllEntries }

async function copyNativeEntry(from: string, to: string, signal: AbortSignal): Promise<void> {
  await cp(from, to, {
    recursive: true,
    filter: async (path) => {
      signal.throwIfAborted()
      const item = await lstat(path)
      return !item.isSymbolicLink() && (item.isDirectory() || item.isFile())
    },
  })
}

async function copyNativeDependencies(from: string, to: string, signal: AbortSignal): Promise<void> {
  const source = await lstat(from)
  if (source.isSymbolicLink() || !source.isDirectory()) return
  await mkdir(to)
  const names = (await readdir(from)).filter((name) => !name.startsWith("."))
  for (let offset = 0; offset < names.length; offset += 16) {
    signal.throwIfAborted()
    const result = await Promise.allSettled(names.slice(offset, offset + 16).map((name) =>
      copyNativeEntry(join(from, name), join(to, name), signal),
    ))
    const failed = result.find((item) => item.status === "rejected")
    if (failed?.status === "rejected") throw failed.reason
  }
}

export async function copyNativePreviewSource(
  workspace: string, destination: string, signal: AbortSignal,
): Promise<void> {
  const detected = await inspectBlogFramework(workspace)
  if (detected.framework === "unknown" || !isNativeBlogFramework(detected.framework)) {
    throw new Error("无法识别本地博客项目。")
  }
  const entries = previewEntries[detected.framework]
  await mkdir(destination)
  for (const entry of await readdir(workspace)) {
    signal.throwIfAborted()
    if (
      entry !== detected.configPath && !entries.has(entry) &&
      !(detected.framework === "hexo" && /^_config\.[a-z0-9_-]+\.ya?ml$/i.test(entry)) &&
      !(detected.framework === "jekyll" && /^[a-z0-9_-][^\\/]*\.(?:md|markdown|html|xml|txt|scss|css|js)$/i.test(entry))
    ) continue
    const from = join(workspace, entry)
    const to = join(destination, entry)
    await (detected.framework === "astro" && entry === "node_modules"
      ? copyNativeDependencies(from, to, signal) : copyNativeEntry(from, to, signal))
  }
}

async function findRuntime(runtime: "hugo" | "ruby" | "node"): Promise<string | undefined> {
  const file = process.platform === "win32" ? runtime + ".exe" : runtime
  const candidates = [
    process.env[runtime === "node" ? "ASTRO_NODE_PATH" : runtime === "hugo" ? "HUGO_PATH" : "RUBY_PATH"],
    ...(process.env.PATH ?? "").split(delimiter).filter(isAbsolute).map((dir) => join(dir, file)),
  ]
  for (const candidate of candidates) {
    if (!candidate || !isAbsolute(candidate)) continue
    if ((await lstat(candidate).catch(() => undefined))?.isFile()) return candidate
  }
  return undefined
}

async function readBuiltText(directory: string, path: string): Promise<string> {
  const canonical = await realpath(path)
  const child = relative(directory, canonical)
  const details = await lstat(path)
  if (!child || isAbsolute(child) || child === ".." || child.startsWith(".." + sep) ||
    details.isSymbolicLink() || !details.isFile() || details.size > 8 * 1024 * 1024) {
    throw new Error("构建产生了无法验证的外观文件。")
  }
  return readFile(canonical, "utf8")
}

export function createNativePreviewManager(options: {
  readonly framework: NativeBlogFramework
  readonly nodeExecutable: string
}): PreviewServicePort & {
  dispose(): Promise<void>
  refresh(): Promise<PreviewStatus>
  verifyAppearance(): Promise<void>
} {
  const runner = createSystemBoundedCommandRunner({ commandDeadlineMs: 120_000, nativePreview: true })
  let status: PreviewStatus = { state: "stopped", generation: 0 }
  let workspace: string | undefined
  let server: NativePreviewServer | undefined
  let snapshot: string | undefined
  let controller: AbortController | undefined
  let flight: Promise<PreviewStatus> | undefined
  let stopping: Promise<PreviewStatus> | undefined
  let disposed = false
  let terminationUncertain = false
  let refreshQueued = false
  const listeners = new Set<(next: PreviewStatus) => void>()
  const emit = (next: PreviewStatus) => {
    status = next
    for (const listener of listeners) listener(next)
    return next
  }
  const cleanup = (path: string | undefined) =>
    path ? rm(path, { recursive: true, force: true, maxRetries: 3 }) : Promise.resolve()

  async function build(path: string, signal: AbortSignal): Promise<PreviewStatus> {
    const generation = status.generation + 1
    emit({ state: "building", generation, lastSuccessfulUrl: status.lastSuccessfulUrl })
    let scratch: string | undefined
    try {
      if (terminationUncertain) throw new Error("前一次构建仍可能运行，请重启软件。")
      const hugoExecutable = options.framework === "hugo" ? await findRuntime("hugo") : undefined
      const rubyExecutable = options.framework === "jekyll" ? await findRuntime("ruby") : undefined
      const nodeExecutable = options.framework === "astro"
        ? (await findRuntime("node")) ?? options.nodeExecutable : options.nodeExecutable
      if (options.framework === "hugo" && !hugoExecutable) {
        throw new Error("找不到 Hugo。请将 hugo 可执行文件加入 PATH 或设置 HUGO_PATH。")
      }
      if (options.framework === "jekyll" && !rubyExecutable) {
        throw new Error("找不到 Ruby。请将项目使用的 Ruby 和 Bundler 加入 PATH。")
      }
      if (options.framework === "astro" &&
        !(await lstat(join(path, "node_modules", "astro", "package.json")).catch(() => undefined))?.isFile()) {
        throw new Error("找不到项目的 Astro CLI。请先在 Astro 项目文件夹安装依赖。")
      }
      if (options.framework === "hexo" &&
        !(await lstat(join(path, "node_modules", "hexo-cli", "bin", "hexo")).catch(() => undefined))?.isFile()) {
        throw new Error("找不到项目的 Hexo CLI。请先在 Hexo 项目文件夹安装依赖。")
      }
      scratch = await mkdtemp(join(tmpdir(), "garden-native-preview-"))
      await copyNativePreviewSource(path, join(scratch, "source"), signal)
      server ??= await openNativePreviewServer()
      const result = await buildNativeBlog({
        root: scratch, mode: "preview", baseUrl: server.url,
        hugoExecutable, rubyExecutable, nodeExecutable, runner, signal,
      })
      signal.throwIfAborted()
      await server.setOutput(result.output)
      const obsolete = snapshot
      snapshot = scratch
      scratch = undefined
      await cleanup(obsolete).catch(() => undefined)
      return signal.aborted ? status : emit({
        state: "ready", generation, port: server.port, url: server.url,
        lastSuccessfulUrl: server.url,
      })
    } catch (error) {
      if (error instanceof PublishCommandFailure && error.terminationUncertain) {
        terminationUncertain = true
        scratch = undefined
      }
      if (signal.aborted) return status
      return emit({
        state: "error", generation, lastSuccessfulUrl: status.lastSuccessfulUrl,
        error: {
          code: "PREVIEW_BUILD_FAILED",
          message: error instanceof Error ? error.message : "原生博客预览构建失败。",
        },
      })
    } finally {
      await cleanup(scratch).catch(() => undefined)
    }
  }

  const run = (path: string) => {
    controller = new AbortController()
    const { signal } = controller
    flight = (async () => {
      do {
        refreshQueued = false
        await build(path, signal)
      } while (refreshQueued && !signal.aborted)
      return status
    })().finally(() => { flight = undefined })
    return flight
  }
  const stop = () => {
    if (stopping) return stopping
    controller?.abort()
    stopping = (async () => {
      await flight
      await server?.close()
      server = undefined
      await cleanup(snapshot)
      snapshot = undefined
      return emit({ state: "stopped", generation: status.generation })
    })().finally(() => { stopping = undefined })
    return stopping
  }
  return {
    async start(request) {
      await stopping
      if (disposed) return status
      if (workspace && workspace !== request.workspace) await stop()
      workspace = request.workspace
      return flight ?? (status.state === "ready" ? status : run(workspace))
    },
    refresh() {
      if (disposed || stopping || !workspace || status.state === "stopped") {
        return Promise.resolve(status)
      }
      if (flight) {
        refreshQueued = true
        return flight
      }
      return run(workspace)
    },
    async verifyAppearance() {
      if (!snapshot || !server || status.state !== "ready") throw new Error("外观验证没有可用的构建。")
      const manifest = await lstat(join(workspace!, "garden-publisher-appearance.json"))
        .catch((error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return undefined
          throw error
        })
      // Undoing the first change removes the managed manifest and restores the original theme.
      if (!manifest) return
      const directory = await realpath(join(snapshot, "public"))
      const html = await readBuiltText(directory, join(directory, "index.html"))
      if (/--kgp-native-appearance\s*:\s*1\b/.test(html)) return
      const base = new URL(server.url)
      for (const match of html.matchAll(/<link\b[^>]*\bhref\s*=\s*["']([^"']+\.css)["'][^>]*>/gi)) {
        const url = new URL(match[1]!, base)
        if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) continue
        const path = decodeURIComponent(url.pathname.slice(base.pathname.length))
        const css = await readBuiltText(directory, join(directory, path)).catch(() => "")
        if (/--kgp-native-appearance\s*:\s*1\b/.test(css)) return
      }
      throw new Error("主题构建没有加载管理的外观样式。")
    },
    stop,
    getStatus: () => status,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    async dispose() {
      disposed = true
      await stop()
      listeners.clear()
    },
  }
}
