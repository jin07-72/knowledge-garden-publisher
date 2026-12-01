// @vitest-environment node
import { EventEmitter } from "node:events"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createAppUpdates } from "../../src/main/services/appUpdates"
import type { AppPreferences } from "../../src/shared/appSettings"

const DAY = 24 * 60 * 60 * 1_000
const START = 1_800_000_000_000
const preferences: AppPreferences = {
  language: "system",
  defaultNoteVisibility: "public",
  updateMode: "off",
  updateFrequency: "startup",
}

class Updater extends EventEmitter {
  autoDownload = true
  autoInstallOnAppQuit = true
  allowPrerelease = true
  allowDowngrade = true
  checkForUpdates = vi.fn(async () => ({ isUpdateAvailable: false, updateInfo: { version: "0.1.6" } }))
  downloadUpdate = vi.fn(async () => ["C:\\example\\private\\installer.exe"])
  quitAndInstall = vi.fn()
}

describe("publisher updates", () => {
  let client: Updater
  let service: ReturnType<typeof createAppUpdates>
  const onStatus = vi.fn()
  const onCheckedAt = vi.fn()

  function start(enabled = true) {
    service = createAppUpdates({ enabled, currentVersion: "0.1.6", client, onStatus, onCheckedAt, isInstallerPresent: () => true })
    return service
  }

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(START)
    vi.clearAllMocks()
    client = new Updater()
  })

  afterEach(() => {
    service?.dispose()
    vi.useRealTimers()
  })

  it("reports the development build as unavailable without accessing the feed", async () => {
    start(false).applyPreferences({ ...preferences, updateMode: "download" })
    expect(await service.check()).toEqual({ state: "unavailable", currentVersion: "0.1.6" })
    await service.download()
    service.install()
    expect(client.checkForUpdates).not.toHaveBeenCalled()
    expect(client.quitAndInstall).not.toHaveBeenCalled()
  })

  it("allows a manual check when automatic updates are off", async () => {
    start().applyPreferences(preferences)
    await vi.advanceTimersByTimeAsync(7 * DAY)
    expect(client.checkForUpdates).not.toHaveBeenCalled()
    expect(await service.check()).toEqual({ state: "current", currentVersion: "0.1.6", checkedAt: START + 7 * DAY })
    expect(onCheckedAt).toHaveBeenCalledWith(START + 7 * DAY)
  })

  it("checks once per process for the startup frequency and shares a concurrent manual check", async () => {
    const enabled = { ...preferences, updateMode: "notify" } as const
    start().applyPreferences(enabled, START - 1)
    const [first, second] = await Promise.all([service.check(), service.check()])
    expect(first).toEqual(second)
    expect(client.checkForUpdates).toHaveBeenCalledTimes(1)
    service.applyPreferences({ ...enabled, language: "en" }, START)
    await vi.advanceTimersByTimeAsync(7 * DAY)
    expect(client.checkForUpdates).toHaveBeenCalledTimes(1)
  })

  it.each([["daily", DAY], ["weekly", 7 * DAY]] as const)("honors the persisted check for %s scheduling", async (updateFrequency, interval) => {
    const lastCheck = START - 1_000
    start().applyPreferences({ ...preferences, updateMode: "notify", updateFrequency }, lastCheck)
    await vi.advanceTimersByTimeAsync(interval - 1_001)
    expect(client.checkForUpdates).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(client.checkForUpdates).toHaveBeenCalledTimes(1)
    expect(onCheckedAt).toHaveBeenCalledWith(lastCheck + interval)
    await vi.advanceTimersByTimeAsync(interval)
    expect(client.checkForUpdates).toHaveBeenCalledTimes(2)
    service.applyPreferences(preferences)
    await vi.advanceTimersByTimeAsync(interval)
    expect(client.checkForUpdates).toHaveBeenCalledTimes(2)
  })

  it("rechecks a pending release on startup before resuming the ordinary frequency", async () => {
    client.checkForUpdates.mockResolvedValue({ isUpdateAvailable: true, updateInfo: { version: "0.2.0" } })
    const weekly = { ...preferences, updateMode: "notify", updateFrequency: "weekly" } as const
    start().applyPreferences(weekly, START - 1, true)
    await vi.advanceTimersByTimeAsync(0)
    expect(service.status()).toEqual({ state: "available", currentVersion: "0.1.6", targetVersion: "0.2.0", checkedAt: START })
    service.applyPreferences({ ...weekly, language: "en" }, START)
    await vi.advanceTimersByTimeAsync(7 * DAY - 1)
    expect(client.checkForUpdates).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(client.checkForUpdates).toHaveBeenCalledTimes(2)
  })

  it("does not recheck a pending release on startup with automatic updates off", async () => {
    start().applyPreferences(preferences, START - 1, true)
    await vi.advanceTimersByTimeAsync(7 * DAY)
    expect(client.checkForUpdates).not.toHaveBeenCalled()
  })

  it("reports an empty GitHub release feed separately from update errors", async () => {
    client.checkForUpdates.mockRejectedValueOnce(Object.assign(new Error("No published versions on GitHub"), { code: "ERR_XML_MISSED_ELEMENT" }))
    client.checkForUpdates.mockRejectedValueOnce(Object.assign(new Error("feed is empty"), { code: "ERR_UPDATER_NO_PUBLISHED_VERSIONS" }))
    client.checkForUpdates.mockRejectedValueOnce(Object.assign(new Error("metadata missing"), { code: "ERR_UPDATER_CHANNEL_FILE_NOT_FOUND" }))
    start()
    expect((await service.check()).state).toBe("no-release")
    expect((await service.check()).state).toBe("no-release")
    expect(await service.check()).toEqual({ state: "error", currentVersion: "0.1.6", checkedAt: START })
  })

  it("shares manual downloads, only publishes safe progress, and only installs when requested and ready", async () => {
    client.checkForUpdates.mockResolvedValue({ isUpdateAvailable: true, updateInfo: { version: "0.2.0" } })
    client.downloadUpdate.mockImplementation(async () => {
      client.emit("download-progress", { percent: 42, privatePath: "C:\\private" })
      return ["C:\\example\\private\\installer.exe"]
    })
    start().applyPreferences(preferences)
    service.install()
    expect(client.quitAndInstall).not.toHaveBeenCalled()
    expect((await service.check()).state).toBe("available")
    expect(client.downloadUpdate).not.toHaveBeenCalled()
    const [first, second] = await Promise.all([service.download(), service.download()])
    expect(first).toEqual({ state: "ready", currentVersion: "0.1.6", targetVersion: "0.2.0", checkedAt: START })
    expect(second).toEqual(first)
    expect(client.downloadUpdate).toHaveBeenCalledTimes(1)
    expect(onStatus).toHaveBeenCalledWith({ state: "downloading", currentVersion: "0.1.6", targetVersion: "0.2.0", checkedAt: START, percent: 42 })
    expect(client.autoInstallOnAppQuit).toBe(false)
    expect(client.quitAndInstall).not.toHaveBeenCalled()
    service.install()
    expect(client.quitAndInstall).toHaveBeenCalledWith(false, true)
  })

  it("starts downloads only if the mode still allows them when the scheduled check completes", async () => {
    let completeCheck = () => {}
    const result = new Promise<{ isUpdateAvailable: boolean; updateInfo: { version: string } }>((resolve) => {
      completeCheck = () => resolve({ isUpdateAvailable: true, updateInfo: { version: "0.2.0" } })
    })
    client.checkForUpdates.mockReturnValue(result)
    start().applyPreferences({ ...preferences, updateMode: "download" })
    await vi.advanceTimersByTimeAsync(0)
    expect(service.status().state).toBe("checking")
    service.applyPreferences({ ...preferences, updateMode: "notify" })
    completeCheck()
    await service.check()
    expect(service.status().state).toBe("available")
    expect(client.downloadUpdate).not.toHaveBeenCalled()
  })

  it("reports an installer launch failure after publishing its safe status", async () => {
    const failures: string[] = []
    client.checkForUpdates.mockResolvedValue({ isUpdateAvailable: true, updateInfo: { version: "0.2.0" } })
    client.quitAndInstall.mockImplementation(() => client.emit("error", new Error("C:\\private\\installer.exe")))
    service = createAppUpdates({
      enabled: true,
      currentVersion: "0.1.6",
      client,
      onStatus,
      onCheckedAt,
      isInstallerPresent: () => true,
      onInstallFailure: () => { failures.push(service.status().state) },
    })
    await service.check()
    await service.download()
    service.install()
    expect(failures).toEqual(["error"])
    expect(service.status()).toEqual({ state: "error", currentVersion: "0.1.6", checkedAt: START })
  })

  it.each([false, true])("invalidates a vanished installer detected during launch %s", async (duringLaunch) => {
    let installerPresent = true
    const onInstallFailure = vi.fn()
    client.checkForUpdates.mockResolvedValue({ isUpdateAvailable: true, updateInfo: { version: "0.2.0" } })
    service = createAppUpdates({
      enabled: true,
      currentVersion: "0.1.6",
      client,
      onStatus,
      onCheckedAt,
      isInstallerPresent: () => installerPresent,
      onInstallFailure,
    })
    await service.check()
    await service.download()
    expect(service.canInstall()).toBe(true)
    installerPresent = false
    if (duringLaunch) service.install()
    else expect(service.canInstall()).toBe(false)
    expect(service.status().state).toBe("error")
    expect(client.quitAndInstall).not.toHaveBeenCalled()
    expect(onInstallFailure).toHaveBeenCalledTimes(duringLaunch ? 1 : 0)
  })

  it("downloads automatically in download mode and removes subscriptions when disposed", async () => {
    client.checkForUpdates.mockResolvedValue({ isUpdateAvailable: true, updateInfo: { version: "0.2.0" } })
    start().applyPreferences({ ...preferences, updateMode: "download", updateFrequency: "daily" })
    await vi.advanceTimersByTimeAsync(0)
    expect(service.status().state).toBe("ready")
    expect(client.downloadUpdate).toHaveBeenCalledTimes(1)
    service.dispose()
    expect(client.listenerCount("download-progress")).toBe(0)
    expect(client.listenerCount("error")).toBe(0)
    await vi.advanceTimersByTimeAsync(DAY)
    expect(client.checkForUpdates).toHaveBeenCalledTimes(1)
  })
})
