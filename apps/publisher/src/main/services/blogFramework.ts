import { lstat, readFile, realpath } from "node:fs/promises"
import { isAbsolute, relative, resolve, sep } from "node:path"
import { parse } from "yaml"
import type { BlogFramework, NativeBlogFramework } from "../../shared/appearance"

function pathsEqual(left: string, right: string): boolean {
  return process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right
}

function isInside(root: string, candidate: string): boolean {
  const path = relative(root, candidate)
  return path === "" || (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`))
}

async function canonicalRoot(rootInput: string): Promise<string | undefined> {
  try {
    const root = resolve(rootInput)
    const [details, canonical] = await Promise.all([lstat(root), realpath(root)])
    return details.isDirectory() && !details.isSymbolicLink() && pathsEqual(root, canonical)
      ? canonical
      : undefined
  } catch {
    return undefined
  }
}

async function ordinaryEntry(
  root: string,
  path: string,
  kind: "file" | "directory",
): Promise<boolean> {
  try {
    const segments = path.split("/")
    const absolute = resolve(root, ...segments)
    if (!isInside(root, absolute)) return false
    let current = root
    for (let index = 0; index < segments.length; index += 1) {
      current = resolve(current, segments[index]!)
      const [details, canonical] = await Promise.all([lstat(current), realpath(current)])
      const leaf = index === segments.length - 1
      if (
        details.isSymbolicLink() ||
        !pathsEqual(current, canonical) ||
        !isInside(root, canonical) ||
        (!leaf && !details.isDirectory()) ||
        (leaf && kind === "file" && !details.isFile()) ||
        (leaf && kind === "directory" && !details.isDirectory())
      ) {
        return false
      }
    }
    return true
  } catch {
    return false
  }
}

async function ordinaryFile(root: string, path: string): Promise<boolean> {
  return ordinaryEntry(root, path, "file")
}

async function ordinaryDirectory(root: string, path: string): Promise<boolean> {
  return ordinaryEntry(root, path, "directory")
}

async function readPackage(root: string): Promise<Record<string, unknown> | undefined> {
  if (!(await ordinaryFile(root, "package.json"))) return undefined
  try {
    const parsed: unknown = JSON.parse(await readFile(resolve(root, "package.json"), "utf8"))
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined
  } catch {
    return undefined
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

async function isQuartz(root: string, manifest: Record<string, unknown> | undefined) {
  const scripts = record(manifest?.scripts)
  return (
    manifest?.name === "@jackyzha0/quartz" &&
    scripts?.quartz === "./quartz/bootstrap-cli.mjs" &&
    (await ordinaryFile(root, "quartz/bootstrap-cli.mjs")) &&
    (await ordinaryFile(root, "quartz.config.yaml")) &&
    (await ordinaryFile(root, "quartz/styles/custom.scss"))
  )
}

async function hugoConfig(root: string): Promise<string | undefined> {
  if (!(await ordinaryDirectory(root, "content"))) return undefined
  for (const name of ["hugo.toml", "hugo.yaml", "hugo.yml", "hugo.json"]) {
    if (await ordinaryFile(root, name)) return name
  }
  if (!(await ordinaryFile(root, "config.toml"))) return undefined
  for (const name of ["archetypes", "layouts", "themes"]) {
    if (await ordinaryDirectory(root, name)) return "config.toml"
  }
  return undefined
}

async function isHexo(root: string, manifest: Record<string, unknown> | undefined) {
  const dependencies = {
    ...record(manifest?.dependencies),
    ...record(manifest?.devDependencies),
  }
  return (
    typeof dependencies.hexo === "string" &&
    (await ordinaryFile(root, "_config.yml")) &&
    (await ordinaryDirectory(root, "source"))
  )
}

export type BlogFrameworkInspection =
  | { readonly framework: Exclude<BlogFramework, "unknown">; readonly configPath: string }
  | { readonly framework: "unknown" }

/** Read-only detection. Recognition does not grant permission to execute or write. */
export async function inspectBlogFramework(rootInput: string): Promise<BlogFrameworkInspection> {
  const root = await canonicalRoot(rootInput)
  if (root === undefined) return { framework: "unknown" }
  const manifest = await readPackage(root)
  if (await isQuartz(root, manifest))
    return { framework: "quartz", configPath: "quartz.config.yaml" }
  const hugo = await hugoConfig(root)
  if (hugo) return { framework: "hugo", configPath: hugo }
  if (await isHexo(root, manifest)) return { framework: "hexo", configPath: "_config.yml" }
  const dependencies = { ...record(manifest?.dependencies), ...record(manifest?.devDependencies) }
  if (typeof dependencies.astro === "string" && await ordinaryDirectory(root, "src")) {
    for (const configPath of ["astro.config.mjs", "astro.config.ts", "astro.config.js", "astro.config.cjs"]) {
      if (await ordinaryFile(root, configPath)) return { framework: "astro", configPath }
    }
  }
  if (await ordinaryFile(root, "_config.yml") && await ordinaryFile(root, "Gemfile")) {
    const manifestPath = resolve(root, "Gemfile")
    if ((await lstat(manifestPath)).size <= 128 * 1024 &&
      /^\s*gem\s+["'](?:jekyll|github-pages)["']/m.test(await readFile(manifestPath, "utf8"))) {
      return { framework: "jekyll", configPath: "_config.yml" }
    }
  }
  return { framework: "unknown" }
}

export async function detectBlogFramework(root: string): Promise<BlogFramework> {
  return (await inspectBlogFramework(root)).framework
}

export async function usesStandardNativeArticleDirectory(
  root: string, framework: NativeBlogFramework,
): Promise<boolean> {
  const project = await inspectBlogFramework(root)
  if (project.framework !== framework) return false
  try {
    const path = resolve(root, project.configPath)
    if ((await lstat(path)).size > 512 * 1024) return false
    const config = await readFile(path, "utf8")
    if (framework === "astro") {
      if (/\bsrcDir\s*:/.test(config) || !(await ordinaryDirectory(root, "src/content/blog"))) return false
      for (const collectionPath of ["src/content.config.ts", "src/content.config.js", "src/content.config.mjs", "src/content/config.ts"]) {
        if (!(await ordinaryFile(root, collectionPath))) continue
        const absolute = resolve(root, collectionPath)
        if ((await lstat(absolute)).size > 128 * 1024) return false
        const collection = await readFile(absolute, "utf8")
        return /\bbase\s*:\s*['"](?:\.\/)?src\/content\/blog\/?['"]/.test(collection) ||
          (collectionPath === "src/content/config.ts" && /\bcollections\s*=\s*\{\s*blog\b/.test(collection))
      }
      return false
    }
    if (framework === "hugo" && await ordinaryDirectory(root, "config")) return false
    if (project.configPath.endsWith(".toml")) {
      const top = config.split(/^\s*\[/m, 1)[0] ?? ""
      const contentDir = /^\s*contentDir\s*=\s*([^\r\n#]+)/im.exec(top)?.[1]?.trim()
      return (!contentDir || /^["']content["']$/.test(contentDir)) &&
        !/^\s*(?:\[\[?\s*module\.mounts\b|\[\s*languages\.[^\]]+\]|["']?module\.mounts["']?\s*=)/im.test(config)
    }
    const value = record(parse(config, { maxAliasCount: 10 }))
    if (framework === "jekyll") {
      return (!value?.source || value.source === ".") &&
        (!value?.collections_dir || value.collections_dir === ".")
    }
    if (!value) return false
    if (framework === "hexo") return value.source_dir === undefined || value.source_dir === "source"
    const normalized = Object.fromEntries(Object.entries(value).map(([key, item]) => [key.toLowerCase(), item]))
    return (normalized.contentdir === undefined || normalized.contentdir === "content") &&
      normalized.languages === undefined &&
      !record(normalized.module)?.mounts
  } catch {
    return false
  }
}
