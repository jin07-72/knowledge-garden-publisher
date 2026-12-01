import { cp, lstat, mkdir, readFile, realpath, writeFile } from "node:fs/promises"
import { basename, dirname, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { parse, stringify } from "yaml"
import { isNativeBlogFramework } from "../../shared/appearance"
import type { AppError, BlogCreateLocalRequest } from "../../shared/contracts"
import { inspectBlogFramework } from "./blogFramework"
import { assertBlogTarget, BlogImportError, reserveBlogTarget } from "./blogImport"
import { hugoStarterStylesheet } from "./appearance/nativeAppearanceFiles"

export const localBlogSlugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const deviceName = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i
const quartzEngineFiles = [
  "LICENSE.txt", "package.json", "package-lock.json", "tsconfig.json", "quartz.ts",
  "quartz.config.default.yaml", "scripts/validate-content.mjs", "scripts/content-validation.mjs",
  "scripts/check-built-links.mjs", "scripts/patch-quartz-graph-component-colors.mjs",
] as const
const quartzConfigFile = "quartz.config.yaml"
const quartzCodeDirectory = "quartz"
const intro = "这是一篇本地入门笔记。你可以在发布器中编辑这段正文。\n"
const styles = "body{margin:2rem auto;max-width:72ch;padding:0 1rem;font:1rem/1.7 system-ui,sans-serif} a{color:#176f70}"
const ignore = "\nnode_modules/\n.garden-publisher/\n"

function markdown(metadata: Record<string, unknown>, body = ""): string {
  return "---\n" + stringify(metadata) + "---\n\n" + body
}

function manifest(
  name: string,
  dependencies: Record<string, string>,
  build: string,
  metadata: { type: "module" } | { hexo: { version: string } },
): string {
  return JSON.stringify({ name, version: "0.0.0", private: true, scripts: { build },
    ...metadata, dependencies }, null, 2) + "\n"
}

function starterFiles(request: BlogCreateLocalRequest, date: string): Readonly<Record<string, string>> {
  const { framework, name, slug } = request
  const note = { title: "开始写作", date, description: "博客的第一篇笔记", tags: ["笔记"] }
  switch (framework) {
    case "quartz":
      return {
        ".gitignore": ignore + "private/\npublic/\n.quartz/\n",
        "content/index.md": markdown({ ...note, title: name }, "从左侧的「学习」领域开始写作。\n"),
        "content/life/index.md": markdown({
          ...note, title: "学习", tags: ["life"], gardenDomain: true, domainOrder: 1,
        }, "这里保存学习笔记。\n"),
        "content/life/getting-started.md": markdown(note, intro),
        "private/life/.gitkeep": "",
      }
    case "hugo": {
      const shell = (body: string) => '<!doctype html>\n<html lang="zh-CN">{{ partial "publisher-head.html" . }}' +
        '<body><header><a href="{{ .Site.Home.RelPermalink }}">{{ .Site.Title }}</a></header><main>' +
        body + "</main></body></html>\n"
      const articleList = '{{ range .RegularPagesRecursive }}<p><a href="{{ .RelPermalink }}">{{ .Title }}</a></p>{{ end }}'
      const page = '<h1 class="post-title">{{ .Title }}</h1><article class="post-content">{{ .Content }}</article>'
      return {
        ".gitignore": ignore + "public/\nresources/_gen/\n.hugo_build.lock\n",
        "hugo.json": JSON.stringify({ title: name, languageCode: "zh-CN" }, null, 2) + "\n",
        "content/_index.md": markdown({ title: name }, "欢迎来到博客。\n"),
        "content/posts/getting-started.md": markdown(note, intro),
        "layouts/index.html": shell(page + articleList),
        "layouts/_default/list.html": shell(page + articleList),
        "layouts/_default/single.html": shell(page),
        "layouts/partials/publisher-head.html": '<head><meta charset="utf-8">' +
          '<meta name="viewport" content="width=device-width,initial-scale=1"><title>{{ .Title }}</title><style>' +
          styles + `</style>{{ if fileExists "static/${hugoStarterStylesheet}" }}<link rel="stylesheet" href="{{ "${hugoStarterStylesheet}" | relURL }}">{{ end }}</head>\n`,
        "archetypes/default.md": '---\ntitle: "{{ replace .File.ContentBaseName `-` ` ` | title }}"\ndate: {{ .Date }}\ndraft: true\n---\n',
      }
    }
    case "hexo":
      return {
        ".gitignore": ignore + "public/\ndb.json\n.deploy_git/\n",
        "package.json": manifest(slug, {
          hexo: "^8.0.0", "hexo-generator-archive": "^2.0.0", "hexo-generator-category": "^2.0.0",
          "hexo-generator-index": "^4.0.0", "hexo-generator-tag": "^2.0.0", "hexo-renderer-ejs": "^2.0.0",
          "hexo-renderer-marked": "^7.0.0", "hexo-renderer-stylus": "^3.0.1", "hexo-theme-landscape": "^1.0.0",
        }, "hexo generate", { hexo: { version: "8.1.2" } }),
        "_config.yml": stringify({ title: name, language: "zh-CN", url: "http://localhost:4000",
          source_dir: "source", public_dir: "public", theme: "landscape", render_drafts: false,
          permalink: ":year/:month/:day/:title/" }),
        "_config.landscape.yml": "",
        "source/_posts/getting-started.md": markdown(note, intro),
        "source/_drafts/.gitkeep": "",
        "scaffolds/post.md": "---\ntitle: {{ title }}\ndate: {{ date }}\ntags:\n---\n",
      }
    case "jekyll":
      return {
        ".gitignore": ignore + "_site/\n.jekyll-cache/\n.jekyll-metadata\n.bundle/\nvendor/bundle/\n",
        "Gemfile": 'source "https://rubygems.org"\ngem "jekyll", "~> 4.4"\ngem "minima", "~> 2.5"\ngem "webrick", "~> 1.9"\n',
        "_config.yml": stringify({ title: name, theme: "minima", lang: "zh-CN" }),
        "index.md": markdown({ layout: "home", title: name }),
        [`_posts/${date}-getting-started.md`]: markdown({ ...note, layout: "post" }, intro),
        "_drafts/.gitkeep": "",
      }
    case "astro":
      return {
        ".gitignore": ignore + "dist/\n.astro/\n",
        "package.json": manifest(slug, { astro: "^7.4.13" }, "astro build", { type: "module" }),
        "astro.config.mjs": "import { defineConfig } from 'astro/config';\nexport default defineConfig({});\n",
        "src/content.config.ts":
          "import { defineCollection } from 'astro:content';\nimport { glob } from 'astro/loaders';\nimport { z } from 'astro/zod';\n" +
          "const blog = defineCollection({ loader: glob({ pattern: '**/*.md', base: './src/content/blog' }),\n" +
          "  schema: z.object({ title: z.string(), description: z.string(), pubDate: z.coerce.date() }) });\n" +
          "export const collections = { blog };\n",
        "src/content/blog/getting-started.md": markdown({ title: note.title, description: note.description, pubDate: date }, intro),
        "src/styles/global.css": styles + "\n",
        "src/components/BaseHead.astro":
          "---\nimport '../styles/global.css';\nconst { title } = Astro.props;\n---\n" +
          '<meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /><title>{title}</title>\n',
        "src/layouts/BlogPost.astro":
          "---\nimport BaseHead from '../components/BaseHead.astro';\nconst { title } = Astro.props;\n---\n" +
          '<html lang="zh-CN"><head><BaseHead title={title} /></head><body><main><article><div class="title"><h1>{title}</h1></div><div class="prose"><slot /></div></article></main></body></html>\n',
        "src/pages/index.astro":
          "---\nimport { getCollection } from 'astro:content';\nimport BaseHead from '../components/BaseHead.astro';\n" +
          "const posts = await getCollection('blog');\nconst title = " + JSON.stringify(name) +
          ";\nconst base = import.meta.env.BASE_URL.replace(/\\/$/, '');\n---\n" +
          '<html lang="zh-CN"><head><BaseHead title={title} /></head><body><main><h1>{title}</h1><ul>{posts.map((post) => <li><a href={base + "/blog/" + post.id + "/"}>{post.data.title}</a></li>)}</ul></main></body></html>\n',
        "src/pages/blog/[...slug].astro":
          "---\nimport { getCollection, render } from 'astro:content';\nimport BlogPost from '../../layouts/BlogPost.astro';\n" +
          "export async function getStaticPaths() { return (await getCollection('blog')).map((post) => ({ params: { slug: post.id }, props: { post } })); }\n" +
          "const { post } = Astro.props;\nconst { Content } = await render(post);\n---\n" +
          "<BlogPost title={post.data.title}><Content /></BlogPost>\n",
      }
  }
}

export async function createLocalBlogProject(
  input: BlogCreateLocalRequest,
  options: { readonly parent: string; readonly quartzTemplate: string | URL; readonly date?: string },
): Promise<string> {
  const name = input.name.trim()
  if (!localBlogSlugPattern.test(input.slug) || input.slug.length > 64 || deviceName.test(input.slug) ||
    !name || name.length > 80 || /[\u0000-\u001f\u007f-\u009f]/.test(name) ||
    (input.framework !== "quartz" && !isNativeBlogFramework(input.framework))) {
    throw { code: "INVALID_INPUT", message: "请填写有效名称，并使用小写英文、数字和短横线作为文件夹名。" } satisfies AppError
  }
  const request = { ...input, name }
  const date = options.date ?? new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(new Date())
  const entries = { ...starterFiles(request, date) }
  const template = typeof options.quartzTemplate === "string" ? options.quartzTemplate : fileURLToPath(options.quartzTemplate)
  if (request.framework === "quartz") {
    const config = parse(await readFile(join(template, quartzConfigFile), "utf8"))
    config.configuration.pageTitle = name
    delete config.configuration.baseUrl
    entries[quartzConfigFile] = stringify(config)
    for (const file of quartzEngineFiles) {
      if (!(await lstat(join(template, file))).isFile()) throw new Error("缺少 Quartz 模板文件。")
    }
  }
  const parent = await realpath(options.parent).catch(() => {
    throw new BlogImportError("DESTINATION_INVALID", "The selected destination is unavailable.")
  })
  const target = await reserveBlogTarget(resolve(parent, request.slug))
  const root = target.canonicalPath
  const destinationFor = async (relativePath: string): Promise<string> => {
    let directory = root
    for (const segment of dirname(relativePath).split(/[\\/]/)) {
      if (segment === ".") continue
      directory = join(directory, segment)
      await assertBlogTarget(target)
      await mkdir(directory).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "EEXIST") throw error
      })
      const details = await lstat(directory)
      if (!details.isDirectory() || details.isSymbolicLink()) throw new Error("Invalid project directory.")
    }
    await assertBlogTarget(target)
    return join(root, relativePath)
  }
  try {
    if (request.framework === "quartz") {
      const source = join(template, quartzCodeDirectory)
      const engine = await destinationFor(quartzCodeDirectory)
      await cp(source, engine, {
        recursive: true, force: false, errorOnExist: true,
        filter: async (path) => {
          if (basename(path).startsWith(".") ||
            relative(source, path).replaceAll("\\", "/") === "cli/tui/dist") return false
          const details = await lstat(path)
          return !details.isSymbolicLink() && (details.isDirectory() || details.isFile())
        },
      })
      for (const file of quartzEngineFiles) {
        const destination = await destinationFor(file)
        await cp(join(template, file), destination, { force: false, errorOnExist: true })
      }
    }
    for (const [relativePath, value] of Object.entries(entries)) {
      await writeFile(await destinationFor(relativePath), value, { flag: "wx" })
    }
    await assertBlogTarget(target)
    if ((await inspectBlogFramework(root)).framework !== request.framework) {
      throw new Error("新项目的目录和配置验证失败。")
    }
    return root
  } catch {
    throw {
      code: "SERVICE_UNAVAILABLE",
      message: `未能完成本地博客创建。请检查目标文件夹的权限及已生成的文件。位置为 ${root}`,
    } satisfies AppError
  }
}
