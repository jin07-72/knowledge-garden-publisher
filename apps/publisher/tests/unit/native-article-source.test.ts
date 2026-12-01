import { describe, expect, it } from "vitest"
import {
  classifyNativeArticle,
  splitNativeArticle,
  replaceNativeArticleBody,
} from "../../src/main/services/nativeArticleSource"

describe("native article source", () => {
  it("recognizes Hugo sections and page bundles as well as Hexo's two article directories", () => {
    expect(classifyNativeArticle("hugo", "content/课程/第 1 课/index.md")).toEqual({
      path: "content/课程/第 1 课/index.md",
      kind: "hugo-content",
    })
    expect(classifyNativeArticle("hexo", "source/_posts/第 1 课.md")?.kind).toBe("hexo-post")
    expect(classifyNativeArticle("hexo", "source/_drafts/未完成.md")?.kind).toBe("hexo-draft")
    expect(classifyNativeArticle("hexo", "source/../_drafts/unsafe.md")).toBeUndefined()
    expect(classifyNativeArticle("hugo", "content/internal\\journal.md")).toBeUndefined()
    expect(classifyNativeArticle("hexo", "source/images/readme.md")).toBeUndefined()
  })

  it("replaces only the body, preserving TOML metadata, BOM, and line endings", () => {
    const metadata =
      '\uFEFF+++\r\ntitle = "原文"\r\ndraft = true\r\n[params]\r\ncustom = "保留"\r\n+++\r\n'
    const markdown = metadata + "\r\n旧内容\r\n"
    expect(splitNativeArticle("hugo", markdown)).toEqual({
      format: "toml",
      prefix: metadata,
      body: "\r\n旧内容\r\n",
      eol: "\r\n",
    })
    expect(replaceNativeArticleBody("hugo", markdown, "\n新内容\n")).toBe(
      metadata + "\r\n新内容\r\n",
    )
  })

  it("preserves YAML metadata and rejects an unterminated header", () => {
    const header = "---\ntitle: Example\nthumbnail: images/photo.png\n---\n"
    expect(replaceNativeArticleBody("hexo", header + "old", "new\n")).toBe(header + "new\n")
    expect(() => splitNativeArticle("hexo", "---\ntitle: Unclosed\n")).toThrow(/unterminated/i)
  })

  it("retains Hugo JSON metadata containing nested objects and quoted braces", () => {
    const header = '{\n  "title": "Chapter }",\n  "params": {"nested": true}\n}\n'
    expect(replaceNativeArticleBody("hugo", header + "before\n", "after\n")).toBe(
      header + "after\n",
    )
  })

  it("preserves Hexo metadata with only a closing delimiter or JSON delimiters", () => {
    for (const header of ['title: 测试\r\n---\r\n', ';;;\n"title": "测试"\n;;;\n']) {
      const parts = splitNativeArticle("hexo", header + "old")
      expect(parts.hexoMetadata).toMatchObject({ title: "测试" })
      expect(replaceNativeArticleBody("hexo", header + "old", "new")).toBe(header + "new")
    }
    expect(splitNativeArticle("hexo", "paragraph\n\n---\nnext").body).toBe("paragraph\n\n---\nnext")
  })
})
