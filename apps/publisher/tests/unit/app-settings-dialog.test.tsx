import { cleanup, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"
import { AppSettingsDialog } from "../../src/renderer/src/components/AppSettingsDialog"
import { UiLanguageProvider } from "../../src/renderer/src/uiLanguage"
import type { AppPreferences, AppUpdateStatus } from "../../src/shared/appSettings"

const preferences: AppPreferences = {
  language: "system",
  defaultNoteVisibility: "public",
  updateMode: "notify",
  updateFrequency: "weekly",
}
const status: AppUpdateStatus = { state: "idle", currentVersion: "0.1.6" }

function callbacks() {
  return {
    onClose: vi.fn(),
    onSave: vi.fn(async (_preferences: AppPreferences) => true),
    onCheck: vi.fn(async () => {}),
    onDownload: vi.fn(async () => {}),
    onInstall: vi.fn(async () => {}),
  }
}

afterEach(() => cleanup())

describe("AppSettingsDialog", () => {
  it("saves the selected preferences and closes after success", async () => {
    const user = userEvent.setup()
    const actions = callbacks()
    render(<AppSettingsDialog preferences={preferences} status={status} {...actions} />)

    expect(screen.getByRole("dialog", { name: "设置" })).toBeInTheDocument()
    const language = screen.getByRole("combobox", { name: "界面语言" })
    expect(language).toHaveFocus()
    await user.selectOptions(language, "en")
    await user.selectOptions(screen.getByRole("combobox", { name: /Quartz.*新建笔记/ }), "private")
    await user.selectOptions(screen.getByRole("combobox", { name: "自动更新" }), "download")
    await user.selectOptions(screen.getByRole("combobox", { name: "检查频率" }), "daily")

    await user.click(screen.getByRole("button", { name: "保存设置" }))
    expect(actions.onSave).toHaveBeenCalledWith({
      language: "en",
      defaultNoteVisibility: "private",
      updateMode: "download",
      updateFrequency: "daily",
    })
    expect(actions.onClose).toHaveBeenCalledTimes(1)
  })

  it("keeps unsaved preferences when a save fails", async () => {
    const user = userEvent.setup()
    const actions = callbacks()
    actions.onSave.mockResolvedValue(false)
    render(<AppSettingsDialog preferences={preferences} status={status} {...actions} />)

    const language = screen.getByRole("combobox", { name: "界面语言" })
    await user.selectOptions(language, "en")
    await user.click(screen.getByRole("button", { name: "保存设置" }))

    expect(screen.getByRole("alert")).toHaveTextContent("无法保存设置")
    expect(language).toHaveValue("en")
    expect(actions.onClose).not.toHaveBeenCalled()
  })

  it("reloads persisted values when reopened after cancelling", async () => {
    const user = userEvent.setup()
    const actions = callbacks()
    const view = render(<AppSettingsDialog preferences={preferences} status={status} {...actions} />)

    await user.selectOptions(screen.getByRole("combobox", { name: "界面语言" }), "en")
    await user.keyboard("{Escape}")

    expect(actions.onClose).toHaveBeenCalledTimes(1)
    expect(actions.onSave).not.toHaveBeenCalled()
    view.unmount()
    render(<AppSettingsDialog preferences={preferences} status={status} {...actions} />)

    expect(screen.getByRole("combobox", { name: "界面语言" })).toHaveValue("system")
  })

  it("can check for updates manually while automatic checking is off", async () => {
    const user = userEvent.setup()
    const actions = callbacks()
    render(
      <AppSettingsDialog preferences={{ ...preferences, updateMode: "off" }} status={status} {...actions} />,
    )

    expect(screen.getByRole("combobox", { name: "检查频率" })).toBeDisabled()
    await user.click(screen.getByRole("button", { name: "检查更新" }))

    expect(actions.onCheck).toHaveBeenCalledTimes(1)
    expect(actions.onSave).not.toHaveBeenCalled()
  })

  it("downloads and installs only after the matching explicit update action", async () => {
    const user = userEvent.setup()
    const actions = callbacks()
    const checkedAt = Date.UTC(2026, 11, 1, 0, 15)
    const update = { ...status, targetVersion: "0.1.7", checkedAt }
    const view = render(
      <AppSettingsDialog preferences={preferences} status={{ ...update, state: "available" }} {...actions} />,
    )

    expect(screen.getByText("0.1.6")).toBeInTheDocument()
    expect(screen.getByRole("status")).toHaveTextContent("0.1.7")
    expect(screen.getByText("最近检查").nextElementSibling?.firstElementChild)
      .toHaveAttribute("datetime", "2026-12-01T00:15:00.000Z")
    expect(screen.queryByRole("button", { name: "重启并安装" })).not.toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "下载更新" }))
    expect(actions.onDownload).toHaveBeenCalledTimes(1)

    view.rerender(
      <AppSettingsDialog preferences={preferences} status={{ ...update, state: "downloading", percent: 42 }} {...actions} />,
    )
    expect(screen.getByRole("progressbar", { name: "更新下载进度" })).toHaveValue(42)
    expect(screen.getByRole("button", { name: "检查更新" })).toBeDisabled()

    view.rerender(
      <AppSettingsDialog preferences={preferences} status={{ ...update, state: "ready" }} {...actions} />,
    )
    expect(actions.onInstall).not.toHaveBeenCalled()
    await user.click(screen.getByRole("button", { name: "重启并安装" }))
    expect(actions.onInstall).toHaveBeenCalledTimes(1)
  })

  it("prevents duplicate manual requests while a check is pending", async () => {
    const user = userEvent.setup()
    const actions = callbacks()
    let finishCheck: () => void = () => {}
    actions.onCheck.mockReturnValue(new Promise<void>((resolve) => { finishCheck = resolve }))
    render(<AppSettingsDialog preferences={preferences} status={status} {...actions} />)

    const check = screen.getByRole("button", { name: "检查更新" })
    await user.dblClick(check)
    expect(check).toBeDisabled()
    expect(actions.onCheck).toHaveBeenCalledTimes(1)
    finishCheck()
    await waitFor(() => expect(check).toBeEnabled())
  })

  it.each([
    ["no-release", "暂无可安装的版本"],
    ["unavailable", "当前安装不支持应用内更新"],
    ["error", "更新失败"],
  ] as const)("explains the %s status", (state, message) => {
    render(<AppSettingsDialog preferences={preferences} status={{ ...status, state }} {...callbacks()} />)

    expect(screen.getByRole("status")).toHaveTextContent(message)
  })

  it("uses the active interface language for labels and update status", () => {
    render(
      <UiLanguageProvider language="en">
        <AppSettingsDialog preferences={preferences} status={{ ...status, state: "current" }} {...callbacks()} />
      </UiLanguageProvider>,
    )

    expect(screen.getByRole("dialog", { name: "Settings" })).toBeInTheDocument()
    expect(screen.getByRole("combobox", { name: "Interface language" })).toBeInTheDocument()
    expect(screen.getByRole("status")).toHaveTextContent("You’re up to date")
  })
})
