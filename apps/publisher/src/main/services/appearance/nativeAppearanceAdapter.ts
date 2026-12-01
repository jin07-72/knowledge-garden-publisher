import { createHash } from "node:crypto"
import { lstat, mkdir, readFile, realpath } from "node:fs/promises"
import { join, resolve } from "node:path"
import { parse } from "yaml"
import {
  DEFAULT_APPEARANCE,
  normalizeAppearanceSettings,
  type AppearanceSettings,
  type NativeBlogFramework,
} from "../../../shared/appearance"
import type { AppError, AppearanceSnapshot } from "../../../shared/contracts"
import { appearanceSettingsSchema } from "../../../shared/ipcSchemas"
import { inspectBlogFramework, type BlogFrameworkInspection } from "../blogFramework"
import type { AppearanceAdapter, AppearancePlan } from "./appearanceAdapter"
import { hugoStarterStylesheet, minimaStylePrefix, nativeAppearanceFiles, nativeAppearanceFrameworks, type NativeAppearanceTheme } from "./nativeAppearanceFiles"

const manifestPath = "garden-publisher-appearance.json"
const maxFileSize = 256 * 1024
const astroStylesStart = "\n/* Knowledge Garden Publisher styles begin */\n"
const astroStylesEnd = "/* Knowledge Garden Publisher styles end */\n"

function appearanceError(code: AppError["code"], message: string): AppError {
  return { code, message } as AppError
}

function digest(bytes: Buffer | string): string {
  return createHash("sha256").update(bytes).digest("hex")
}

async function readOptional(root: string, relative: string): Promise<Buffer | undefined> {
  let path = root
  const segments = relative.split("/")
  for (const [index, segment] of segments.entries()) {
    path = join(path, segment)
    const details = await lstat(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined
      throw error
    })
    if (!details) return undefined
    const last = index === segments.length - 1
    if (
      details.isSymbolicLink() ||
      (last ? !details.isFile() || details.size > maxFileSize : !details.isDirectory())
    ) {
      throw appearanceError(
        "APPEARANCE_CONFLICT",
        "An appearance path is not an ordinary site file.",
      )
    }
  }
  const bytes = await readFile(path)
  if (bytes.byteLength > maxFileSize) {
    throw appearanceError("APPEARANCE_CONFLICT", "An appearance file is too large.")
  }
  return bytes
}

export async function detectNativeAppearanceTheme(
  root: string, project: BlogFrameworkInspection,
): Promise<NativeAppearanceTheme | undefined> {
  if (project.framework === "unknown" || project.framework === "quartz") return undefined
  try {
    if (project.framework === "astro") {
      const head = (await readOptional(root, "src/components/BaseHead.astro"))?.toString("utf8")
      const css = await readOptional(root, "src/styles/global.css")
      const post = (await readOptional(root, "src/layouts/BlogPost.astro"))?.toString("utf8")
      return head && css && post && /import\s*['"]\.\.\/styles\/global\.css['"]/.test(head) &&
        /class=["']prose["']/.test(post) ? "astro-blog" : undefined
    }
    const config = (await readOptional(root, project.configPath))?.toString("utf8") ?? ""
    const theme: unknown = project.configPath.endsWith(".toml")
      ? /^theme\s*=\s*["']([^"']+)["']/m.exec(config.split(/^\s*\[/m, 1)[0] ?? "")?.[1]
      : parse(config, { maxAliasCount: 10 })?.theme
    if (project.framework === "hugo" && typeof theme === "string" &&
      theme.toLowerCase() === "papermod" && await readOptional(root, `themes/${theme}/theme.toml`)) {
      return "papermod"
    }
    if (project.framework === "hugo" && !theme) {
      const head = (await readOptional(root, "layouts/partials/publisher-head.html"))?.toString("utf8")
      const page = (await readOptional(root, "layouts/_default/single.html"))?.toString("utf8")
      if (head?.includes(`"${hugoStarterStylesheet}" | relURL`) &&
        page?.includes('partial "publisher-head.html" .') && page.includes('class="post-content"')) {
        return "hugo-starter"
      }
    }
    if (project.framework === "hexo" && theme === "landscape" &&
      (await readOptional(root, "themes/landscape/layout/layout.ejs") ||
       await readOptional(root, "node_modules/hexo-theme-landscape/layout/layout.ejs"))) {
      return "landscape"
    }
    if (project.framework === "jekyll" && theme === "minima") {
      const lock = (await readOptional(root, "Gemfile.lock"))?.toString("utf8")
      // Minima 2 uses assets/main.scss and the minima Sass import.
      if (lock && /^ {4}minima \(2\.[^)]+\)$/m.test(lock)) return "minima"
    }
  } catch {
    // Unrecognized or redirected theme configuration remains read-only.
  }
  return undefined
}

/** Plans writes only after the caller has verified this site's theme extension point. */
export class NativeAppearanceAdapter implements AppearanceAdapter {
  readonly framework: NativeBlogFramework
  readonly #root: string

  constructor(
    root: string,
    readonly theme: NativeAppearanceTheme,
    private readonly requireThemeMatch = false,
  ) {
    this.#root = resolve(root)
    this.framework = nativeAppearanceFrameworks[theme]
  }

  previewCss(settings: AppearanceSettings): string {
    if (settings.background.kind === "image") {
      throw appearanceError("APPEARANCE_INVALID", "当前主题的背景支持纯色和渐变。")
    }
    const stylesheet = nativeAppearanceFiles(this.theme, settings)[0]?.text ?? ""
    return this.theme === "minima" ? stylesheet.slice(minimaStylePrefix.length) : stylesheet
  }

  async prepareDirectories(): Promise<void> {
    const directories: Readonly<Record<NativeAppearanceTheme, readonly string[]>> = {
      papermod: ["assets", "assets/css", "assets/css/extended"],
      "hugo-starter": ["static", "static/css"],
      landscape: ["source/css", "scripts"], minima: ["assets"], "astro-blog": [],
    }
    for (const directory of directories[this.theme]) {
      const absolute = join(this.#root, directory)
      await mkdir(absolute).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "EEXIST") throw error
      })
      const details = await lstat(absolute)
      const canonical = await realpath(absolute)
      const matches = process.platform === "win32"
        ? canonical.toLowerCase() === absolute.toLowerCase() : canonical === absolute
      if (!details.isDirectory() || details.isSymbolicLink() || !matches) {
        throw appearanceError("APPEARANCE_CONFLICT", "主题外观目录包含文件或重定向路径。")
      }
    }
  }

  async #capture() {
    const project = await inspectBlogFramework(this.#root)
    if (project.framework !== this.framework ||
      (this.requireThemeMatch && await detectNativeAppearanceTheme(this.#root, project) !== this.theme)) {
      throw appearanceError("APPEARANCE_UNSUPPORTED", "The native blog is no longer recognized.")
    }
    const manifest = await readOptional(this.#root, manifestPath)
    let settings: AppearanceSettings = DEFAULT_APPEARANCE
    if (manifest) {
      try {
        const parsed = JSON.parse(manifest.toString("utf8"))
        if (parsed.theme !== this.theme) throw new Error("The managed theme does not match.")
        settings = appearanceSettingsSchema.parse(parsed.settings)
      } catch {
        throw appearanceError(
          "APPEARANCE_CONFLICT",
          "The managed native appearance manifest is invalid.",
        )
      }
    }
    const managed = nativeAppearanceFiles(this.theme, settings)
    const current = new Map<string, Buffer | undefined>()
    current.set(manifestPath, manifest)
    for (const file of managed) current.set(file.path, await readOptional(this.#root, file.path))
    const config = await readOptional(this.#root, project.configPath)
    if (!config) throw appearanceError("APPEARANCE_CHANGED", "The blog configuration disappeared.")
    const baselineHash = digest(
      JSON.stringify([
        this.theme,
        project.configPath,
        digest(config),
        [...current].map(([path, bytes]) => [path, bytes ? digest(bytes) : null]),
      ]),
    )
    return { settings, manifest, current, managed, baselineHash }
  }

  async read(): Promise<AppearanceSnapshot> {
    const { settings, baselineHash } = await this.#capture()
    return { framework: this.framework, supported: true, settings, baselineHash, canUndo: false }
  }

  async plan(input: AppearanceSettings, baselineHash: string): Promise<AppearancePlan> {
    const current = await this.#capture()
    if (current.baselineHash !== baselineHash) {
      throw appearanceError(
        "APPEARANCE_CHANGED",
        "Native appearance files changed after they were read.",
      )
    }
    for (const file of current.managed) {
      const existing = current.current.get(file.path)
      if (this.theme === "astro-blog" && existing) {
        const original = existing.toString("utf8")
        const marker = original.indexOf(astroStylesStart)
        const suffix = astroStylesStart + file.text + astroStylesEnd
        if (Buffer.from(original, "utf8").equals(existing) &&
          (current.manifest ? marker >= 0 && original.slice(marker) === suffix
            : marker < 0 && !original.includes(astroStylesEnd))) continue
      }
      if (existing && (!current.manifest || !existing.equals(Buffer.from(file.text)))) {
        throw appearanceError(
          "APPEARANCE_CONFLICT",
          "A native theme stylesheet or hook belongs to another editor.",
        )
      }
    }
    const parsed = appearanceSettingsSchema.safeParse(input)
    if (!parsed.success || parsed.data.background.kind === "image") {
      throw appearanceError("APPEARANCE_INVALID", "The native theme settings are not supported.")
    }
    const settings = normalizeAppearanceSettings(parsed.data)
    const files = [
      { path: manifestPath, text: JSON.stringify({ theme: this.theme, settings }, null, 2) + "\n" },
      ...nativeAppearanceFiles(this.theme, settings),
    ]
    return {
      baselineHash,
      settings,
      writes: files.map(({ path, text }) => {
        const before = current.current.get(path)
        let next = text
        if (this.theme === "astro-blog" && path !== manifestPath && before) {
          const original = before.toString("utf8")
          const marker = original.indexOf(astroStylesStart)
          next = (marker < 0 ? original : original.slice(0, marker)) + astroStylesStart + text + astroStylesEnd
        }
        return { path, bytes: Buffer.from(next), expectedHash: before ? digest(before) : null }
      }),
      deletes: [],
    }
  }
}
