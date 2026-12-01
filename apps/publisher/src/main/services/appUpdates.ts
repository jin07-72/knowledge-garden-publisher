import { statSync } from "node:fs"
import { dirname } from "node:path"
import electronUpdater, { type NsisUpdater, type ProgressInfo, type UpdateCheckResult } from "electron-updater"
import type { AppPreferences, AppUpdateStatus } from "../../shared/appSettings"

const DAY = 24 * 60 * 60 * 1_000
const updateIntervals = { daily: DAY, weekly: 7 * DAY }

type UpdaterClient = Pick<NsisUpdater,
  "autoDownload" | "autoInstallOnAppQuit" | "allowPrerelease" | "allowDowngrade" | "quitAndInstall"
> & {
  on(event: "download-progress", listener: (progress: ProgressInfo) => void): void
  on(event: "error", listener: () => void): void
  off(event: "download-progress", listener: (progress: ProgressInfo) => void): void
  off(event: "error", listener: () => void): void
  checkForUpdates(): Promise<{
    isUpdateAvailable: UpdateCheckResult["isUpdateAvailable"]
    updateInfo: Pick<UpdateCheckResult["updateInfo"], "version">
  } | null>
  downloadUpdate(): Promise<string[]>
}

function createClient(): NsisUpdater {
  const client = new electronUpdater.NsisUpdater({
    provider: "github",
    owner: "jin07-72",
    repo: "knowledge-garden-publisher",
  })
  client.disableWebInstaller = true
  client.installDirectory = dirname(process.execPath)
  return client
}

function isEmptyReleaseFeed(error: unknown): boolean {
  if (!(error instanceof Error) || !("code" in error)) return false
  // The GitHub provider's Atom parser uses this XML error for a feed without entries.
  return error.code === "ERR_UPDATER_NO_PUBLISHED_VERSIONS" ||
    (error.code === "ERR_XML_MISSED_ELEMENT" && error.message === "No published versions on GitHub")
}

function isInstallerFile(path: string): boolean {
  try {
    return statSync(path, { throwIfNoEntry: false })?.isFile() ?? false
  } catch {
    return false
  }
}

export function createAppUpdates(options: {
  enabled: boolean
  currentVersion: string
  onStatus: (status: AppUpdateStatus) => void
  onCheckedAt: (checkedAt: number) => void | Promise<void>
  onInstallFailure?: () => void
  client?: UpdaterClient
  now?: () => number
  isInstallerPresent?: (path: string) => boolean
}) {
  const client = options.enabled ? options.client ?? createClient() : undefined
  const now = options.now ?? Date.now
  const isInstallerPresent = options.isInstallerPresent ?? isInstallerFile
  let mode: AppPreferences["updateMode"] = "off"
  let frequency: AppPreferences["updateFrequency"] = "startup"
  let current: AppUpdateStatus = { state: client ? "idle" : "unavailable", currentVersion: options.currentVersion }
  let lastCheck: number | undefined
  let checkedThisSession = false
  let pendingReleaseFromPreviousSession = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let pendingCheck: Promise<AppUpdateStatus> | undefined
  let pendingDownload: Promise<AppUpdateStatus> | undefined
  let installerPath: string | undefined
  let installing = false
  let disposed = false

  function publish(state: AppUpdateStatus["state"], details?: Pick<AppUpdateStatus, "targetVersion" | "percent">) {
    if (disposed) return current
    current = Object.freeze({
      state,
      currentVersion: options.currentVersion,
      ...(lastCheck !== undefined ? { checkedAt: lastCheck } : {}),
      ...details,
    })
    options.onStatus(current)
    return current
  }

  function onProgress({ percent }: Pick<ProgressInfo, "percent">) {
    if (current.state !== "downloading" || !Number.isFinite(percent)) return
    const bounded = Math.max(0, Math.min(100, Math.floor(percent)))
    if (bounded !== current.percent) publish("downloading", { targetVersion: current.targetVersion, percent: bounded })
  }

  function onError() {
    if (installing) {
      installing = false
      publish("error")
      options.onInstallFailure?.()
      schedule()
    }
  }

  if (client) {
    client.autoDownload = false
    client.autoInstallOnAppQuit = false
    client.allowPrerelease = false
    client.allowDowngrade = false
    client.on("download-progress", onProgress)
    client.on("error", onError)
  }

  function clearTimer() {
    clearTimeout(timer)
    timer = undefined
  }

  function schedule() {
    clearTimer()
    if (!client || disposed || mode === "off" || pendingCheck || pendingDownload || current.state === "ready" || current.state === "unavailable") return
    if (frequency === "startup" && checkedThisSession) return

    const restorePendingRelease = pendingReleaseFromPreviousSession && !checkedThisSession
    const delay = frequency === "startup" || lastCheck === undefined || restorePendingRelease
      ? 0
      : Math.max(0, updateIntervals[frequency] - Math.max(0, now() - lastCheck))
    timer = setTimeout(() => {
      timer = undefined
      void checkAutomatically()
    }, delay)
    timer.unref()
  }

  async function checkAutomatically() {
    const status = await check()
    if (mode === "download" && status.state === "available") await download()
  }

  function applyPreferences(preferences: AppPreferences, persistedCheck?: number, recheckPendingOnStartup = false) {
    if (disposed || !client) return
    mode = preferences.updateMode
    frequency = preferences.updateFrequency
    pendingReleaseFromPreviousSession ||= recheckPendingOnStartup
    if (!checkedThisSession && persistedCheck !== undefined && lastCheck !== persistedCheck) {
      lastCheck = Math.min(persistedCheck, now())
      publish(current.state)
    }
    schedule()
  }

  function check(): Promise<AppUpdateStatus> {
    if (!client || disposed || current.state === "ready") return Promise.resolve(current)
    if (pendingDownload) return pendingDownload
    if (pendingCheck) return pendingCheck
    clearTimer()

    pendingCheck = Promise.resolve().then(async () => {
      if (disposed) return current
      const attemptedAt = now()
      lastCheck = attemptedAt
      checkedThisSession = true
      publish("checking")
      try {
        await options.onCheckedAt(attemptedAt)
      } catch {
        // A local settings write does not determine whether the release check succeeds.
      }
      if (disposed) return current

      try {
        const result = await client.checkForUpdates()
        if (!result) return publish("unavailable")
        if (!result.isUpdateAvailable) return publish("current")
        const targetVersion = result.updateInfo.version
        if (targetVersion.length > 80 || !/^\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$/.test(targetVersion)) return publish("error")
        return publish("available", { targetVersion })
      } catch (error) {
        return publish(isEmptyReleaseFeed(error) ? "no-release" : "error")
      }
    }).finally(() => {
      pendingCheck = undefined
      schedule()
    })
    return pendingCheck
  }

  function download(): Promise<AppUpdateStatus> {
    if (!client || disposed) return Promise.resolve(current)
    if (pendingDownload) return pendingDownload
    if (pendingCheck) return pendingCheck.then(download)
    if (current.state !== "available" || !current.targetVersion) return Promise.resolve(current)

    const targetVersion = current.targetVersion
    clearTimer()
    pendingDownload = Promise.resolve().then(async () => {
      if (disposed) return current
      publish("downloading", { targetVersion, percent: 0 })
      try {
        const files = await client.downloadUpdate()
        installerPath = files[0]
        return installerPath ? publish("ready", { targetVersion }) : publish("error")
      } catch {
        return publish("error")
      }
    }).finally(() => {
      pendingDownload = undefined
      schedule()
    })
    return pendingDownload
  }

  function canInstall() {
    if (disposed || installing || current.state !== "ready") return false
    if (installerPath && isInstallerPresent(installerPath)) return true
    publish("error")
    schedule()
    return false
  }

  function install() {
    if (!client || disposed || installing || current.state !== "ready") return
    if (!canInstall()) {
      options.onInstallFailure?.()
      return
    }
    installing = true
    try {
      client.quitAndInstall(false, true)
    } catch {
      onError()
    }
  }

  function dispose() {
    disposed = true
    clearTimer()
    client?.off("download-progress", onProgress)
    client?.off("error", onError)
  }

  return { status: () => current, applyPreferences, check, download, canInstall, install, dispose }
}
