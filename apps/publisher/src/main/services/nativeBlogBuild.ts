import { randomUUID } from "node:crypto"
import { lstat, mkdir, readFile, realpath, writeFile } from "node:fs/promises"
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path"
import type { CommandRequest, CommandRunner } from "../lib/commandRunner"
import { inspectBlogFramework } from "./blogFramework"
import { isNativeBlogFramework, nativeBlogFrameworkNames, type NativeBlogFramework } from "../../shared/appearance"

type NativeBuildMode =
  | { readonly mode: "preview"; readonly baseUrl: string }
  | { readonly mode: "public"; readonly baseUrl?: never }

export type NativeBlogBuildRequest = NativeBuildMode & {
  /** An app-owned scratch root containing a disposable copy in source/. */
  readonly root: string
  readonly hugoExecutable?: string
  readonly nodeExecutable?: string
  readonly rubyExecutable?: string
  readonly runner: CommandRunner
  readonly signal?: AbortSignal
}

export interface NativeBlogBuild {
  readonly framework: NativeBlogFramework
  readonly output: string
}

async function ordinaryFile(path: string): Promise<boolean> {
  const details = await lstat(path).catch(() => undefined)
  return details?.isFile() === true && !details.isSymbolicLink()
}

async function requireRuntime(path: string | undefined, name: string): Promise<string> {
  if (!path || !isAbsolute(path) || !(await ordinaryFile(path))) {
    throw new Error(`${name} is not available for this project.`)
  }
  return path
}

function previewBase(raw: string): URL {
  const url = new URL(raw)
  if (
    url.protocol !== "http:" ||
    url.hostname !== "127.0.0.1" ||
    !url.port ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !url.pathname.endsWith("/")
  ) {
    throw new Error("Native preview requires a loopback URL with a trailing slash.")
  }
  return url
}

/**
 * Builds a disposable source snapshot. The caller owns snapshot creation, output
 * verification for publication, and cleanup after the bounded runner has stopped.
 */
export async function buildNativeBlog(request: NativeBlogBuildRequest): Promise<NativeBlogBuild> {
  request.signal?.throwIfAborted()
  const root = await realpath(resolve(request.root))
  const source = join(root, "source")
  const output = join(root, "public")
  const detected = await inspectBlogFramework(source)
  const { framework } = detected
  if (detected.framework === "unknown" || !isNativeBlogFramework(framework)) {
    throw new Error("无法识别此博客的构建方式。")
  }
  const preview = request.mode === "preview" ? previewBase(request.baseUrl) : undefined
  let command: CommandRequest
  if (framework === "hugo") {
    const executable = await requireRuntime(request.hugoExecutable, "Hugo")
    command = {
      executable,
      args: [
        "build",
        "--config",
        detected.configPath,
        "--destination",
        output,
        "--cacheDir",
        join(root, "cache"),
        "--noBuildLock",
        `--buildDrafts=${Boolean(preview)}`,
        ...(preview ? ["--baseURL", preview.href] : []),
      ],
      cwd: source,
      signal: request.signal,
    }
  } else if (framework === "hexo") {
    const executable = await requireRuntime(request.nodeExecutable, "Node.js")
    const cli = await requireRuntime(
      join(source, "node_modules", "hexo-cli", "bin", "hexo"),
      "Local Hexo CLI",
    )
    const overlayName = `publisher-build-${randomUUID()}.json`
    await writeFile(
      join(source, overlayName),
      JSON.stringify({
        public_dir: "../public",
        render_drafts: Boolean(preview),
        ...(preview ? { url: preview.href, root: preview.pathname } : {}),
      }),
      { flag: "wx" },
    )
    command = {
      executable,
      args: [cli, "generate", "--config", `${detected.configPath},${overlayName}`],
      cwd: source,
      signal: request.signal,
    }
  } else if (framework === "jekyll") {
    const executable = await requireRuntime(request.rubyExecutable, "Ruby")
    const overlay = `_publisher-preview-${randomUUID()}.yml`
    await writeFile(join(source, overlay), JSON.stringify({
      show_drafts: Boolean(preview),
      ...(preview ? { url: preview.origin, baseurl: preview.pathname.slice(0, -1) } : {}),
    }), { flag: "wx" })
    command = {
      executable,
      args: ["-S", "bundle", "exec", "jekyll", "build", "--destination", output,
        "--config", `${detected.configPath},${overlay}`],
      cwd: source,
      signal: request.signal,
      env: {
        PATH: dirname(executable) + delimiter + (process.env.PATH ?? ""),
        GEM_HOME: process.env.GEM_HOME,
        GEM_PATH: process.env.GEM_PATH,
        GEM_SPEC_CACHE: process.env.GEM_SPEC_CACHE,
        BUNDLE_USER_HOME: process.env.BUNDLE_USER_HOME,
        BUNDLE_PATH: process.env.BUNDLE_PATH,
      },
    }
  } else {
    const executable = await requireRuntime(request.nodeExecutable, "Node.js")
    const packageRoot = join(source, "node_modules", "astro")
    const packageFile = await requireRuntime(join(packageRoot, "package.json"), "Local Astro CLI")
    const entry: unknown = JSON.parse(await readFile(packageFile, "utf8")).bin?.astro
    if (typeof entry !== "string" || !/^(?:\.\/)?(?:[\w-]+\/)*[\w.-]+\.(?:mjs|cjs|js)$/.test(entry)) {
      throw new Error("无法识别项目的 Astro CLI 入口。")
    }
    const cli = await requireRuntime(join(packageRoot, entry), "Local Astro CLI")
    command = {
      executable,
      args: [cli, "build", "--config", detected.configPath, "--outDir", output,
        ...(preview ? ["--site", preview.origin, "--base", preview.pathname] : [])],
      cwd: source,
      signal: request.signal,
      env: { ASTRO_TELEMETRY_DISABLED: "1" },
    }
  }
  try {
    await mkdir(output)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
    throw new Error("Native build destination already exists.", { cause: error })
  }
  const result = await request.runner.run(command)
  request.signal?.throwIfAborted()
  if (result.exitCode !== 0) {
    const diagnostic = (result.stderr.trim() || result.stdout.trim())
      .replace(/\u001b\[[0-9;]*m/g, "").split(/\r?\n/).find((line) => line.trim())?.slice(0, 350)
    throw new Error(
      `${nativeBlogFrameworkNames[framework]} 构建失败（退出码 ${result.exitCode}）。${diagnostic ?? ""}`,
    )
  }
  if (!(await ordinaryFile(join(output, "index.html")))) {
    throw new Error("Native build did not generate index.html.")
  }
  return { framework, output }
}
