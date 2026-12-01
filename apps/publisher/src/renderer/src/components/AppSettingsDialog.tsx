import { useId, useRef, useState } from "react"
import { X } from "lucide-react"
import type { AppPreferences, AppUpdateStatus } from "../../../shared/appSettings"
import { useUiText } from "../uiLanguage"
import { ModalShell } from "./ModalShell"
import "./AppSettingsDialog.css"

interface AppSettingsDialogProps {
  readonly preferences: AppPreferences
  readonly status: AppUpdateStatus
  readonly onSave: (preferences: AppPreferences) => Promise<boolean>
  readonly onCheck: () => Promise<void>
  readonly onDownload: () => Promise<void>
  readonly onInstall: () => Promise<void>
  readonly onClose: () => void
  readonly error?: string
}

function updateMessage(status: AppUpdateStatus, t: ReturnType<typeof useUiText>): string {
  switch (status.state) {
    case "idle": return status.checkedAt === undefined
      ? t("尚未检查更新。", "Updates have not been checked yet.")
      : t("可立即重新检查更新。", "You can check for updates again now.")
    case "checking": return t("正在检查更新…", "Checking for updates…")
    case "current": return t("已是最新版本。", "You’re up to date.")
    case "available": return status.targetVersion
      ? t(`发现新版本 ${status.targetVersion}。`, `Version ${status.targetVersion} is available.`)
      : t("有新版本可下载。", "An update is available.")
    case "downloading": return status.percent === undefined
      ? t("正在下载更新…", "Downloading the update…")
      : t(`正在下载更新（${Math.floor(status.percent)}%）`, `Downloading the update (${Math.floor(status.percent)}%)`)
    case "ready": return status.targetVersion
      ? t(`版本 ${status.targetVersion} 已下载，可以安装。`, `Version ${status.targetVersion} is ready to install.`)
      : t("更新已下载，可以安装。", "The update is ready to install.")
    case "no-release": return t("暂无可安装的版本。", "No installable release is available yet.")
    case "unavailable": return t("当前安装不支持应用内更新。", "In-app updates are unavailable for this installation.")
    case "error": return t("更新失败，请稍后重试。", "The update failed. Try again later.")
  }
}

type UpdateControlsProps = Pick<AppSettingsDialogProps, "status" | "onCheck" | "onDownload" | "onInstall">

function UpdateControls({ status, onCheck, onDownload, onInstall }: UpdateControlsProps): React.JSX.Element {
  const t = useUiText()
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState(false)
  const busy = pending || status.state === "checking" || status.state === "downloading"
  const checked = status.checkedAt === undefined ? undefined : new Date(status.checkedAt)

  const run = async (operation: () => Promise<void>): Promise<void> => {
    if (busy) return
    setPending(true)
    setFailed(false)
    try {
      await operation()
    } catch {
      setFailed(true)
    } finally {
      setPending(false)
    }
  }

  return (
    <div className="app-settings-update">
      <dl className="app-settings-update-details">
        <div>
          <dt>{t("当前版本", "Current version")}</dt>
          <dd>{status.currentVersion}</dd>
        </div>
        <div>
          <dt>{t("最近检查", "Last checked")}</dt>
          <dd>{checked ? (
            <time dateTime={checked.toISOString()}>
              {checked.toLocaleString(t("zh-CN", "en"), { dateStyle: "medium", timeStyle: "short" })}
            </time>
          ) : "—"}</dd>
        </div>
      </dl>
      <p className="app-settings-update-status" role="status">{updateMessage(status, t)}</p>
      {status.state === "downloading" && (
        <progress max={100} value={status.percent} aria-label={t("更新下载进度", "Update download progress")} />
      )}
      {failed && (
        <p className="app-settings-error" role="alert">
          {t("更新操作失败，请稍后重试。", "The update action failed. Try again later.")}
        </p>
      )}
      <div className="app-settings-update-actions">
        <button type="button" className="secondary-button" disabled={busy} onClick={() => void run(onCheck)}>
          {t("检查更新", "Check for updates")}
        </button>
        {status.state === "available" && (
          <button type="button" className="secondary-button" disabled={busy} onClick={() => void run(onDownload)}>
            {t("下载更新", "Download update")}
          </button>
        )}
        {status.state === "ready" && (
          <button type="button" className="primary-button" disabled={busy} onClick={() => void run(onInstall)}>
            {t("重启并安装", "Restart and install")}
          </button>
        )}
      </div>
    </div>
  )
}

export function AppSettingsDialog({
  preferences,
  status,
  onSave,
  onCheck,
  onDownload,
  onInstall,
  onClose,
  error,
}: AppSettingsDialogProps): React.JSX.Element {
  const t = useUiText()
  const titleId = useId()
  const languageSelect = useRef<HTMLSelectElement>(null)
  const [draft, setDraft] = useState(preferences)
  const [saving, setSaving] = useState(false)
  const [saveFailed, setSaveFailed] = useState(false)

  const save = async (): Promise<void> => {
    if (saving) return
    setSaving(true)
    setSaveFailed(false)
    try {
      if (await onSave(draft)) {
        onClose()
      } else {
        setSaveFailed(true)
      }
    } catch {
      setSaveFailed(true)
    } finally {
      setSaving(false)
    }
  }

  return (
    <ModalShell
      labelId={titleId}
      className="app-settings-dialog"
      initialFocus={languageSelect}
      closeDisabled={saving}
      onClose={onClose}
    >
      <form className="app-settings-form" onSubmit={(event) => {
        event.preventDefault()
        void save()
      }}>
        <header className="app-settings-header">
          <h2 id={titleId}>{t("设置", "Settings")}</h2>
          <button
            type="button"
            className="icon-button"
            aria-label={t("关闭设置", "Close settings")}
            disabled={saving}
            onClick={onClose}
          >
            <X size={17} aria-hidden="true" />
          </button>
        </header>
        <div className="app-settings-body">
          <fieldset className="app-settings-section">
            <legend>{t("常规", "General")}</legend>
            <label className="app-settings-field">
              {t("界面语言", "Interface language")}
              <select
                ref={languageSelect}
                value={draft.language}
                disabled={saving}
                onChange={(event) => setDraft({ ...draft, language: event.currentTarget.value as AppPreferences["language"] })}
              >
                <option value="system">{t("跟随系统", "Follow system")}</option>
                <option value="zh-CN" lang="zh-CN">简体中文</option>
                <option value="en" lang="en">English</option>
              </select>
            </label>
            <label className="app-settings-field">
              {t("Quartz 新建笔记的默认可见性", "Default visibility for new Quartz notes")}
              <select
                value={draft.defaultNoteVisibility}
                disabled={saving}
                onChange={(event) => setDraft({
                  ...draft,
                  defaultNoteVisibility: event.currentTarget.value as AppPreferences["defaultNoteVisibility"],
                })}
              >
                <option value="public">{t("公开", "Public")}</option>
                <option value="private">{t("私密", "Private")}</option>
              </select>
            </label>
          </fieldset>
          <fieldset className="app-settings-section">
            <legend>{t("软件更新", "Software updates")}</legend>
            <label className="app-settings-field">
              {t("自动更新", "Automatic updates")}
              <select
                value={draft.updateMode}
                disabled={saving}
                onChange={(event) => setDraft({ ...draft, updateMode: event.currentTarget.value as AppPreferences["updateMode"] })}
              >
                <option value="off">{t("关闭", "Off")}</option>
                <option value="notify">{t("发现更新时提醒", "Notify when updates are available")}</option>
                <option value="download">{t("自动下载，手动安装", "Download automatically, install manually")}</option>
              </select>
            </label>
            <label className="app-settings-field">
              {t("检查频率", "Check frequency")}
              <select
                value={draft.updateFrequency}
                disabled={saving || draft.updateMode === "off"}
                onChange={(event) => setDraft({ ...draft, updateFrequency: event.currentTarget.value as AppPreferences["updateFrequency"] })}
              >
                <option value="startup">{t("每次启动时", "On startup")}</option>
                <option value="daily">{t("每天", "Daily")}</option>
                <option value="weekly">{t("每周", "Weekly")}</option>
              </select>
            </label>
            <UpdateControls status={status} onCheck={onCheck} onDownload={onDownload} onInstall={onInstall} />
          </fieldset>
          {(error || saveFailed) && (
            <p className="app-settings-error" role="alert">{error || t("无法保存设置，请重试。", "Settings could not be saved. Try again.")}</p>
          )}
        </div>
        <footer className="app-settings-footer">
          <button type="button" className="secondary-button" disabled={saving} onClick={onClose}>
            {t("取消", "Cancel")}
          </button>
          <button type="submit" className="primary-button" disabled={saving}>
            {saving ? t("正在保存…", "Saving…") : t("保存设置", "Save settings")}
          </button>
        </footer>
      </form>
    </ModalShell>
  )
}
