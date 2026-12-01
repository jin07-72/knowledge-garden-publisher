import { createHash, randomUUID } from "node:crypto"
import { link, lstat, mkdir, open, readdir, realpath, rename, unlink } from "node:fs/promises"
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path"
import { TextDecoder } from "node:util"
import { parse, stringify } from "yaml"
import { supportsNativeArticleManagement, type NativeBlogFramework } from "../../shared/appearance"
import type { AppError, NoteCreateRequest, NoteDocument, NoteSaveRequest, NoteSummary, NoteTrashReceipt, NoteWriteReceipt, TrashAdapter } from "../../shared/contracts"
import { classifyNativeArticle, replaceNativeArticleBody, splitNativeArticle } from "./nativeArticleSource"
import { usesStandardNativeArticleDirectory } from "./blogFramework"

const maxBytes = 16 * 1024 * 1024
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex")

function failure(code: AppError["code"], message: string, path: string): AppError {
  return { code, message, path } as AppError
}

function samePath(left: string, right: string) {
  return process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right
}

function articleMetadata(parts: ReturnType<typeof splitNativeArticle>): Record<string, unknown> {
  if (parts.hexoMetadata) return parts.hexoMetadata
  const header = parts.prefix.replace(/^\uFEFF/, "").trim()
  try {
    if (parts.format === "toml") {
      const top = header.split(/\r?\n\s*\[/, 1)[0] ?? ""
      const read = (name: string) => new RegExp("^" + name + "\\s*=\\s*([^\\r\\n]+)", "m")
        .exec(top)?.[1]?.trim().replace(/^["'](.*)["']$/, "$1")
      return { title: read("title"), date: read("date"), draft: /^true(?:\s|$)/.test(read("draft") ?? "") }
    }
    const value: unknown = parts.format === "yaml"
      ? parse(header.split(/\r?\n/).slice(1, -1).join("\n"), { maxAliasCount: 10 })
      : parts.format === "json" ? JSON.parse(header) : undefined
    return value && typeof value === "object" && !Array.isArray(value)
      ? value as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

const nativeRoots: Readonly<Record<NativeBlogFramework, readonly string[]>> = {
  hugo: ["content"],
  hexo: ["source/_posts", "source/_drafts"],
  jekyll: ["_posts", "_drafts"],
  astro: ["src/content/blog"],
}

export function createNativeArticles(root: string, framework: NativeBlogFramework) {
  const saving = new Set<string>()
  const roots = nativeRoots[framework]
  async function checkLayout() {
    if (!(await usesStandardNativeArticleDirectory(root, framework))) {
      throw failure("SERVICE_UNAVAILABLE", "此项目配置了自定义内容目录或挂载。目前可使用全站预览，正文编辑支持标准目录。", ".")
    }
  }

  async function capture(path: string) {
    const article = classifyNativeArticle(framework, path)
    if (!article || path.length > 512 || !(await realpath(root).then((value) =>
      samePath(value, root), () => false))) {
      throw failure("NOTE_FILE_UNSAFE_PATH", "笔记路径不属于当前博客。", path)
    }
    const parts = path.split("/")
    let target = root
    for (const [index, part] of parts.entries()) {
      target = join(target, part)
      const entry = await lstat(target).catch(() => undefined)
      if (!entry || entry.isSymbolicLink() ||
        (index + 1 === parts.length ? !entry.isFile() : !entry.isDirectory())) {
        throw failure("NOTE_FILE_UNSAFE_PATH", "笔记文件不可用或路径包含链接。", path)
      }
    }
    if (!samePath(await realpath(target), target)) {
      throw failure("NOTE_FILE_UNSAFE_PATH", "笔记路径已改变。", path)
    }
    const handle = await open(target, "r")
    try {
      const before = await handle.stat()
      if (!before.isFile() || before.size > maxBytes) throw new Error("Invalid article size.")
      const buffer = Buffer.alloc(before.size + 1)
      let bytesRead = 0
      while (bytesRead < buffer.length) {
        const result = await handle.read(buffer, bytesRead, buffer.length - bytesRead, bytesRead)
        if (!result.bytesRead) break
        bytesRead += result.bytesRead
      }
      const after = await handle.stat()
      const current = await lstat(target)
      if (bytesRead !== before.size || before.mtimeMs !== after.mtimeMs ||
        current.isSymbolicLink() || current.ino !== after.ino || current.dev !== after.dev ||
        !samePath(await realpath(target), target)) {
        throw failure("EXTERNAL_EDIT", "笔记在读取时发生了变化。", path)
      }
      const bytes = buffer.subarray(0, bytesRead)
      const markdown = utf8.decode(bytes)
      return { article, target, markdown, parts: splitNativeArticle(framework, markdown),
        mtimeMs: after.mtimeMs, mode: after.mode, contentHash: digest(bytes) }
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "EXTERNAL_EDIT") throw error
      throw failure("NOTE_FILE_INVALID", "无法读取 Markdown 或识别文件头。", path)
    } finally {
      await handle.close()
    }
  }

  async function read(path: string): Promise<NoteDocument> {
    await checkLayout()
    const { parts, mtimeMs, contentHash } = await capture(path)
    return { path, markdown: parts.body, mtimeMs, contentHash }
  }

  async function list(): Promise<readonly NoteSummary[]> {
    await checkLayout()
    const articles: NoteSummary[] = []
    async function visit(directory: string): Promise<void> {
      const absolute = resolve(root, directory)
      const childPath = relative(root, absolute)
      if (!childPath || isAbsolute(childPath) || childPath.startsWith(".." + sep)) return
      const entries = await lstat(absolute).catch(() => undefined)
      if (!entries?.isDirectory() || entries.isSymbolicLink() ||
        !samePath(await realpath(absolute), absolute)) return
      for (const entry of await readdir(absolute, { withFileTypes: true })) {
        if (entry.name.startsWith(".")) continue
        const path = directory + "/" + entry.name
        if (path.length > 512) continue
        if (entry.isDirectory()) await visit(path)
        else if (entry.isFile() && classifyNativeArticle(framework, path)) {
          const note = await capture(path).catch(() => undefined)
          if (!note) continue
          const metadata = articleMetadata(note.parts)
          const name = basename(path).replace(/\.(?:mdx?|markdown)$/i, "")
          const updatedAt = new Date(note.mtimeMs).toISOString()
          const authorDate = metadata.date ?? metadata.pubDate
          const date = typeof authorDate === "string" && /^\d{4}-\d{2}-\d{2}/.test(authorDate)
            ? authorDate.slice(0, 10) : updatedAt.slice(0, 10)
          const tags = (Array.isArray(metadata.tags) ? metadata.tags : [metadata.tags])
            .filter((tag): tag is string => typeof tag === "string" && Boolean(tag.trim()))
            .slice(0, 100).map((tag) => tag.trim().slice(0, 128))
          articles.push({
            path, slug: /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) && name.length <= 128
              ? name : "article-" + digest(Buffer.from(path)).slice(0, 16),
            date, updatedAt, domain: "articles",
            title: (typeof metadata.title === "string" && metadata.title.trim() || name).slice(0, 256),
            description: (typeof metadata.description === "string" && metadata.description.trim() || "无").slice(0, 2000),
            tags: tags.length ? tags : ["无"],
            visibility: note.article.kind === "hexo-draft" || note.article.kind === "jekyll-draft" ||
              metadata.draft === true || metadata.published === false ? "private" : "public",
          })
        }
      }
    }
    for (const directory of roots) await visit(directory)
    return articles.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
  }

  async function save(request: NoteSaveRequest): Promise<NoteWriteReceipt> {
    await checkLayout()
    const { path, expectedMtimeMs, expectedContentHash } = request
    const key = process.platform === "win32" ? path.toLowerCase() : path
    if (saving.has(key)) throw failure("NOTE_FILE_LOCKED", "正在保存这篇笔记。", path)
    saving.add(key)
    let temporary: string | undefined
    try {
      const current = await capture(path)
      const checkRevision = (note: typeof current) => {
        if (note.mtimeMs !== expectedMtimeMs || note.contentHash !== expectedContentHash) {
          throw failure("EXTERNAL_EDIT", "笔记已在外部修改，请重新加载。", path)
        }
      }
      checkRevision(current)
      const bytes = Buffer.from(replaceNativeArticleBody(framework, current.markdown, request.markdown))
      if (bytes.length > maxBytes) throw failure("INVALID_INPUT", "笔记超过大小限制。", path)
      const contentHash = digest(bytes)
      const editorContentHash = digest(Buffer.from(request.markdown, "utf8"))
      if (contentHash === current.contentHash) {
        return { path, mtimeMs: current.mtimeMs, updatedAt: new Date(current.mtimeMs).toISOString(),
          contentHash, editorContentHash }
      }
      temporary = join(dirname(current.target), ".publisher-" + randomUUID() + ".tmp")
      const file = await open(temporary, "wx", current.mode & 0o777)
      try {
        await file.writeFile(bytes)
        await file.sync()
      } finally {
        await file.close()
      }
      checkRevision(await capture(path))
      await rename(temporary, current.target)
      temporary = undefined
      const { mtimeMs } = await lstat(current.target)
      return { path, mtimeMs, updatedAt: new Date(mtimeMs).toISOString(), contentHash, editorContentHash }
    } finally {
      if (temporary) await unlink(temporary).catch(() => undefined)
      saving.delete(key)
    }
  }

  async function create(request: NoteCreateRequest): Promise<NoteWriteReceipt> {
    await checkLayout()
    if (!supportsNativeArticleManagement(framework) ||
      (framework === "astro" && request.visibility === "private") ||
      !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(request.slug)) {
      throw failure("INVALID_INPUT", "当前博客不支持此新建方式。", ".")
    }
    const date = new Date(request.date + "T00:00:00Z")
    if (!Number.isFinite(date.valueOf()) || date.toISOString().slice(0, 10) !== request.date) {
      throw failure("INVALID_INPUT", "请选择有效的文章日期。", ".")
    }
    const path = framework === "astro" ? `src/content/blog/${request.slug}.md`
      : request.visibility === "private" ? `_drafts/${request.slug}.md`
        : `_posts/${request.date}-${request.slug}.md`
    const target = join(root, path)
    const directory = dirname(target)
    if (!classifyNativeArticle(framework, path) || !samePath(await realpath(root), root)) {
      throw failure("NOTE_FILE_UNSAFE_PATH", "无效的文章保存路径。", path)
    }
    if (framework === "jekyll") {
      await mkdir(directory).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "EEXIST") throw error
      })
    }
    const parent = await lstat(directory)
    if (!parent.isDirectory() || parent.isSymbolicLink() || !samePath(await realpath(directory), directory)) {
      throw failure("NOTE_FILE_UNSAFE_PATH", "文章文件夹包含重定向路径。", path)
    }
    const metadata = {
      title: request.title, description: request.description,
      ...(framework === "astro" ? { pubDate: request.date } : { layout: "post", date: request.date }),
      tags: request.tags,
    }
    const bytes = Buffer.from("---\n" + stringify(metadata) + "---\n" + (request.body ?? ""), "utf8")
    if (bytes.length > maxBytes) throw failure("INVALID_INPUT", "笔记超过大小限制。", path)
    const temporary = join(directory, ".publisher-" + randomUUID() + ".tmp")
    const file = await open(temporary, "wx", 0o644)
    try {
      try {
        await file.writeFile(bytes)
        await file.sync()
      } finally {
        await file.close()
      }
      await link(temporary, target)
      const { mtimeMs } = await lstat(target)
      return { path, mtimeMs, updatedAt: new Date(mtimeMs).toISOString(), contentHash: digest(bytes) }
    } catch (error) {
      const exists = (error as NodeJS.ErrnoException).code === "EEXIST"
      throw failure("NOTE_FILE_WRITE_FAILED", exists ? "该文件名已被使用。" : "无法新建文章。", path)
    } finally {
      await unlink(temporary).catch(() => undefined)
    }
  }

  async function trash(path: string, adapter: TrashAdapter, recoveryDirectory?: string): Promise<NoteTrashReceipt> {
    if (!supportsNativeArticleManagement(framework)) {
      throw failure("SERVICE_UNAVAILABLE", "当前博客不支持移入回收站。", path)
    }
    const key = process.platform === "win32" ? path.toLowerCase() : path
    if (saving.has(key)) throw failure("NOTE_FILE_LOCKED", "正在写入这篇文章。", path)
    saving.add(key)
    try {
      await checkLayout()
      const note = await capture(path)
      try {
        await adapter.trashItem(note.target)
        return { path, historyWarning: false, attachmentCleanup: { status: "not-found" } }
      } catch {
        if (!recoveryDirectory) {
          throw failure("NOTE_FILE_WRITE_FAILED", "系统回收站暂不可用。", path)
        }
      }
      const destination = resolve(recoveryDirectory)
      const child = relative(root, destination)
      if (!child || (child !== ".." && !child.startsWith(".." + sep) && !isAbsolute(child))) {
        throw failure("NOTE_FILE_UNSAFE_PATH", "恢复目录必须位于博客目录之外。", path)
      }
      await mkdir(destination, { recursive: true, mode: 0o700 })
      const parent = await lstat(destination)
      if (parent.isSymbolicLink() || !parent.isDirectory() || !samePath(destination, await realpath(destination))) {
        throw failure("NOTE_FILE_UNSAFE_PATH", "本地恢复目录不可用。", path)
      }
      const folder = join(destination, randomUUID())
      await mkdir(folder, { mode: 0o700 })
      const recoveryPath = join(folder, basename(path))
      const writeBackup = async (name: string, bytes: Buffer | string) => {
        const file = await open(name, "wx", 0o600)
        try {
          await file.writeFile(bytes)
          await file.sync()
        } finally {
          await file.close()
        }
      }
      try {
        await writeBackup(recoveryPath, Buffer.from(note.markdown, "utf8"))
        await writeBackup(join(folder, "original.json"), JSON.stringify({
          workspace: root, path, contentHash: note.contentHash,
        }))
        const current = await capture(path)
        if (current.contentHash !== note.contentHash || current.mtimeMs !== note.mtimeMs) {
          throw failure("EXTERNAL_EDIT", "文章发生外部变化，已保留源文件。", path)
        }
        await unlink(note.target)
        return { path, recoveryPath, historyWarning: false, attachmentCleanup: { status: "not-found" } }
      } catch (error) {
        if (error && typeof error === "object" && "code" in error && error.code === "EXTERNAL_EDIT") throw error
        throw failure("NOTE_FILE_WRITE_FAILED", "无法移动文章到本地恢复目录。", path)
      }
    } finally {
      saving.delete(key)
    }
  }
  return { list, read, save, create, trash }
}
