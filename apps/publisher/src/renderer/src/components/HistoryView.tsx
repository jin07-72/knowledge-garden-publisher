import { useCallback, useEffect, useRef, useState } from "react"
import { CircleAlert, ExternalLink, LoaderCircle, RefreshCw } from "lucide-react"
import type { DeploymentHistory, DeploymentRun, GitCommit } from "../../../shared/contracts"
import { useUiText } from "../uiLanguage"

export interface HistorySnapshot {
  readonly commits: readonly GitCommit[]
  readonly deployments: DeploymentHistory
}

interface HistoryViewProps {
  readonly loadHistory: (requestId: string) => Promise<HistorySnapshot>
  readonly cancelHistory: (requestId: string) => Promise<void>
  readonly openExternal: (url: string) => Promise<void>
}

type ViewState =
  | { readonly kind: "loading" }
  | { readonly kind: "error" }
  | { readonly kind: "ready"; readonly snapshot: HistorySnapshot }

const stateLabels: Record<DeploymentRun["status"], readonly [string, string]> = {
  pending: ["等待部署", "Awaiting deployment"],
  running: ["正在部署", "Deploying"],
  succeeded: ["已部署", "Deployed"],
  failed: ["部署失败", "Deployment failed"],
  cancelled: ["部署已取消", "Deployment cancelled"],
}

let requestSequence = 0

function nextRequestId(): string {
  requestSequence += 1
  return `history-${Date.now().toString(36)}-${requestSequence.toString(36)}`
}

function dateLabel(value: string, locale: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return new Intl.DateTimeFormat(locale, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date)
}

function SafeLink({
  href,
  children,
  openExternal,
}: {
  readonly href: string
  readonly children: React.ReactNode
  readonly openExternal: (url: string) => Promise<void>
}) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      onClick={(event) => {
        event.preventDefault()
        void openExternal(href)
      }}
    >
      {children}
      <ExternalLink size={12} aria-hidden="true" />
    </a>
  )
}

export function HistoryView({
  loadHistory,
  cancelHistory,
  openExternal,
}: HistoryViewProps): React.JSX.Element {
  const t = useUiText()
  const [state, setState] = useState<ViewState>({ kind: "loading" })
  const [attempt, setAttempt] = useState(0)
  const [linkError, setLinkError] = useState(false)
  const openAttempt = useRef(0)
  const retry = useCallback(() => {
    openAttempt.current += 1
    setLinkError(false)
    setState({ kind: "loading" })
    setAttempt((current) => current + 1)
  }, [])
  const openLink = useCallback(
    async (url: string): Promise<void> => {
      const currentAttempt = ++openAttempt.current
      setLinkError(false)
      try {
        await openExternal(url)
        if (openAttempt.current === currentAttempt) setLinkError(false)
      } catch {
        if (openAttempt.current === currentAttempt) setLinkError(true)
      }
    },
    [openExternal],
  )

  useEffect(() => {
    let active = true
    const requestId = nextRequestId()
    openAttempt.current += 1
    setLinkError(false)
    setState({ kind: "loading" })
    void loadHistory(requestId).then(
      (snapshot) => {
        if (active) {
          setLinkError(false)
          setState({ kind: "ready", snapshot })
        }
      },
      () => {
        if (active) setState({ kind: "error" })
      },
    )
    return () => {
      active = false
      openAttempt.current += 1
      try {
        void cancelHistory(requestId).catch(() => undefined)
      } catch {
        // Unmount remains safe if cancellation transport is already unavailable.
      }
    }
  }, [attempt, cancelHistory, loadHistory])

  if (state.kind === "loading") {
    return (
      <div className="history-state" role="status" aria-live="polite">
        <LoaderCircle className="spin" size={20} aria-hidden="true" />
        <strong>{t("正在读取发布历史…", "Loading publish history…")}</strong>
        <span>{t("本地记录可以离线查看，部署状态可能需要一点时间。", "Local records are available offline. Deployment status may take a moment.")}</span>
      </div>
    )
  }

  if (state.kind === "error") {
    return (
      <div className="history-state history-error" role="alert">
        <CircleAlert size={20} aria-hidden="true" />
        <strong>{t("无法读取发布历史", "Could not load publish history")}</strong>
        <span>{t("本地仓库可能暂时不可用，请稍后重试。", "The local repository may be temporarily unavailable. Try again later.")}</span>
        <button type="button" onClick={retry}>
          <RefreshCw size={13} aria-hidden="true" />
          {t("重新读取", "Reload")}
        </button>
      </div>
    )
  }

  const { commits, deployments } = state.snapshot
  return (
    <section className="history-view" aria-label={t("发布历史", "Publish history")}>
      <header className="history-summary">
        <div>
          <strong>{t("发布历史", "Publish history")}</strong>
          <span>
            {commits.length > 0
              ? t(`${commits.length} 条本地记录`, `${commits.length} local ${commits.length === 1 ? "record" : "records"}`)
              : t("还没有本地发布记录。", "No local publish records yet.")}
          </span>
        </div>
        <button type="button" onClick={retry} aria-label={t("重新读取", "Reload")}>
          <RefreshCw size={14} aria-hidden="true" />
        </button>
      </header>

      {deployments.unavailableMessage ? (
        <div className="history-notice" role="status">
          <CircleAlert size={15} aria-hidden="true" />
          <span>{deployments.unavailableMessage}</span>
        </div>
      ) : null}

      {linkError ? (
        <div className="history-notice history-error" role="alert">
          <CircleAlert size={15} aria-hidden="true" />
          <span>{t("无法打开链接，请稍后重试。", "Could not open the link. Try again later.")}</span>
        </div>
      ) : null}

      {commits.length > 0 ? (
        <ol className="history-list">
          {commits.map((commit) => {
            const deployment = deployments.runs.find((run) => run.headSha === commit.id)
            const status = deployment ? t(...stateLabels[deployment.status]) : t("等待部署记录", "Awaiting deployment record")
            return (
              <li key={commit.id} className="history-entry">
                <div className="history-entry-heading">
                  <strong>{commit.subject}</strong>
                  <time dateTime={commit.authoredAt}>{dateLabel(commit.authoredAt, t("zh-CN", "en"))}</time>
                </div>
                <dl>
                  <div>
                    <dt>Commit</dt>
                    <dd>
                      <code>{commit.id.slice(0, 7)}</code>
                    </dd>
                  </div>
                  <div>
                    <dt>GitHub Pages</dt>
                    <dd className={`deployment-${deployment?.status ?? "unknown"}`}>{status}</dd>
                  </div>
                </dl>
                <div className="history-links">
                  <SafeLink href={deployments.liveSiteUrl} openExternal={openLink}>
                    {t("查看网站", "View site")}
                  </SafeLink>
                  {deployment?.url ? (
                    <SafeLink href={deployment.url} openExternal={openLink}>
                      {t("查看部署详情", "View deployment details")}
                    </SafeLink>
                  ) : (
                    <SafeLink href={deployments.actionsUrl} openExternal={openLink}>
                      {t("打开 GitHub Actions", "Open GitHub Actions")}
                    </SafeLink>
                  )}
                </div>
              </li>
            )
          })}
        </ol>
      ) : (
        <div className="history-empty">
          <strong>{t("还没有本地发布记录。", "No local publish records yet.")}</strong>
          <span>{t("完成第一次发布后，这里会显示对应的部署状态。", "Deployment status will appear here after your first publish.")}</span>
        </div>
      )}

      <footer className="history-fallback-links">
        <SafeLink href={deployments.actionsUrl} openExternal={openLink}>
          {t("打开 GitHub Actions", "Open GitHub Actions")}
        </SafeLink>
        <SafeLink href={deployments.liveSiteUrl} openExternal={openLink}>
          {t("打开线上网站", "Open live site")}
        </SafeLink>
      </footer>
    </section>
  )
}
