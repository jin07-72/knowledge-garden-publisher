import { useRef, useState } from "react"
import { X } from "lucide-react"
import type {
  WordPressAppearanceValues, WordPressArticle, WordPressClient, WordPressContentKind, WordPressResult,
} from "../../../shared/wordpress"
import { ModalShell } from "./ModalShell"

type ArticleList = Extract<WordPressResult, { type: "list" }>
type Appearance = Extract<WordPressResult, { type: "appearance" }>
const statusLabels: Record<string, string> = {
  publish: "已发布", draft: "草稿", pending: "待审核", future: "计划中", private: "私密",
}
const colors = [
  ["background", "背景", "#ffffff"], ["text", "正文", "#202020"],
  ["heading", "标题", "#202020"], ["link", "链接", "#1663ad"],
] as const
const typography = [
  ["fontSize", "正文字号（px）", 16, 10, 32, 1],
  ["lineHeight", "正文行高", 1.6, 1, 3, 0.05],
  ["width", "正文宽度（ch）", 72, 32, 120, 1],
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
    catch (failure) { setError(failure instanceof Error ? failure.message : "WordPress 操作失败。") }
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
      setNotice(undo ? "已撤销本次连接应用的外观。" : "外观已应用到 WordPress。")
    }
  }
  const close = () => {
    if (dirty || styleDirty) { setError("请保存或放弃当前更改，再关闭连接。"); return }
    void run(async () => { await client({ method: "disconnect" }); onClose() })
  }

  return (
    <ModalShell className="blog-manager-dialog wordpress-dialog" labelId="wordpress-title"
      closeDisabled={busy} onClose={close}>
      <header className="blog-manager-header">
        <h2 id="wordpress-title">WordPress</h2>
        <button className="icon-button" type="button" aria-label="关闭 WordPress" disabled={busy} onClick={close}><X size={18} /></button>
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
            <label>站点地址<input name="url" type="url" placeholder="https://example.com/" required /></label>
            <label>WordPress 用户名<input name="username" required /></label>
            <label>应用程序密码<input name="password" type="password" required autoComplete="off" /></label>
            <button className="primary-button" disabled={busy} type="submit">连接站点</button>
          </form>
        ) : (
          <>
            <p>{url}</p>
            <div className="wordpress-grid">
              <div className="wordpress-articles">
                <label>内容类型<select value={kind} disabled={busy || dirty} onChange={(event) => {
                  const next = event.currentTarget.value === "pages" ? "pages" : "posts"
                  void run(async () => { await load(next, 1); setActive(undefined); setDraft(undefined) })
                }}><option value="posts">文章</option><option value="pages">页面</option></select></label>
                <div className="wordpress-actions">
                  <button className="secondary-button" type="button" disabled={busy || dirty} onClick={newDraft}>新建草稿</button>
                  <button className="secondary-button" type="button" disabled={busy} onClick={() => void run(() => load(kind, page))}>刷新列表</button>
                </div>
                <ul className="wordpress-list">
                  {list?.items.map((item) => <li key={item.id}>
                    <button className="secondary-button" disabled={busy || dirty} type="button" onClick={() => void run(async () => {
                      const result = await client({ method: "read", kind, id: item.id })
                      if (result.type === "article") edit(result)
                    })}>{item.title || "未命名"} · {statusLabels[item.status] ?? item.status}</button>
                  </li>)}
                </ul>
                {list && list.pages > 1 ? <div className="wordpress-actions">
                  <button className="secondary-button" disabled={busy || dirty || page <= 1} onClick={() => void run(() => load(kind, page - 1))}>上一页</button>
                  <span>{page} / {list.pages}</span>
                  <button className="secondary-button" disabled={busy || dirty || page >= list.pages} onClick={() => void run(() => load(kind, page + 1))}>下一页</button>
                </div> : null}
              </div>
              {draft ? <form className="wordpress-form" onSubmit={(event) => {
                event.preventDefault()
                void run(async () => {
                  const saved = await client({ method: "save", kind, id: active?.id, revision: active?.revision, ...draft })
                  if (saved.type === "article") { edit(saved); await load(kind, 1); setNotice("已保存到 WordPress。") }
                })
              }}>
                <label>标题<input value={draft.title} maxLength={256} required disabled={busy}
                  onChange={(event) => setDraft({ ...draft, title: event.target.value })} /></label>
                <label>正文（HTML 或 WordPress 区块标记）<textarea value={draft.body} rows={10} disabled={busy}
                  onChange={(event) => setDraft({ ...draft, body: event.target.value })} /></label>
                {active?.status === "publish" ? <small>保存会更新这篇线上内容。</small> : null}
                <div className="wordpress-actions">
                  <button className="primary-button" type="submit" disabled={busy || !dirty || !draft.title.trim()}>保存</button>
                  <button className="secondary-button" type="button" disabled={busy} onClick={() => {
                    if (active) edit(active); else { setDraft(undefined); setConfirmTrash(false) }
                  }}>放弃编辑</button>
                  {active ? <button className="secondary-button" type="button" disabled={busy || dirty}
                    onClick={() => setConfirmTrash(!confirmTrash)}>移入回收站</button> : null}
                </div>
                {active && confirmTrash ? <div className="wordpress-actions">
                  <span>确定将“{active.title}”移入此 WordPress 站点的回收站？</span>
                  <button className="primary-button danger-button" type="button" disabled={busy || dirty}
                    onClick={() => void run(async () => {
                      await client({ method: "trash", kind, id: active.id, revision: active.revision })
                      setActive(undefined); setDraft(undefined); setConfirmTrash(false)
                      await load(kind, 1); setNotice("已移入 WordPress 回收站。")
                    })}>确认移入</button>
                </div> : null}
              </form> : <div className="empty-state">选择文章或新建草稿。</div>}
            </div>
            <section className="wordpress-appearance">
              <div className="wordpress-actions">
                <h3>站点外观</h3>
                <button type="button" className="secondary-button" disabled={busy || styleDirty}
                  onClick={() => void run(async () => {
                    const result = await client({ method: "appearance" })
                    if (result.type === "appearance") setAppearance(result)
                  })}>读取区块主题样式</button>
              </div>
              {appearance ? (
                <div className="wordpress-form">
                  <div className="wordpress-fields">
                    {colors.map(([name, label, fallback]) => <label key={name}>{label}
                      <input type="color" value={values[name] ?? fallback} disabled={busy}
                        onChange={(event) => setStyleDraft({ ...styleDraft, [name]: event.target.value })} />
                    </label>)}
                    {typography.map(([name, label, fallback, min, max, step]) => <label key={name}>{label}
                      <input type="range" min={min} max={max} step={step} value={values[name] ?? fallback} disabled={busy}
                        onChange={(event) => setStyleDraft({ ...styleDraft, [name]: event.target.valueAsNumber })} />
                      <output>{values[name] ?? fallback}</output>
                    </label>)}
                  </div>
                  <div className="wordpress-style-preview" style={{ background: values.background ?? "#fff", color: values.text ?? "#202020",
                    fontSize: values.fontSize ?? 16, lineHeight: values.lineHeight ?? 1.6, maxWidth: `${values.width ?? 72}ch` }}>
                    <strong style={{ color: values.heading }}>标题示例</strong><p>正文排版预览 <span style={{ color: values.link }}>链接示例</span></p>
                  </div>
                  <div className="wordpress-actions">
                    <button className="primary-button" disabled={busy || !styleDirty} onClick={() => void run(() => apply(false))}>应用到线上站点</button>
                    <button className="secondary-button" disabled={busy || !styleDirty} onClick={() => setStyleDraft({})}>放弃外观草稿</button>
                    <button className="secondary-button" disabled={busy || !appearance.canUndo} onClick={() => void run(() => apply(true))}>撤销上次应用</button>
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
