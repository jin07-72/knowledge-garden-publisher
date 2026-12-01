import {
  ArrowLeft,
  Check,
  ExternalLink,
  FolderPlus,
  GitFork,
  Pencil,
  Trash2,
  X,
} from "lucide-react"
import { useEffect, useId, useRef, useState } from "react"
import { nativeBlogFrameworkNames } from "../../../shared/appearance"
import type {
  BlogAddLocalRequest,
  BlogCandidateSelection,
  BlogCloneRequest,
  BlogCreateLocalRequest,
  BlogImportProgress,
  BlogLinkOpenRequest,
  BlogRegistryView,
} from "../../../shared/contracts"
import { ModalShell } from "./ModalShell"
import { BlogAddressRows } from "./BlogAddressRows"

export interface BlogImportUiState {
  readonly view: "list" | "local" | "clone"
  readonly busy: boolean
  readonly localSelection?: BlogCandidateSelection
  readonly progress?: BlogImportProgress
  readonly error?: string
}

export interface BlogManagerProps {
  readonly open: boolean
  readonly registry: BlogRegistryView
  readonly importState: BlogImportUiState
  readonly onClose: () => void
  readonly onChooseLocal: () => void
  readonly onAddLocal: (request: BlogAddLocalRequest) => void
  readonly onCreateLocal?: (request: BlogCreateLocalRequest) => Promise<boolean>
  readonly onClone: (request: BlogCloneRequest) => void
  readonly onInstall: (path: string) => void
  readonly onRename: (id: string, name: string) => void
  readonly onOpenFolder: (id: string) => void
  readonly onOpenLink: (id: string, kind: BlogLinkOpenRequest["kind"]) => void
  readonly onUpdateWebsite: (id: string, websiteUrl: string | null) => void
  readonly onRemove: (id: string) => void
  readonly onSwitch: (id: string) => void
  readonly onCancelImport?: () => void
  readonly recoveryBlogId?: string
  readonly registryRecovery?: boolean
  readonly onRetryRecovery?: () => void
  readonly onRelocate?: (id: string, path: string) => void
  readonly onOpenWordPress?: () => void
}

type ManagerView = BlogImportUiState["view"]
const localFrameworkNames = { quartz: "Quartz", ...nativeBlogFrameworkNames }

const importPhases = [
  ["cloning", "下载中"],
  ["installing", "安装依赖"],
  ["validating", "检查中"],
  ["complete", "完成"],
] as const

export function BlogManager({
  open,
  registry,
  importState,
  onClose,
  onChooseLocal,
  onAddLocal,
  onCreateLocal,
  onClone,
  onInstall,
  onRename,
  onOpenFolder,
  onOpenLink,
  onUpdateWebsite,
  onRemove,
  onSwitch,
  onCancelImport,
  recoveryBlogId,
  registryRecovery = false,
  onRetryRecovery,
  onRelocate,
  onOpenWordPress,
}: BlogManagerProps): React.JSX.Element | null {
  const [view, setView] = useState<ManagerView>(importState.view)
  const [creatingLocal, setCreatingLocal] = useState(false)
  const [localName, setLocalName] = useState("")
  const [cloneRequest, setCloneRequest] = useState<BlogCloneRequest>({
    url: "",
    destination: "",
    name: "",
  })
  const [renaming, setRenaming] = useState<string>()
  const [renameValue, setRenameValue] = useState("")
  const [removing, setRemoving] = useState<string>()
  const [editingWebsite, setEditingWebsite] = useState<string>()
  const [websiteValue, setWebsiteValue] = useState("")
  const websiteSubmission = useRef<{ registry: BlogRegistryView; sawBusy: boolean } | undefined>(
    undefined,
  )
  const websiteOriginId = useRef<string | undefined>(undefined)
  const restoreWebsiteFocus = useRef(false)
  const closeButton = useRef<HTMLButtonElement>(null)
  const busyFocus = useRef<HTMLDivElement>(null)
  const removeOriginId = useRef<string | undefined>(undefined)
  const restoreRemoveFocus = useRef(false)

  useEffect(() => setView(importState.view), [importState.view])
  useEffect(() => setLocalName(""), [importState.localSelection?.path])
  useEffect(() => {
    if (!open) {
      setCreatingLocal(false)
      setRenaming(undefined)
      setRemoving(undefined)
      setLocalName("")
      setCloneRequest({ url: "", destination: "", name: "" })
      setRenameValue("")
      setEditingWebsite(undefined)
      setWebsiteValue("")
      websiteSubmission.current = undefined
      websiteOriginId.current = undefined
      restoreWebsiteFocus.current = false
    }
  }, [open])
  useEffect(() => {
    if (removing !== undefined || !restoreRemoveFocus.current) return
    restoreRemoveFocus.current = false
    const origin = Array.from(
      document.querySelectorAll<HTMLButtonElement>("[data-remove-blog-id]"),
    ).find((button) => button.dataset.removeBlogId === removeOriginId.current)
    origin?.focus()
  }, [removing])
  useEffect(() => {
    if (editingWebsite !== undefined || !restoreWebsiteFocus.current) return
    restoreWebsiteFocus.current = false
    if (!open || view !== "list") return
    const origin = Array.from(
      busyFocus.current?.querySelectorAll<HTMLButtonElement>("[data-edit-website-id]") ?? [],
    ).find((button) => button.dataset.editWebsiteId === websiteOriginId.current)
    origin?.focus()
  }, [editingWebsite, open, view])
  useEffect(() => {
    const submission = websiteSubmission.current
    if (!submission) return
    if (importState.busy) {
      submission.sawBusy = true
      return
    }
    if (!submission.sawBusy) return
    if (importState.error) {
      websiteSubmission.current = undefined
    } else if (registry !== submission.registry) {
      websiteSubmission.current = undefined
      restoreWebsiteFocus.current = true
      setEditingWebsite(undefined)
      setWebsiteValue("")
    }
  }, [importState.busy, importState.error, registry])

  if (!open) return null
  const busy = importState.busy
  const selection = importState.localSelection
  const selectedCanonicalPath =
    selection?.inspection.valid === true ? selection.inspection.canonicalPath : undefined
  const duplicate = selectedCanonicalPath
    ? registry.blogs.find(
        (blog) =>
          blog.id !== recoveryBlogId &&
          blog.canonicalPath.toLocaleLowerCase() === selectedCanonicalPath.toLocaleLowerCase(),
      )
    : undefined

  return (
    <ModalShell
      labelId="blog-manager-title"
      className="blog-manager-dialog"
      initialFocus={busy || registryRecovery ? busyFocus : closeButton}
      closeDisabled={busy}
      onClose={onClose}
    >
      <header className="blog-manager-header">
        <div>
          <span className="eyebrow">Knowledge Garden Publisher</span>
          <h2 id="blog-manager-title">
            {recoveryBlogId || registryRecovery ? "博客恢复" : "管理博客"}
          </h2>
        </div>
        {!recoveryBlogId && !registryRecovery ? (
          <button
            ref={closeButton}
            type="button"
            className="icon-button"
            aria-label="关闭博客管理"
            disabled={busy}
            onClick={onClose}
          >
            <X size={17} aria-hidden="true" />
          </button>
        ) : null}
      </header>

      <div
        ref={busyFocus}
        className="blog-manager-body"
        role={busy ? "group" : undefined}
        aria-label={busy ? "博客操作进行中" : undefined}
        tabIndex={busy ? 0 : -1}
      >
        {importState.error ? (
          <p role="alert" className="blog-manager-error">
            {importState.error}
          </p>
        ) : null}
        {creatingLocal && onCreateLocal ? (
          <CreateLocalBlogForm
            busy={busy}
            onBack={() => setCreatingLocal(false)}
            onCreate={async (request) => {
              if (await onCreateLocal(request)) {
                setView("list")
                setCreatingLocal(false)
              }
            }}
          />
        ) : view === "list" ? (
          <BlogList
            registry={registry}
            busy={busy}
            renaming={renaming}
            renameValue={renameValue}
            removing={removing}
            editingWebsite={editingWebsite}
            websiteValue={websiteValue}
            onWebsiteValue={setWebsiteValue}
            onStartWebsite={(id) => {
              if (busy) return
              const blog = registry.blogs.find((entry) => entry.id === id)
              websiteOriginId.current = id
              websiteSubmission.current = undefined
              setEditingWebsite(id)
              setWebsiteValue(blog?.website.source === "manual" ? blog.website.url : "")
            }}
            onSaveWebsite={(id) => {
              if (busy) return
              websiteSubmission.current = { registry, sawBusy: false }
              onUpdateWebsite(id, websiteValue.trim() || null)
            }}
            onCancelWebsite={() => {
              if (busy) return
              websiteSubmission.current = undefined
              restoreWebsiteFocus.current = true
              setEditingWebsite(undefined)
              setWebsiteValue("")
            }}
            onOpenLink={onOpenLink}
            onStartRename={(id, name) => {
              setRenaming(id)
              setRenameValue(name)
            }}
            onRenameValue={setRenameValue}
            onSaveRename={(id) => {
              const name = renameValue.trim()
              if (busy || !name) return
              onRename(id, name)
              setRenaming(undefined)
            }}
            onOpenFolder={onOpenFolder}
            onStartRemove={(id) => {
              removeOriginId.current = id
              setRemoving(id)
            }}
            onCancelRemove={() => {
              restoreRemoveFocus.current = true
              setRemoving(undefined)
            }}
            onRemove={(id) => {
              onRemove(id)
              setRemoving(undefined)
            }}
            onSwitch={onSwitch}
            recoveryBlogId={recoveryBlogId}
            onRecover={onChooseLocal}
          />
        ) : view === "local" ? (
          <section className="blog-import-view" aria-label="添加本地博客">
            {!registryRecovery ? (
              <ViewBack disabled={busy} onClick={() => setView("list")} />
            ) : null}
            <div>
              <h3>添加本地博客</h3>
              <p>选择现有的 Quartz、Hugo、Hexo、Jekyll 或 Astro 博客文件夹。</p>
            </div>
            {!selection ? (
              <button
                type="button"
                className="primary-button"
                disabled={busy}
                onClick={onChooseLocal}
              >
                <FolderPlus size={15} aria-hidden="true" /> 选择文件夹
              </button>
            ) : (
              <div className="blog-candidate-card">
                <code>{selection.path}</code>
                {selection.inspection.valid && selection.inspection.framework ? (
                  <p>
                    已识别 {nativeBlogFrameworkNames[selection.inspection.framework]}。
                    本地预览会使用该项目的构建工具，请选择你信任的项目。
                  </p>
                ) : null}
                {!selection.inspection.valid ? (
                  <p role="alert" className="blog-manager-error">
                    {selection.inspection.message}
                  </p>
                ) : duplicate ? (
                  <>
                    <p role="status">这个文件夹已经添加为“{duplicate.name}”。</p>
                    <button
                      type="button"
                      className="primary-button"
                      disabled={busy || duplicate.id === registry.activeBlogId}
                      onClick={() => onSwitch(duplicate.id)}
                    >
                      切换到 {duplicate.name}
                    </button>
                  </>
                ) : selection.inspection.needsInstall ? (
                  <>
                    <p role="status">博客结构有效，但需要安装依赖后才能使用。</p>
                    <button
                      type="button"
                      className="primary-button"
                      disabled={busy}
                      onClick={() => onInstall(selection.path)}
                    >
                      安装依赖
                    </button>
                  </>
                ) : recoveryBlogId && onRelocate ? (
                  <button
                    type="button"
                    className="primary-button"
                    disabled={busy}
                    onClick={() => onRelocate(recoveryBlogId, selection.path)}
                  >
                    更新博客位置
                  </button>
                ) : (
                  <form
                    onSubmit={(event) => {
                      event.preventDefault()
                      const name = localName.trim()
                      if (!busy && name) onAddLocal({ path: selection.path, name })
                    }}
                  >
                    <label>
                      显示名称
                      <input
                        value={localName}
                        maxLength={80}
                        disabled={busy}
                        onChange={(event) => setLocalName(event.currentTarget.value)}
                      />
                    </label>
                    <button
                      type="submit"
                      className="primary-button"
                      disabled={busy || !localName.trim()}
                    >
                      {registryRecovery ? "恢复此博客" : "添加此博客"}
                    </button>
                  </form>
                )}
              </div>
            )}
          </section>
        ) : (
          <section className="blog-import-view" aria-label="从 GitHub 下载">
            <ViewBack disabled={busy} onClick={() => setView("list")} />
            <div>
              <h3>从 GitHub 下载</h3>
              <p>支持 GitHub HTTPS 或 SSH 地址。登录由系统 Git Credential Manager 处理。</p>
            </div>
            <form
              className="blog-clone-form"
              onSubmit={(event) => {
                event.preventDefault()
                if (!busy && cloneRequest.url.trim() && cloneRequest.destination.trim()) {
                  onClone({
                    url: cloneRequest.url.trim(),
                    destination: cloneRequest.destination.trim(),
                    name: cloneRequest.name?.trim() ?? "",
                  })
                }
              }}
            >
              <label>
                GitHub 仓库地址
                <input
                  value={cloneRequest.url}
                  placeholder="https://github.com/owner/repository.git"
                  disabled={busy}
                  onChange={(event) => {
                    const url = event.currentTarget.value
                    setCloneRequest((current) => ({ ...current, url }))
                  }}
                />
              </label>
              <label>
                保存位置
                <input
                  value={cloneRequest.destination}
                  placeholder={String.raw`D:\Blogs\repository`}
                  disabled={busy}
                  onChange={(event) => {
                    const destination = event.currentTarget.value
                    setCloneRequest((current) => ({ ...current, destination }))
                  }}
                />
              </label>
              <label>
                显示名称（可选）
                <input
                  value={cloneRequest.name}
                  maxLength={80}
                  disabled={busy}
                  onChange={(event) => {
                    const name = event.currentTarget.value
                    setCloneRequest((current) => ({ ...current, name }))
                  }}
                />
              </label>
              <button
                type="submit"
                className="primary-button"
                disabled={busy || !cloneRequest.url.trim() || !cloneRequest.destination.trim()}
              >
                <GitFork size={15} aria-hidden="true" /> 开始下载
              </button>
            </form>
            <ImportProgress progress={importState.progress} />
            {busy && onCancelImport ? (
              <button type="button" className="secondary-button" onClick={onCancelImport}>
                取消导入
              </button>
            ) : null}
          </section>
        )}
      </div>

      {!creatingLocal && (registryRecovery || recoveryBlogId) && onCreateLocal ? (
        <footer className="blog-manager-footer">
          <button type="button" className="primary-button" disabled={busy} onClick={() => setCreatingLocal(true)}>
            <FolderPlus size={15} aria-hidden="true" /> 新建本地博客
          </button>
        </footer>
      ) : null}

      {!creatingLocal && registryRecovery && onRetryRecovery ? (
        <footer className="blog-manager-footer">
          <button
            type="button"
            className="secondary-button"
            disabled={busy}
            onClick={onRetryRecovery}
          >
            重新读取博客列表
          </button>
        </footer>
      ) : null}

      {!creatingLocal && view === "list" && !recoveryBlogId && !registryRecovery ? (
        <footer className="blog-manager-footer">
          {onCreateLocal ? (
            <button type="button" className="primary-button" disabled={busy} onClick={() => setCreatingLocal(true)}>
              <FolderPlus size={15} aria-hidden="true" /> 新建本地博客
            </button>
          ) : null}
          <button
            type="button"
            className="secondary-button"
            disabled={busy}
            onClick={onChooseLocal}
          >
            <FolderPlus size={15} aria-hidden="true" /> 添加本地博客
          </button>
          <button
            type="button"
            className="secondary-button"
            disabled={busy}
            onClick={() => setView("clone")}
          >
            <GitFork size={15} aria-hidden="true" /> 从 GitHub 下载
          </button>
        </footer>
      ) : null}
      {!creatingLocal && onOpenWordPress ? (
        <footer className="blog-manager-footer">
          <button className="secondary-button" type="button" disabled={busy} onClick={onOpenWordPress}>
            连接 WordPress 站点
          </button>
        </footer>
      ) : null}
    </ModalShell>
  )
}

function CreateLocalBlogForm({
  busy,
  onBack,
  onCreate,
}: {
  readonly busy: boolean
  readonly onBack: () => void
  readonly onCreate: (request: BlogCreateLocalRequest) => Promise<void>
}): React.JSX.Element {
  const [framework, setFramework] = useState<BlogCreateLocalRequest["framework"]>("quartz")
  const [name, setName] = useState("")
  const [slug, setSlug] = useState("")
  const slugHelpId = useId()

  return (
    <section className="blog-import-view" aria-label="新建本地博客">
      <ViewBack disabled={busy} onClick={onBack} />
      <div>
        <h3>新建本地博客</h3>
        <p>在选定位置创建一个新文件夹，内含博客项目和一篇入门笔记。</p>
      </div>
      <form className="blog-clone-form" onSubmit={(event) => {
        event.preventDefault()
        if (!busy && name.trim()) void onCreate({ framework, name: name.trim(), slug })
      }}>
        <label>
          博客类型
          <select
            value={framework}
            disabled={busy}
            onChange={(event) => setFramework(event.currentTarget.value as BlogCreateLocalRequest["framework"])}
          >
            {Object.entries(localFrameworkNames).map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </select>
        </label>
        <label>
          显示名称
          <input value={name} maxLength={80} disabled={busy} required onChange={(event) => setName(event.currentTarget.value)} />
        </label>
        <label>
          英文文件夹名
          <input
            value={slug}
            placeholder="my-blog"
            maxLength={64}
            pattern="[a-z0-9]+(?:\x2d[a-z0-9]+)*"
            aria-describedby={slugHelpId}
            disabled={busy}
            required
            onChange={(event) => setSlug(event.currentTarget.value)}
          />
        </label>
        <p id={slugHelpId}>使用小写英文字母、数字和短横线。</p>
        <button type="submit" className="primary-button" disabled={busy || !name.trim() || !slug}>
          {busy ? "正在创建…" : "选择保存位置并创建"}
        </button>
      </form>
    </section>
  )
}

function BlogList({
  registry,
  busy,
  renaming,
  renameValue,
  removing,
  editingWebsite,
  websiteValue,
  onWebsiteValue,
  onStartWebsite,
  onSaveWebsite,
  onCancelWebsite,
  onOpenLink,
  onStartRename,
  onRenameValue,
  onSaveRename,
  onOpenFolder,
  onStartRemove,
  onCancelRemove,
  onRemove,
  onSwitch,
  recoveryBlogId,
  onRecover,
}: {
  readonly registry: BlogRegistryView
  readonly busy: boolean
  readonly renaming?: string
  readonly renameValue: string
  readonly removing?: string
  readonly editingWebsite?: string
  readonly websiteValue: string
  readonly onWebsiteValue: (value: string) => void
  readonly onStartWebsite: (id: string) => void
  readonly onSaveWebsite: (id: string) => void
  readonly onCancelWebsite: () => void
  readonly onOpenLink: BlogManagerProps["onOpenLink"]
  readonly onStartRename: (id: string, name: string) => void
  readonly onRenameValue: (value: string) => void
  readonly onSaveRename: (id: string) => void
  readonly onOpenFolder: (id: string) => void
  readonly onStartRemove: (id: string) => void
  readonly onCancelRemove: () => void
  readonly onRemove: (id: string) => void
  readonly onSwitch: (id: string) => void
  readonly recoveryBlogId?: string
  readonly onRecover: () => void
}): React.JSX.Element {
  const addressPrefix = useId()
  return (
    <div className="blog-manager-list">
      {registry.blogs.map((blog) => {
        const current = blog.id === registry.activeBlogId
        return (
          <article
            key={blog.id}
            className="blog-manager-card"
            aria-label={`${blog.name}${current ? "，当前博客" : ""}`}
          >
            <div className="blog-manager-card-heading">
              <div>
                <strong>{blog.name}</strong>
                {current ? (
                  <span className="current-blog-badge">
                    <Check size={12} aria-hidden="true" /> 当前博客
                  </span>
                ) : null}
              </div>
            </div>
            <BlogAddressRows
              blog={blog}
              idPrefix={`${addressPrefix}-${blog.id}`}
              disabled={busy}
              onOpenLink={(kind) => onOpenLink(blog.id, kind)}
            />
            <button
              type="button"
              className="secondary-button blog-website-edit"
              aria-label={`编辑 ${blog.name} 的网站地址`}
              data-edit-website-id={blog.id}
              disabled={busy}
              onClick={() => onStartWebsite(blog.id)}
            >
              <Pencil size={14} aria-hidden="true" /> 编辑网站地址
            </button>
            {editingWebsite === blog.id ? (
              <form
                className="blog-website-form"
                onSubmit={(event) => {
                  event.preventDefault()
                  if (!busy) onSaveWebsite(blog.id)
                }}
              >
                {blog.website.source === "quartz" ? (
                  <p>当前自动读取：{blog.website.url}</p>
                ) : blog.website.source === "unconfigured" ? (
                  <p>尚未配置网站地址。可以输入网站地址，或在 Quartz 配置中设置 baseUrl。</p>
                ) : null}
                <label>
                  网站地址
                  <input
                    autoFocus
                    value={websiteValue}
                    disabled={busy}
                    aria-describedby={`${addressPrefix}-${blog.id}-website-help`}
                    onChange={(event) => onWebsiteValue(event.currentTarget.value)}
                  />
                </label>
                <p id={`${addressPrefix}-${blog.id}-website-help`}>
                  留空保存可清除手动地址，恢复自动读取。
                </p>
                <button type="submit" className="primary-button" disabled={busy}>
                  保存网站地址
                </button>
                <button
                  type="button"
                  className="secondary-button"
                  disabled={busy}
                  aria-label="取消编辑网站地址"
                  onClick={onCancelWebsite}
                >
                  取消
                </button>
              </form>
            ) : null}
            {renaming === blog.id ? (
              <form
                className="blog-rename-form"
                onSubmit={(event) => {
                  event.preventDefault()
                  onSaveRename(blog.id)
                }}
              >
                <label>
                  博客名称
                  <input
                    autoFocus
                    value={renameValue}
                    maxLength={80}
                    disabled={busy}
                    onChange={(event) => onRenameValue(event.currentTarget.value)}
                  />
                </label>
                <button
                  type="submit"
                  className="secondary-button"
                  disabled={busy || !renameValue.trim()}
                >
                  保存名称
                </button>
              </form>
            ) : null}
            {removing === blog.id ? (
              <RemoveConfirmation
                id={blog.id}
                name={blog.name}
                busy={busy}
                onCancel={onCancelRemove}
                onConfirm={() => onRemove(blog.id)}
              />
            ) : (
              <div className="blog-manager-card-actions">
                {blog.id === recoveryBlogId ? (
                  <button
                    type="button"
                    className="primary-button"
                    disabled={busy}
                    onClick={onRecover}
                  >
                    重新定位 {blog.name}
                  </button>
                ) : null}
                {!current ? (
                  <button
                    type="button"
                    className="primary-button"
                    disabled={busy}
                    onClick={() => onSwitch(blog.id)}
                  >
                    切换到 {blog.name}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="secondary-button"
                  disabled={busy}
                  aria-label={`重命名 ${blog.name}`}
                  onClick={() => onStartRename(blog.id, blog.name)}
                >
                  <Pencil size={14} aria-hidden="true" /> 重命名
                </button>
                <button
                  type="button"
                  className="secondary-button"
                  disabled={busy}
                  aria-label={`打开 ${blog.name} 文件夹`}
                  onClick={() => onOpenFolder(blog.id)}
                >
                  <ExternalLink size={14} aria-hidden="true" /> 打开文件夹
                </button>
                <button
                  type="button"
                  className="secondary-button blog-remove-button"
                  disabled={busy || current}
                  aria-label={`从列表移除 ${blog.name}`}
                  data-remove-blog-id={blog.id}
                  onClick={() => onStartRemove(blog.id)}
                >
                  <Trash2 size={14} aria-hidden="true" /> 移除
                </button>
              </div>
            )}
          </article>
        )
      })}
    </div>
  )
}

function RemoveConfirmation({
  id,
  name,
  busy,
  onCancel,
  onConfirm,
}: {
  readonly id: string
  readonly name: string
  readonly busy: boolean
  readonly onCancel: () => void
  readonly onConfirm: () => void
}): React.JSX.Element {
  const cancel = useRef<HTMLButtonElement>(null)
  useEffect(() => cancel.current?.focus(), [])
  const titleId = `remove-blog-${id}-title`
  const descriptionId = `remove-blog-${id}-description`
  return (
    <div
      className="blog-remove-confirm"
      role="alertdialog"
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || busy) return
        event.preventDefault()
        event.stopPropagation()
        onCancel()
      }}
    >
      <strong id={titleId}>确认移除 {name}</strong>
      <div id={descriptionId}>
        <p>只会从应用列表中移除“{name}”。</p>
        <small>不会删除本地文件、Git 记录或 GitHub 仓库。</small>
      </div>
      <div>
        <button
          ref={cancel}
          type="button"
          className="secondary-button"
          disabled={busy}
          onClick={onCancel}
        >
          取消
        </button>
        <button type="button" className="danger-button" disabled={busy} onClick={onConfirm}>
          确认移除 {name}
        </button>
      </div>
    </div>
  )
}

function ViewBack({
  disabled,
  onClick,
}: {
  readonly disabled: boolean
  readonly onClick: () => void
}): React.JSX.Element {
  return (
    <button
      type="button"
      className="blog-view-back"
      aria-label="返回博客列表"
      disabled={disabled}
      onClick={onClick}
    >
      <ArrowLeft size={16} aria-hidden="true" /> 返回
    </button>
  )
}

function ImportProgress({
  progress,
}: {
  readonly progress?: BlogImportProgress
}): React.JSX.Element | null {
  if (!progress) return null
  const currentIndex = importPhases.findIndex(([phase]) => phase === progress.phase)
  return (
    <div className="blog-import-progress" role="status" aria-label="导入进度" aria-live="polite">
      <ol>
        {importPhases.map(([phase, label], index) => (
          <li
            key={phase}
            className={
              phase === progress.phase ? "current" : index < currentIndex ? "complete" : undefined
            }
            aria-current={phase === progress.phase ? "step" : undefined}
            data-state={
              phase === progress.phase ? "current" : index < currentIndex ? "complete" : "pending"
            }
          >
            {label}
          </li>
        ))}
      </ol>
      <p>{progress.message}</p>
    </div>
  )
}
