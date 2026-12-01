import { useRef, useState } from "react"
import { X } from "lucide-react"
import type {
  WordPressAppearanceValues, WordPressArticle, WordPressClient, WordPressContentKind, WordPressResult,
} from "../../../shared/wordpress"
import { useUiText } from "../uiLanguage"
import { ModalShell } from "./ModalShell"

type ArticleList = Extract<WordPressResult, { type: "list" }>
type Appearance = Extract<WordPressResult, { type: "appearance" }>
const statusLabels = new Map<string, readonly [string, string]>([
  ["publish", ["已发布", "Published"]],
  ["draft", ["草稿", "Draft"]],
  ["pending", ["待审核", "Pending review"]],
  ["future", ["计划中", "Scheduled"]],
  ["private", ["私密", "Private"]],
])
const colors = [
  ["background", "背景", "Background", "#ffffff"], ["text", "正文", "Text", "#202020"],
  ["heading", "标题", "Heading", "#202020"], ["link", "链接", "Link", "#1663ad"],
] as const
const typography = [
  ["fontSize", "正文字号（px）", "Text size (px)", 16, 10, 32, 1],
  ["lineHeight", "正文行高", "Line height", 1.6, 1, 3, 0.05],
  ["width", "正文宽度（ch）", "Text width (ch)", 72, 32, 120, 1],
] as const

export function WordPressAccess({ client }: { readonly client?: WordPressClient }): React.JSX.Element | null {
  const [open, setOpen] = useState(false)
  if (!client) return null
  return (
    <>
      <button className="secondary-button" type="button" onClick={() => setOpen(true)}>WordPress</button>
      {open ? <WordPressManager client={client} onClose={() => setOpen(false)} /> : null}
    </>
  )
}

export function WordPressManager({ client, onClose }: { readonly client: WordPressClient; readonly onClose: () => void }): React.JSX.Element {
  const t = useUiText()
  const [url, setUrl] = useState<string>()
  const [kind, setKind] = useState<WordPressContentKind>("posts")
  const [page, setPage] = useState(1)
  const [list, setList] = useState<ArticleList>()
  const [active, setActive] = useState<WordPressArticle>()
  const [draft, setDraft] = useState<{ title: string; body: string }>()
  const [appearance, setAppearance] = useState<Appearance>()
  const [styleDraft, setStyleDraft] = useState<WordPressAppearanceValues>({})
  const [confirmTrash, setConfirmTrash] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const pending = useRef(false)
  const dirty = Boolean(draft && (!active ? draft.title || draft.body : draft.title !== active.title || draft.body !== active.body))
  const styleDirty = Object.keys(styleDraft).length > 0
  const values = { ...appearance?.values, ...styleDraft }

  const run = async (operation: () => Promise<void>) => {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    setError("")
    setNotice("")
    try { await operation() }
    catch (failure) { setError(failure instanceof Error ? failure.message : t("WordPress 操作失败。", "WordPress operation failed.")) }
    finally { pending.current = false; setBusy(false) }
  }
  const load = async (nextKind: WordPressContentKind, nextPage: number) => {
    const result = await client({ method: "list", kind: nextKind, page: nextPage })
    if (result.type === "list") { setList(result); setPage(nextPage); setKind(nextKind) }
  }
  const edit = (record: WordPressArticle) => {
    setActive(record)
    setDraft({ title: record.title, body: record.body })
    setConfirmTrash(false)
  }
  const newDraft = () => { setActive(undefined); setDraft({ title: "", body: "" }); setConfirmTrash(false) }
  const apply = async (undo: boolean) => {
    if (!appearance) return
    const result = await client(undo ? { method: "undoAppearance" } :
      { method: "applyAppearance", values: styleDraft, revision: appearance.revision })
    if (result.type === "appearance") {
      setAppearance(result)
      setStyleDraft({})
      setNotice(undo ? t("已撤销本次连接应用的外观。", "Appearance changes from this connection were undone.") : t("外观已应用到 WordPress。", "Appearance applied to WordPress."))
    }
  }
  const close = () => {
    if (dirty || styleDirty) { setError(t("请保存或放弃当前更改，再关闭连接。", "Save or discard changes before closing the connection.")); return }
    void run(async () => { await client({ method: "disconnect" }); onClose() })
  }

  return (
    <ModalShell className="blog-manager-dialog wordpress-dialog" labelId="wordpress-title"
      closeDisabled={busy} onClose={close}>
      <header className="blog-manager-header">
        <h2 id="wordpress-title">WordPress</h2>
        <button className="icon-button" type="button" aria-label={t("关闭 WordPress", "Close WordPress")} disabled={busy} onClick={close}><X size={18} /></button>
      </header>
      <div className="blog-manager-body wordpress-body">
        {error ? <p className="blog-manager-error" role="alert">{error}</p> : null}
        {notice ? <p role="status">{notice}</p> : null}
        {!url ? (
          <form className="wordpress-form" onSubmit={(event) => {
            event.preventDefault()
            const form = event.currentTarget
            const data = new FormData(form)
            void run(async () => {
              const connected = await client({ method: "connect", url: String(data.get("url")),
                username: String(data.get("username")), password: String(data.get("password")) })
              if (connected.type === "connection") {
                form.reset()
                setUrl(connected.url)
                await load("posts", 1)
              }
            })
          }}>
            <label>{t("站点地址", "Site address")}<input name="url" type="url" placeholder="https://example.com/" required /></label>
            <label>{t("WordPress 用户名", "WordPress username")}<input name="username" required /></label>
            <label>{t("应用程序密码", "Application password")}<input name="password" type="password" required autoComplete="off" /></label>
            <button className="primary-button" disabled={busy} type="submit">{t("连接站点", "Connect site")}</button>
          </form>
        ) : (
          <>
            <p>{url}</p>
            <div className="wordpress-grid">
              <div className="wordpress-articles">
                <label>{t("内容类型", "Content type")}<select value={kind} disabled={busy || dirty} onChange={(event) => {
                  const next = event.currentTarget.value === "pages" ? "pages" : "posts"
                  void run(async () => { await load(next, 1); setActive(undefined); setDraft(undefined) })
                }}><option value="posts">{t("文章", "Posts")}</option><option value="pages">{t("页面", "Pages")}</option></select></label>
                <div className="wordpress-actions">
                  <button className="secondary-button" type="button" disabled={busy || dirty} onClick={newDraft}>{t("新建草稿", "New draft")}</button>
                  <button className="secondary-button" type="button" disabled={busy} onClick={() => void run(() => load(kind, page))}>{t("刷新列表", "Refresh list")}</button>
                </div>
                <ul className="wordpress-list">
                  {list?.items.map((item) => <li key={item.id}>
                    <button className="secondary-button" disabled={busy || dirty} type="button" onClick={() => void run(async () => {
                      const result = await client({ method: "read", kind, id: item.id })
                      if (result.type === "article") edit(result)
                    })}>{item.title || t("未命名", "Untitled")} · {t(...(statusLabels.get(item.status) ?? [item.status, item.status]))}</button>
                  </li>)}
                </ul>
                {list && list.pages > 1 ? <div className="wordpress-actions">
                  <button className="secondary-button" disabled={busy || dirty || page <= 1} onClick={() => void run(() => load(kind, page - 1))}>{t("上一页", "Previous page")}</button>
                  <span>{page} / {list.pages}</span>
                  <button className="secondary-button" disabled={busy || dirty || page >= list.pages} onClick={() => void run(() => load(kind, page + 1))}>{t("下一页", "Next page")}</button>
                </div> : null}
              </div>
              {draft ? <form className="wordpress-form" onSubmit={(event) => {
                event.preventDefault()
                void run(async () => {
                  const saved = await client({ method: "save", kind, id: active?.id, revision: active?.revision, ...draft })
                  if (saved.type === "article") { edit(saved); await load(kind, 1); setNotice(t("已保存到 WordPress。", "Saved to WordPress.")) }
                })
              }}>
                <label>{t("标题", "Title")}<input value={draft.title} maxLength={256} required disabled={busy}
                  onChange={(event) => setDraft({ ...draft, title: event.target.value })} /></label>
                <label>{t("正文（HTML 或 WordPress 区块标记）", "Body (HTML or WordPress block markup)")}<textarea value={draft.body} rows={10} disabled={busy}
                  onChange={(event) => setDraft({ ...draft, body: event.target.value })} /></label>
                {active?.status === "publish" ? <small>{t("保存会更新这篇线上内容。", "Saving updates this live content.")}</small> : null}
                <div className="wordpress-actions">
                  <button className="primary-button" type="submit" disabled={busy || !dirty || !draft.title.trim()}>{t("保存", "Save")}</button>
                  <button className="secondary-button" type="button" disabled={busy} onClick={() => {
                    if (active) edit(active); else { setDraft(undefined); setConfirmTrash(false) }
                  }}>{t("放弃编辑", "Discard edits")}</button>
                  {active ? <button className="secondary-button" type="button" disabled={busy || dirty}
                    onClick={() => setConfirmTrash(!confirmTrash)}>{t("移入回收站", "Move to trash")}</button> : null}
                </div>
                {active && confirmTrash ? <div className="wordpress-actions">
                  <span>{t(`确定将“${active.title}”移入此 WordPress 站点的回收站？`, `Move “${active.title}” to this WordPress site’s trash?`)}</span>
                  <button className="primary-button danger-button" type="button" disabled={busy || dirty}
                    onClick={() => void run(async () => {
                      await client({ method: "trash", kind, id: active.id, revision: active.revision })
                      setActive(undefined); setDraft(undefined); setConfirmTrash(false)
                      await load(kind, 1); setNotice(t("已移入 WordPress 回收站。", "Moved to WordPress trash."))
                    })}>{t("确认移入", "Confirm move to trash")}</button>
                </div> : null}
              </form> : <div className="empty-state">{t("选择文章或新建草稿。", "Select a post or create a draft.")}</div>}
            </div>
            <section className="wordpress-appearance">
              <div className="wordpress-actions">
                <h3>{t("站点外观", "Site appearance")}</h3>
                <button type="button" className="secondary-button" disabled={busy || styleDirty}
                  onClick={() => void run(async () => {
                    const result = await client({ method: "appearance" })
                    if (result.type === "appearance") setAppearance(result)
                  })}>{t("读取区块主题样式", "Load block theme styles")}</button>
              </div>
              {appearance ? (
                <div className="wordpress-form">
                  <div className="wordpress-fields">
                    {colors.map(([name, zh, en, fallback]) => <label key={name}>{t(zh, en)}
                      <input type="color" value={values[name] ?? fallback} disabled={busy}
                        onChange={(event) => setStyleDraft({ ...styleDraft, [name]: event.target.value })} />
                    </label>)}
                    {typography.map(([name, zh, en, fallback, min, max, step]) => <label key={name}>{t(zh, en)}
                      <input type="range" min={min} max={max} step={step} value={values[name] ?? fallback} disabled={busy}
                        onChange={(event) => setStyleDraft({ ...styleDraft, [name]: event.target.valueAsNumber })} />
                      <output>{values[name] ?? fallback}</output>
                    </label>)}
                  </div>
                  <div className="wordpress-style-preview" style={{ background: values.background ?? "#fff", color: values.text ?? "#202020",
                    fontSize: values.fontSize ?? 16, lineHeight: values.lineHeight ?? 1.6, maxWidth: `${values.width ?? 72}ch` }}>
                    <strong style={{ color: values.heading }}>{t("标题示例", "Example heading")}</strong>
                    <p>{t("正文排版预览", "Example body text")} <span style={{ color: values.link }}>{t("链接示例", "Example link")}</span></p>
                  </div>
                  <div className="wordpress-actions">
                    <button className="primary-button" disabled={busy || !styleDirty} onClick={() => void run(() => apply(false))}>{t("应用到线上站点", "Apply to live site")}</button>
                    <button className="secondary-button" disabled={busy || !styleDirty} onClick={() => setStyleDraft({})}>{t("放弃外观草稿", "Discard appearance draft")}</button>
                    <button className="secondary-button" disabled={busy || !appearance.canUndo} onClick={() => void run(() => apply(true))}>{t("撤销上次应用", "Undo last apply")}</button>
                  </div>
                </div>
              ) : null}
            </section>
          </>
        )}
      </div>
    </ModalShell>
  )
}
