import { createHash } from "node:crypto"
import {
  wordpressRequestSchema, type WordPressAppearanceValues, type WordPressArticle,
  type WordPressClient, type WordPressContentKind,
} from "../../shared/wordpress"

type JsonObject = Record<string, unknown>
function object(value: unknown): JsonObject {
  return value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {}
}
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex")
const text = (value: unknown) => typeof value === "string" ? value : ""
function article(data: unknown): WordPressArticle {
  const record = object(data)
  const title = object(record.title).raw
  const body = object(record.content).raw
  if (typeof record.id !== "number" || typeof title !== "string" || typeof body !== "string") {
    throw new Error("此账户无法读取文章的可编辑内容。")
  }
  const status = text(record.status)
  return { type: "article", id: record.id, title, body, status,
    revision: hash([record.id, title, body, status, record.modified_gmt]) }
}

function parseSite(input: string): URL {
  let url: URL
  try {
    url = new URL(input)
  } catch {
    throw new Error("请输入 WordPress 站点网址。")
  }
  const loopback = url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
  if ((!loopback && url.protocol !== "https:") || url.username || url.password || url.search || url.hash) {
    throw new Error("请输入 HTTPS 站点根地址。开发站可使用本机 HTTP 地址。")
  }
  if (!url.pathname.endsWith("/")) url.pathname += "/"
  return url
}

async function responseJson(response: Response): Promise<unknown> {
  const reader = response.body?.getReader()
  if (!reader) throw new Error("WordPress 返回了空响应。")
  const blocks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.length
      if (size > 8 * 1024 * 1024) {
        await reader.cancel()
        throw new Error("WordPress 返回的数据超过大小限制。")
      }
      blocks.push(value)
    }
    return JSON.parse(Buffer.concat(blocks).toString("utf8"))
  } finally {
    reader.releaseLock()
  }
}

interface StyleSnapshot {
  readonly id: string
  readonly styles: JsonObject
  readonly settings: JsonObject
}
interface Connection {
  readonly url: URL
  readonly api: URL
  readonly authorization: string
  undo?: { before: StyleSnapshot; applied: string }
}

function styleSnapshot(id: string, data: unknown): StyleSnapshot {
  const record = object(data)
  const styleObject = (value: unknown) => value !== null && typeof value === "object" &&
    (!Array.isArray(value) || value.length === 0)
  if (String(record.id) !== id || !styleObject(record.styles) || !styleObject(record.settings)) {
    throw new Error("WordPress 未返回有效的全局样式。")
  }
  return { id, styles: object(record.styles), settings: object(record.settings) }
}

function styleValues(snapshot: StyleSnapshot): WordPressAppearanceValues {
  const color = object(snapshot.styles.color)
  const elements = object(snapshot.styles.elements)
  const typography = object(snapshot.styles.typography)
  const hex = (value: unknown) => typeof value === "string" && /^#[\da-f]{6}$/i.test(value) ? value : undefined
  const number = (value: unknown, unit: string, min: number, max: number) => {
    const match = new RegExp(`^(\\d+(?:\\.\\d+)?)${unit}$`).exec(String(value))
    const result = Number(match?.[1])
    return result >= min && result <= max ? result : undefined
  }
  return {
    background: hex(color.background), text: hex(color.text),
    heading: hex(object(object(elements.heading).color).text),
    link: hex(object(object(elements.link).color).text),
    fontSize: number(typography.fontSize, "px", 10, 32), lineHeight: number(typography.lineHeight, "", 1, 3),
    width: number(object(snapshot.settings.layout).contentSize, "ch", 32, 120),
  }
}

function withStyleValues(snapshot: StyleSnapshot, values: WordPressAppearanceValues): StyleSnapshot {
  const styles = { ...snapshot.styles }
  const settings = { ...snapshot.settings }
  if (values.background || values.text) {
    styles.color = { ...object(styles.color),
      ...(values.background ? { background: values.background } : {}),
      ...(values.text ? { text: values.text } : {}) }
  }
  if (values.heading || values.link) {
    const elements = { ...object(styles.elements) }
    for (const key of ["heading", "link"] as const) {
      if (!values[key]) continue
      const previous = object(elements[key])
      elements[key] = { ...previous, color: { ...object(previous.color), text: values[key] } }
    }
    styles.elements = elements
  }
  if (values.fontSize !== undefined || values.lineHeight !== undefined) {
    styles.typography = { ...object(styles.typography),
      ...(values.fontSize === undefined ? {} : { fontSize: `${values.fontSize}px` }),
      ...(values.lineHeight === undefined ? {} : { lineHeight: String(values.lineHeight) }) }
  }
  if (values.width !== undefined) settings.layout = { ...object(settings.layout), contentSize: `${values.width}ch` }
  return { id: snapshot.id, styles, settings }
}

export function createWordPressService(fetchImpl: typeof fetch = fetch): WordPressClient {
  let connection: Connection | undefined
  async function call(site: Connection, route: string, method = "GET", payload?: unknown) {
    try {
      const response = await fetchImpl(new URL(route, site.api), {
        method, redirect: "error", signal: AbortSignal.timeout(15_000),
        headers: { Authorization: site.authorization, Accept: "application/json", "Content-Type": "application/json" },
        ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
      })
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined)
        if (response.status === 401 || response.status === 403) throw new Error("WordPress 拒绝访问。请检查应用程序密码和账户权限。")
        throw new Error(`WordPress 请求失败（HTTP ${response.status}）。`)
      }
      return { data: await responseJson(response), headers: response.headers }
    } catch (failure) {
      if (failure instanceof Error && failure.message.startsWith("WordPress")) throw failure
      throw new Error("无法连接 WordPress REST API。请检查站点地址、证书和网络。")
    }
  }
  const editable = async (site: Connection, kind: WordPressContentKind, id: number) =>
    article((await call(site, `${kind}/${id}?context=edit`)).data)
  async function styleId(site: Connection): Promise<string> {
    const { data } = await call(site, "themes?status=active&context=edit")
    const theme = Array.isArray(data) ? object(data[0]) : {}
    const links = object(theme._links)
    const candidates = links["wp:user-global-styles"] ?? links["https://api.w.org/user-global-styles"] ?? links["user-global-styles"]
    const href = Array.isArray(candidates) ? text(object(candidates[0]).href) : ""
    if (theme.is_block_theme !== true || !href.startsWith(site.api.href + "global-styles/")) {
      throw new Error("WordPress 当前主题没有可编辑的区块全局样式。")
    }
    const id = new URL(href).pathname.split("/").at(-1) ?? ""
    if (!/^\d+$/.test(id)) throw new Error("WordPress 未返回有效的全局样式标识。")
    return id
  }
  async function getStyles(site: Connection): Promise<StyleSnapshot> {
    const id = await styleId(site)
    const { data } = await call(site, `global-styles/${id}?context=edit`)
    return styleSnapshot(id, data)
  }
  const appearance = (site: Connection, snapshot: StyleSnapshot) => ({
    type: "appearance" as const, revision: hash(snapshot), values: styleValues(snapshot),
    canUndo: site.undo?.applied === hash(snapshot),
  })
  const requestWordPress: WordPressClient = async (input) => {
    const parsed = wordpressRequestSchema.safeParse(input)
    if (!parsed.success) throw new Error("WordPress 请求参数无效。")
    const request = parsed.data
    if (request.method === "connect") {
      const url = parseSite(request.url)
      const password = request.password.replace(/\s/g, "")
      if (!password || request.username.includes(":")) throw new Error("请输入有效的用户和应用程序密码。")
      const site: Connection = { url, api: new URL("wp-json/wp/v2/", url),
        authorization: "Basic " + Buffer.from(request.username + ":" + password).toString("base64") }
      const { data } = await call(site, "users/me?context=edit")
      if (typeof object(data).id !== "number") throw new Error("WordPress 无法验证账户。")
      connection = site
      return { type: "connection", url: site.url.href }
    }
    if (request.method === "disconnect") {
      connection = undefined
      return { type: "done" }
    }
    const site = connection
    if (!site) throw new Error("请先连接 WordPress。")
    switch (request.method) {
      case "list": {
        const { data, headers } = await call(site, `${request.kind}?context=edit&status=publish,draft,pending,future,private&per_page=30&page=${request.page}&_fields=id,title,status`)
        if (!Array.isArray(data)) throw new Error("WordPress 未返回文章列表。")
        return { type: "list", items: data.flatMap((item) => {
          const record = object(item)
          return typeof record.id === "number" ? [{ id: record.id, title: text(object(record.title).raw ?? object(record.title).rendered), status: text(record.status) }] : []
        }), pages: Math.min(10_000, Math.max(1, Number(headers.get("x-wp-totalpages")) || 1)) }
      }
      case "read": return editable(site, request.kind, request.id)
      case "save": {
        if (request.id && (await editable(site, request.kind, request.id)).revision !== request.revision) {
          throw new Error("文章已发生变化，请重新读取再保存。")
        }
        const { data } = await call(site, request.kind + (request.id ? "/" + request.id : "") + "?context=edit", "POST",
          { title: request.title, content: request.body, ...(request.id ? {} : { status: "draft" }) })
        return article(data)
      }
      case "trash": {
        if ((await editable(site, request.kind, request.id)).revision !== request.revision) {
          throw new Error("文章已发生变化，请重新读取再删除。")
        }
        const { data } = await call(site, `${request.kind}/${request.id}?force=false`, "DELETE")
        if (object(data).status !== "trash") throw new Error("WordPress 未确认文章进入回收站，请刷新列表。")
        return { type: "done" }
      }
      case "appearance": return appearance(site, await getStyles(site))
      case "applyAppearance":
      case "undoAppearance": {
        const current = await getStyles(site)
        const revision = request.method === "applyAppearance" ? request.revision : site.undo?.applied
        if (hash(current) !== revision) throw new Error("外观已发生变化，请重新读取。")
        const next = request.method === "applyAppearance" ? withStyleValues(current, request.values) : site.undo!.before
        const { data } = await call(site, `global-styles/${current.id}?context=edit`, "POST",
          { styles: next.styles, settings: next.settings })
        const saved = styleSnapshot(current.id, data)
        site.undo = request.method === "applyAppearance" ? { before: current, applied: hash(saved) } : undefined
        return appearance(site, saved)
      }
    }
  }
  let busy = false
  return async (request) => {
    if (busy) throw new Error("另一个 WordPress 操作正在进行。")
    busy = true
    try {
      return await requestWordPress(request)
    } finally {
      busy = false
    }
  }
}
