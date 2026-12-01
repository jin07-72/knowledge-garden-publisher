import { useEffect, useRef, useState } from "react"
import { Monitor, RefreshCw, TriangleAlert } from "lucide-react"
import type { NoteSummary, PreviewStatus } from "../../../shared/contracts"
import { useUiText } from "../uiLanguage"
import { HistoryView, type HistorySnapshot } from "./HistoryView"
import { LocalNotePreview } from "./PrivateNotePreview"
import { nativeBlogFrameworkNames, type NativeBlogFramework } from "../../../shared/appearance"
import {
  revealPreviewSelection,
  type PreviewNavigationRequest,
  type PreviewNavigationResult,
} from "../previewNavigation"

type PreviewTab = "note" | "site" | "public" | "history"

interface PreviewPaneProps {
  readonly note?: NoteSummary
  readonly markdown?: string
  readonly preview: PreviewStatus
  readonly nativeFramework?: NativeBlogFramework
  readonly onStartPreview?: () => void
  readonly publicWebsiteUrl?: string
  readonly onLoadHistory: (requestId: string) => Promise<HistorySnapshot>
  readonly onCancelHistory: (requestId: string) => Promise<void>
  readonly onOpenHistoryLink: (url: string) => Promise<void>
  readonly onClearPublicCache: () => Promise<void>
  readonly navigation?: PreviewNavigationRequest
  readonly onNavigationResult?: (requestId: number, result: PreviewNavigationResult) => void
  readonly onRevealExactPreview?: (
    request: PreviewNavigationRequest,
    url: string,
  ) => Promise<PreviewNavigationResult>
}

export function PreviewPane({
  note,
  markdown,
  preview,
  nativeFramework,
  onStartPreview,
  publicWebsiteUrl,
  onLoadHistory,
  onCancelHistory,
  onOpenHistoryLink,
  onClearPublicCache,
  navigation,
  onNavigationResult,
  onRevealExactPreview,
}: PreviewPaneProps): React.JSX.Element {
  const t = useUiText()
  const [tab, setTab] = useState<PreviewTab>("note")
  const [exactPreviewLoad, setExactPreviewLoad] = useState(0)
  const [nativeSiteGeneration, setNativeSiteGeneration] = useState(0)
  const fallbackArticle = useRef<HTMLElement>(null)
  const latestNavigationId = useRef<number | undefined>(undefined)
  const navigationCleanup = useRef<(() => void) | undefined>(undefined)
  const navigationTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const retriedExactNavigationId = useRef<number | undefined>(undefined)
  const [publicRefresh, setPublicRefresh] = useState(() => Date.now().toString(36))
  const refreshPublicSite = (): void => {
    if (!publicWebsiteUrl) return
    void onClearPublicCache()
      .catch(() => undefined)
      .then(() => setPublicRefresh(Date.now().toString(36)))
  }
  const publicUrl = (() => {
    if (!publicWebsiteUrl) return undefined
    try {
      const url = new URL(publicWebsiteUrl)
      url.searchParams.set("refresh", publicRefresh)
      return url.toString()
    } catch {
      return undefined
    }
  })()
  const baseUrl =
    preview.state === "ready" || preview.state === "building" || (nativeFramework && preview.state === "error")
      ? (preview.url ?? preview.lastSuccessfulUrl)
      : undefined
  const noteUrl = (() => {
    if (!note || !baseUrl || nativeFramework) return undefined
    try {
      const base = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`
      return new URL(
        `${encodeURIComponent(note.domain)}/${encodeURIComponent(note.slug)}`,
        base,
      ).toString()
    } catch {
      return undefined
    }
  })()
  useEffect(() => {
    if (nativeFramework && preview.state === "ready") setNativeSiteGeneration(preview.generation)
  }, [nativeFramework, preview.state, preview.generation])
  const frameworkName = nativeFramework ? nativeBlogFrameworkNames[nativeFramework] : "Quartz"

  useEffect(() => {
    if (!navigation) return
    latestNavigationId.current = navigation.id
    retriedExactNavigationId.current = undefined
    setTab("note")
  }, [navigation])

  useEffect(() => {
    if (!navigation || tab !== "note" || navigation.documentPath !== note?.path) return
    let active = true
    navigationCleanup.current?.()
    navigationCleanup.current = undefined
    if (navigationTimer.current) clearTimeout(navigationTimer.current)
    navigationTimer.current = undefined

    const report = (result: PreviewNavigationResult): void => {
      if (!active || latestNavigationId.current !== navigation.id) return
      onNavigationResult?.(navigation.id, result)
    }

    if (noteUrl) {
      if (!onRevealExactPreview) report("not-ready")
      else {
        void onRevealExactPreview(navigation, noteUrl).then(report, () => report("not-ready"))
      }
    } else if (fallbackArticle.current) {
      const outcome = revealPreviewSelection(fallbackArticle.current, navigation)
      navigationCleanup.current = outcome.cleanup
      report(outcome.result)
      if (outcome.cleanup) {
        navigationTimer.current = setTimeout(() => {
          outcome.cleanup?.()
          if (navigationCleanup.current === outcome.cleanup) navigationCleanup.current = undefined
          navigationTimer.current = undefined
        }, 2_000)
      }
    } else report("not-ready")

    return () => {
      active = false
    }
  }, [
    exactPreviewLoad,
    navigation,
    note?.path,
    noteUrl,
    onNavigationResult,
    onRevealExactPreview,
    tab,
  ])

  useEffect(
    () => () => {
      navigationCleanup.current?.()
      if (navigationTimer.current) clearTimeout(navigationTimer.current)
    },
    [],
  )

  const tabs: readonly { id: PreviewTab; label: string }[] = [
    { id: "note", label: t("当前笔记", "Current note") },
    { id: "site", label: t("全站本地", "Local site") },
    { id: "public", label: t("线上公开站", "Live site") },
    ...(!nativeFramework ? [{ id: "history" as const, label: t("历史", "History") }] : []),
  ]

  return (
    <section className="preview-pane pane" aria-label={t("本地预览", "Local preview")} role="region">
      <header className="preview-header">
        <div>
          <span className="eyebrow">{t("本地 Markdown", "Local Markdown")}</span>
          <h2>{t("当前笔记预览", "Current note preview")}</h2>
        </div>
        <span className={`preview-chip preview-${preview.state}`}>
          {preview.state === "ready" ? t("实时", "Live") : preview.state === "building" ? t("重建中", "Rebuilding") : t("状态", "Status")}
        </span>
      </header>
      <div className="preview-tabs" role="tablist" aria-label={t("预览目标", "Preview target")}>
        {tabs.map((item) => (
          <button
            key={item.id}
            id={`preview-tab-${item.id}`}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            aria-controls={`preview-panel-${item.id}`}
            tabIndex={tab === item.id ? 0 : -1}
            onClick={() => {
              if (item.id === "public" && publicUrl) refreshPublicSite()
              setTab(item.id)
            }}
            onKeyDown={(event) => {
              if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return
              event.preventDefault()
              const current = tabs.findIndex((candidate) => candidate.id === tab)
              const next =
                tabs[(current + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length]
              setTab(next.id)
              document.getElementById(`preview-tab-${next.id}`)?.focus()
            }}
          >
            {item.label}
          </button>
        ))}
      </div>
      <div
        className="preview-canvas"
        id={`preview-panel-${tab}`}
        role="tabpanel"
        aria-labelledby={`preview-tab-${tab}`}
      >
        {(tab === "note" || tab === "site") && preview.state === "building" ? (
          <div className="preview-banner preview-building" role="status">
            {t("正在重建；当前显示上次成功版本。", "Rebuilding. Showing the last successful build.")}
          </div>
        ) : null}
        {(tab === "site" || (nativeFramework && tab === "note")) && preview.state === "error" ? (
          <div className="preview-banner" role="alert">
            <TriangleAlert size={16} />
            {preview.error?.message ?? t(`${frameworkName} 预览暂时不可用。`, `${frameworkName} preview is temporarily unavailable.`)}
            {nativeFramework && onStartPreview ? (
              <button type="button" onClick={onStartPreview}>{t("重新构建", "Rebuild")}</button>
            ) : null}
          </div>
        ) : null}
        {tab === "note" && note && noteUrl ? (
          <div className="local-note-preview-shell" aria-label={t(`${note.title}的本地预览`, `Local preview of ${note.title}`)}>
            {note.visibility === "private" ? (
              <div className="local-note-preview-banner">
                <strong>{t("私密笔记不会映射到公开网址", "Private notes have no public URL")}</strong>
                <span>{t("仅在这台电脑上预览，不会发布。", "This preview is available only on this computer.")}</span>
              </div>
            ) : null}
            <iframe
              title={t(`${note.title}的 Quartz 精确预览`, `Quartz preview of ${note.title}`)}
              src={noteUrl}
              sandbox="allow-same-origin allow-scripts"
              onLoad={() => {
                if (
                  navigation &&
                  latestNavigationId.current === navigation.id &&
                  retriedExactNavigationId.current !== navigation.id
                ) {
                  retriedExactNavigationId.current = navigation.id
                  setExactPreviewLoad((current) => current + 1)
                }
              }}
            />
          </div>
        ) : null}
        {tab === "note" && note && !noteUrl ? (
          <div className="local-note-preview-shell" aria-label={t(`${note.title}的备用预览`, `Fallback preview of ${note.title}`)}>
            <div className="local-note-preview-banner local-note-preview-fallback">
              <strong>{nativeFramework ? t("Markdown 正文预览", "Markdown preview") : t("Quartz 暂不可用，当前显示简化预览", "Showing a simplified preview while Quartz is unavailable")}</strong>
              <span>{nativeFramework ? t("在「全站本地」查看博客主题和站点导航。", "Open Local site to see your blog theme and navigation.") : t("本地预览恢复后会自动显示博客的完整样式。", "The full blog style will appear when the local preview is available.")}</span>
            </div>
            <LocalNotePreview
              markdown={markdown}
              title={note.title}
              privateNote={!nativeFramework && note.visibility === "private"}
              articleRef={fallbackArticle}
            />
          </div>
        ) : null}
        {tab === "note" && !note ? (
          <div className="empty-state">
            <Monitor size={28} />
            <strong>{t("等待本地预览", "Waiting for a local preview")}</strong>
            <span>{t("选择笔记后，这里显示当前本地 Markdown 内容。", "Select a note to preview its Markdown here.")}</span>
          </div>
        ) : null}
        {tab === "site" && baseUrl ? (
          <iframe
            key={nativeFramework ? nativeSiteGeneration : undefined}
            title={t(`${frameworkName} 本地全站预览`, `Local ${frameworkName} site preview`)}
            src={baseUrl}
            sandbox="allow-same-origin allow-scripts"
          />
        ) : null}
        {tab === "site" && !baseUrl ? (
          <div className="empty-state">
            <strong>{t("本地全站尚未就绪", "The local site is not ready")}</strong>
            {nativeFramework && preview.state === "stopped" && onStartPreview ? (
              <>
                <span>{t(`启动时会运行此项目的 ${frameworkName} 构建，请确认你信任该项目。`, `Starting the preview runs the ${frameworkName} build. Only continue if you trust this project.`)}</span>
                <button className="secondary-button" type="button" onClick={onStartPreview}>
                  {t("启动本地预览", "Start local preview")}
                </button>
              </>
            ) : null}
          </div>
        ) : null}
        {tab === "public" && publicUrl ? (
          <div className="local-note-preview-shell">
            <div className="public-preview-notice">
              <TriangleAlert size={16} aria-hidden="true" />
              <div className="public-preview-notice-copy">
                <strong>{t("线上内容可能受浏览器缓存影响", "The live site may show cached content")}</strong>
                <span>{t("如果刚完成发布，请刷新后再检查。", "Refresh after publishing to see the latest content.")}</span>
              </div>
              <button className="public-preview-refresh" type="button" onClick={refreshPublicSite}>
                <RefreshCw size={14} aria-hidden="true" />
                {t("刷新线上站", "Refresh live site")}
              </button>
            </div>
            <iframe
              key={publicRefresh}
              title={t("线上公开站", "Live site")}
              src={publicUrl}
              sandbox="allow-same-origin allow-scripts"
            />
          </div>
        ) : null}
        {tab === "public" && !publicUrl ? (
          <div className="empty-state">
            <Monitor size={28} />
            <strong>{t("请在管理博客中配置网站地址", "Configure a website address in Manage blogs")}</strong>
            <span>{t("配置后，这里会显示当前博客的线上公开站。", "The live site for this blog will appear here once configured.")}</span>
          </div>
        ) : null}
        {tab === "history" ? (
          <HistoryView
            loadHistory={onLoadHistory}
            cancelHistory={onCancelHistory}
            openExternal={onOpenHistoryLink}
          />
        ) : null}
      </div>
    </section>
  )
}
