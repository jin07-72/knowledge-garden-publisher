import { useEffect, useMemo, useRef, useState } from "react"
import { FilePlus2, Search, X } from "lucide-react"
import { supportsNativeArticleManagement, type NativeBlogFramework } from "../../../shared/appearance"
import type {
  DomainSummary,
  NoteCreateRequest,
  NoteSummary,
  Visibility,
} from "../../../shared/contracts"
import { useUiText } from "../uiLanguage"
import { ModalShell } from "./ModalShell"

type DomainFilter = NoteSummary["domain"] | null
type VisibilityFilter = Visibility | "all"

interface NoteSidebarProps {
  readonly notes: readonly NoteSummary[]
  readonly domains: readonly DomainSummary[]
  readonly loadState: "loading" | "ready" | "error"
  readonly message: string
  readonly selectedPath?: string
  readonly onSelect: (path: string) => void
  readonly onCreate: (request: NoteCreateRequest) => Promise<string | undefined>
  readonly nativeFramework?: NativeBlogFramework
  readonly defaultNoteVisibility?: Visibility
  readonly onRetry: () => void
  readonly focusTarget?: React.RefObject<HTMLButtonElement | null>
  readonly separator?: React.ReactNode
}

export function shanghaiCalendarDate(date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date)
  const value = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((part) => part.type === type)?.value ?? ""
  return `${value("year")}-${value("month")}-${value("day")}`
}

function NewNoteDialog({
  onClose,
  onCreate,
  domains,
  nativeFramework,
  initialVisibility,
}: {
  readonly onClose: () => void
  readonly onCreate: NoteSidebarProps["onCreate"]
  readonly domains: readonly DomainSummary[]
  readonly nativeFramework?: NativeBlogFramework
  readonly initialVisibility: Visibility
}): React.JSX.Element {
  const t = useUiText()
  const [title, setTitle] = useState("")
  const [slug, setSlug] = useState("new-note")
  const [description, setDescription] = useState("")
  const [tags, setTags] = useState("")
  const [domain, setDomain] = useState<NoteSummary["domain"]>(domains[0]?.slug ?? "")
  const [visibility, setVisibility] = useState(initialVisibility)
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const titleInput = useRef<HTMLInputElement>(null)
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  useEffect(() => {
    setDomain((current) =>
      domains.some((candidate) => candidate.slug === current) ? current : (domains[0]?.slug ?? ""),
    )
  }, [domains])

  const submit = async (event: React.FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (busy) return
    if (!title.trim() || !slug.trim()) return
    setBusy(true)
    setError("")
    const normalizedDescription = description.trim() || "无"
    const normalizedTags = tags
      .split(/[,，]/)
      .map((tag) => tag.trim())
      .filter(Boolean)
    const requestTags = normalizedTags.length > 0 ? normalizedTags : ["无"]
    let result: string | undefined
    try {
      result = await onCreate({
        title: title.trim(),
        slug: slug.trim(),
        domain: nativeFramework ? "articles" : domain,
        visibility,
        date: shanghaiCalendarDate(),
        description: normalizedDescription,
        tags: requestTags,
        body: `# ${title.trim()}\n`,
      })
    } catch (caught) {
      if (!mounted.current) return
      setBusy(false)
      setError(caught instanceof Error ? caught.message : t("无法创建笔记，请稍后重试。", "Could not create the note. Try again later."))
      return
    }
    if (!mounted.current) return
    setBusy(false)
    if (result) setError(result)
    else onClose()
  }

  return (
    <ModalShell
      labelId="new-note-title"
      className="new-note-dialog"
      initialFocus={titleInput}
      closeDisabled={busy}
      onClose={() => {
        if (!busy) onClose()
      }}
    >
      <header>
        <h2 id="new-note-title">{t("新建笔记", "New note")}</h2>
        <button
          type="button"
          className="icon-button"
          aria-label={t("关闭", "Close")}
          onClick={onClose}
          disabled={busy}
        >
          <X size={18} />
        </button>
      </header>
      <form onSubmit={(event) => void submit(event)}>
        <label>
          {t("标题", "Title")}
          <input
            ref={titleInput}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            required
          />
        </label>
        <label>
          {t("文件名", "File name")}
          <input
            value={slug}
            onChange={(event) => setSlug(event.target.value)}
            required
            pattern="[a-z0-9][a-z0-9-]*"
          />
        </label>
        <div className="new-note-field">
          <label htmlFor="new-note-description">{t("描述", "Description")}</label>
          <input
            id="new-note-description"
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            aria-describedby="new-note-description-hint"
          />
          <small id="new-note-description-hint" className="form-hint">
            {t("不填写默认为无", "Leave blank for no description")}
          </small>
        </div>
        <div className="new-note-field">
          <label htmlFor="new-note-tags">{t("标签", "Tags")}</label>
          <input
            id="new-note-tags"
            value={tags}
            onChange={(event) => setTags(event.target.value)}
            placeholder={t("用逗号分隔", "Separate with commas")}
            aria-describedby="new-note-tags-hint"
          />
          <small id="new-note-tags-hint" className="form-hint">
            {t("不填写默认为无", "Leave blank for no tags")}
          </small>
        </div>
        {!nativeFramework ? <label>
          {t("领域", "Domains")}
          <select
            value={domain}
            onChange={(event) => setDomain(event.target.value as NoteSummary["domain"])}
          >
            {domains.map((item) => (
              <option key={item.slug} value={item.slug}>
                {item.name}
              </option>
            ))}
          </select>
        </label> : null}
        {nativeFramework !== "astro" ? <fieldset>
          <legend>{nativeFramework ? t("文章状态", "Article status") : t("可见性", "Visibility")}</legend>
          <label>
            <input
              type="radio"
              name="visibility"
              value="public"
              checked={visibility === "public"}
              onChange={() => setVisibility("public")}
            />
            {nativeFramework ? t("文章", "Article") : t("公开", "Public")}
          </label>
          <label>
            <input
              type="radio"
              name="visibility"
              value="private"
              checked={visibility === "private"}
              onChange={() => setVisibility("private")}
            />
            {nativeFramework ? t("草稿", "Draft") : t("私密", "Private")}
          </label>
        </fieldset> : null}
        {error ? (
          <p className="form-error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="dialog-actions">
          <button type="button" className="secondary-button" onClick={onClose} disabled={busy}>
            {t("取消", "Cancel")}
          </button>
          <button
            type="submit"
            className="primary-button"
            disabled={busy || !title.trim() || !slug.trim() || (!nativeFramework && !domain)}
          >
            {t("创建", "Create")}
          </button>
        </div>
      </form>
    </ModalShell>
  )
}

export function NoteSidebar(props: NoteSidebarProps): React.JSX.Element {
  const t = useUiText()
  const [domain, setDomain] = useState<DomainFilter>(null)
  const [visibility, setVisibility] = useState<VisibilityFilter>("all")
  const [query, setQuery] = useState("")
  const [creating, setCreating] = useState(false)
  const createButton = useRef<HTMLButtonElement>(null)
  const visibilityLabels = props.nativeFramework
    ? { all: t("全部", "All"), public: t("文章", "Article"), private: t("草稿", "Draft") }
    : { all: t("全部可见性", "All visibility"), public: t("公开", "Public"), private: t("私密", "Private") }
  const visibilityFilters = ["all", "public", "private"] as const

  useEffect(() => {
    if (domain !== null && !props.domains.some((item) => item.slug === domain)) {
      setDomain(null)
    }
  }, [domain, props.domains])

  const closeCreate = (): void => {
    setCreating(false)
    queueMicrotask(() => createButton.current?.focus())
  }

  const filteredNotes = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase("zh-CN")
    return props.notes.filter((note) => {
      if (domain !== null && note.domain !== domain) return false
      if (visibility !== "all" && note.visibility !== visibility) return false
      return (
        !needle ||
        [note.title, note.description, note.path, ...note.tags]
          .join(" ")
          .toLocaleLowerCase("zh-CN")
          .includes(needle)
      )
    })
  }, [domain, props.notes, query, visibility])

  return (
    <nav className="sidebar pane" aria-label={t("笔记", "Notes")}>
      {props.separator}
      <div className="sidebar-heading">
        <div>
          <span className="eyebrow">{t("资料库", "Library")}</span>
          <h2>{t("笔记", "Notes")}</h2>
        </div>
        {!props.nativeFramework || supportsNativeArticleManagement(props.nativeFramework) ? <button
          ref={(node) => {
            createButton.current = node
            if (props.focusTarget) props.focusTarget.current = node
          }}
          className="new-note-button"
          type="button"
          onClick={() => setCreating(true)}
        >
          <FilePlus2 size={16} aria-hidden="true" />
          {t("新建笔记", "New note")}
        </button> : null}
      </div>
      {props.loadState === "error" ? (
        <div className="list-error" role="alert" aria-live="assertive">
          <span>{props.message || t("无法读取笔记列表", "Could not load notes")}</span>
          <button type="button" onClick={props.onRetry}>
            {t("重试", "Retry")}
          </button>
        </div>
      ) : null}
      <label className="search-field">
        <span className="sr-only">{t("搜索笔记", "Search notes")}</span>
        <Search size={15} aria-hidden="true" />
        <input
          type="search"
          aria-label={t("搜索笔记", "Search notes")}
          placeholder={t("搜索标题、标签或路径", "Search titles, tags, or paths")}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </label>
      {!props.nativeFramework ? <section className="filter-section" aria-labelledby="domain-filter-title">
        <h3 id="domain-filter-title">{t("领域", "Domains")}</h3>
        <div className="filter-list">
          {[
            { value: null, label: t("全部领域", "All domains") },
            ...props.domains.map((item) => ({ value: item.slug, label: item.name })),
          ].map((item) => (
            <button
              key={item.value === null ? "all-filter" : `domain-${item.value}`}
              type="button"
              className={domain === item.value ? "active" : ""}
              aria-pressed={domain === item.value}
              onClick={() => setDomain(item.value)}
            >
              {item.label}
            </button>
          ))}
        </div>
      </section> : null}
      <section className="filter-section" aria-labelledby="visibility-filter-title">
        <h3 id="visibility-filter-title">{props.nativeFramework ? t("文章状态", "Article status") : t("可见性", "Visibility")}</h3>
        <div className="filter-list compact">
          {visibilityFilters.map((value) => (
            <button
              key={value}
              type="button"
              className={visibility === value ? "active" : ""}
              aria-pressed={visibility === value}
              onClick={() => setVisibility(value)}
            >
              {visibilityLabels[value]}
            </button>
          ))}
        </div>
      </section>
      <div className="note-list-heading">
        <span>{t("笔记列表", "Note list")}</span>
        <span>{filteredNotes.length}</span>
      </div>
      <ul className="note-list" aria-label={t("笔记列表", "Note list")}>
        {filteredNotes.map((note) => (
          <li key={note.path}>
            <button
              type="button"
              className={`note-row ${props.selectedPath === note.path ? "selected" : ""}`}
              aria-current={props.selectedPath === note.path ? "page" : undefined}
              aria-label={`${note.title}${t("，", ", ")}${visibilityLabels[note.visibility]}`}
              onClick={() => props.onSelect(note.path)}
            >
              <span className={`note-dot ${note.visibility}`} aria-hidden="true" />
              <span className="note-copy">
                <strong>{note.title}</strong>
                <small>
                  {props.nativeFramework
                    ? note.path.replace(/^(?:content|source\/(?:_posts|_drafts)|_posts|_drafts|src\/content\/blog)\//, "")
                    : (props.domains.find((item) => item.slug === note.domain)?.name ?? note.domain) +
                      " · " + note.updatedAt.slice(0, 10)}
                </small>
              </span>
            </button>
          </li>
        ))}
        {props.loadState === "loading" ? <li className="list-message">{t("正在读取笔记…", "Loading notes…")}</li> : null}
        {props.loadState === "ready" && filteredNotes.length === 0 ? (
          <li className="list-message">{props.message || t("没有符合筛选条件的笔记", "No notes match these filters")}</li>
        ) : null}
      </ul>
      {creating ? (
        <NewNoteDialog onClose={closeCreate} onCreate={props.onCreate} domains={props.domains}
          nativeFramework={props.nativeFramework}
          initialVisibility={props.nativeFramework ? "public" : (props.defaultNoteVisibility ?? "public")} />
      ) : null}
    </nav>
  )
}
