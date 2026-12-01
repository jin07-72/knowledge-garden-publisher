import { parse } from "yaml"
import type { NativeBlogFramework } from "../../shared/appearance"

type NativeArticleKind = "hugo-content" | "hexo-post" | "hexo-draft" | "jekyll-post" | "jekyll-draft" | "astro-post"

export interface NativeArticlePath {
  readonly path: string
  readonly kind: NativeArticleKind
}

/** Classifies logical paths only. The file service must separately reject linked ancestors. */
export function classifyNativeArticle(
  framework: NativeBlogFramework,
  path: string,
): NativeArticlePath | undefined {
  const parts = path.split("/")
  if (
    path.length > 1024 ||
    parts.some(
      (part) =>
        !part ||
        part.startsWith(".") ||
        /[\\:*?"<>|\u0000-\u001f\u007f]/.test(part) ||
        /[. ]$/.test(part) ||
        /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part),
    )
  )
    return undefined
  const name = parts.at(-1) ?? ""
  if (framework === "astro") {
    return parts.length >= 4 && path.startsWith("src/content/blog/") && /\.mdx?$/i.test(name)
      ? { path, kind: "astro-post" } : undefined
  }
  if (framework === "jekyll") {
    if (parts.length < 2 || !/\.(?:md|markdown)$/i.test(name)) return undefined
    if (parts[0] === "_drafts") return { path, kind: "jekyll-draft" }
    if (parts[0] === "_posts" && /^\d{4}-\d{2}-\d{2}-.+\.(?:md|markdown)$/i.test(name)) {
      return { path, kind: "jekyll-post" }
    }
    return undefined
  }
  if (!/\.md$/i.test(name)) return undefined
  if (framework === "hugo") {
    return parts[0] === "content" && parts.length >= 2 ? { path, kind: "hugo-content" } : undefined
  }
  if (parts[0] !== "source" || parts.length < 3) return undefined
  if (parts[1] === "_posts") return { path, kind: "hexo-post" }
  if (parts[1] === "_drafts") return { path, kind: "hexo-draft" }
  return undefined
}

type FrontMatterFormat = "none" | "yaml" | "toml" | "json"
export interface NativeArticleParts {
  readonly format: FrontMatterFormat
  readonly prefix: string
  readonly body: string
  readonly eol: "\n" | "\r\n"
  readonly hexoMetadata?: Record<string, unknown>
}

function splitHexoArticle(markdown: string, first: number, eol: NativeArticleParts["eol"]): NativeArticleParts {
  const source = markdown.slice(first)
  const opening = /^(-{3,}|;{3,})\r?\n/.exec(source)
  const offset = opening?.[0].length ?? 0
  const closing = /^(?:-{3,}|;{3,})(?:\r?\n|$)/gm
  closing.lastIndex = offset
  let match: RegExpExecArray | null
  do {
    match = closing.exec(source)
  } while (match && (match.index <= offset ||
    (opening && match[0].trim() !== opening[1])))
  const marker = match?.[0].trim()
  if (match && marker) {
    const metadata = source.slice(offset, match.index)
    const format = marker.startsWith(";") ? "json" : "yaml"
    let value: unknown
    try {
      value = format === "json" ? JSON.parse("{" + metadata + "}") : parse(metadata, { maxAliasCount: 10 })
    } catch {
      if (opening || format === "json" || /^\s*[\w-]+\s*:/m.test(metadata)) {
        throw new Error("Invalid Hexo front matter.")
      }
    }
    if (value && typeof value === "object" && !Array.isArray(value)) {
      const end = first + match.index + match[0].length
      return { format, prefix: markdown.slice(0, end), body: markdown.slice(end), eol,
        hexoMetadata: value as Record<string, unknown> }
    }
  }
  if (opening && !match) throw new Error("Unterminated delimited front matter.")
  return { format: "none", prefix: markdown.slice(0, first), body: source, eol }
}

function jsonHeaderEnd(markdown: string, start: number): number {
  let depth = 0
  let quoted = false
  let escaped = false
  for (let i = start; i < markdown.length; i++) {
    const ch = markdown[i]
    if (quoted) {
      if (escaped) escaped = false
      else if (ch === "\\") escaped = true
      else if (ch === '"') quoted = false
    } else if (ch === '"') quoted = true
    else if (ch === "{") depth++
    else if (ch === "}" && --depth === 0) {
      const end = i + 1
      try {
        JSON.parse(markdown.slice(start, end))
      } catch {
        throw new Error("Invalid JSON front matter.")
      }
      return end + (/^[ \t]*(?:\r?\n|$)/.exec(markdown.slice(end))?.[0].length ?? 0)
    }
  }
  throw new Error("Unterminated JSON front matter.")
}

export function splitNativeArticle(
  framework: NativeBlogFramework,
  markdown: string,
): NativeArticleParts {
  const first = markdown.startsWith("\uFEFF") ? 1 : 0
  const eol = /\r?\n/.exec(markdown)?.[0] === "\r\n" ? "\r\n" : "\n"
  if (framework === "hexo") return splitHexoArticle(markdown, first, eol)
  const opening = /^(---|\+\+\+)[ \t]*\r?\n/.exec(markdown.slice(first))
  let end = first
  let format: FrontMatterFormat = "none"
  if (opening && (opening[1] === "---" || framework === "hugo")) {
    const start = first + opening[0].length
    const closing =
      opening[1] === "---" ? /^(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/m : /^\+\+\+[ \t]*(?:\r?\n|$)/m
    const match = closing.exec(markdown.slice(start))
    if (!match) throw new Error("Unterminated delimited front matter.")
    format = opening[1] === "---" ? "yaml" : "toml"
    end = start + match.index + match[0].length
  } else if (framework === "hugo" && markdown[first] === "{") {
    format = "json"
    end = jsonHeaderEnd(markdown, first)
  }
  return { format, prefix: markdown.slice(0, end), body: markdown.slice(end), eol }
}

export function replaceNativeArticleBody(
  framework: NativeBlogFramework,
  markdown: string,
  body: string,
): string {
  const original = splitNativeArticle(framework, markdown)
  const separator =
    body && original.format !== "none" && !original.prefix.endsWith("\n") ? original.eol : ""
  return original.prefix + separator + body.replace(/\r\n|\r|\n/g, original.eol)
}
