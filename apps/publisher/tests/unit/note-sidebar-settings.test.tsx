import { cleanup, render, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, expect, it, vi } from "vitest"
import { NoteSidebar } from "../../src/renderer/src/components/NoteSidebar"
import { UiLanguageProvider } from "../../src/renderer/src/uiLanguage"

afterEach(cleanup)

const props = {
  notes: [],
  domains: [],
  loadState: "ready" as const,
  message: "",
  onSelect: vi.fn(),
  onCreate: vi.fn(async () => undefined),
  onRetry: vi.fn(),
}

it("uses the Quartz visibility preference when each new-note dialog opens", async () => {
  const user = userEvent.setup()
  const view = render(<NoteSidebar {...props} defaultNoteVisibility="private" />)
  const trigger = screen.getByRole("button", { name: "新建笔记" })
  await user.click(trigger)
  const dialog = within(screen.getByRole("dialog", { name: "新建笔记" }))
  expect(dialog.getByRole("radio", { name: "私密" })).toBeChecked()

  view.rerender(<NoteSidebar {...props} defaultNoteVisibility="public" />)
  expect(dialog.getByRole("radio", { name: "私密" })).toBeChecked()
  await user.click(dialog.getByRole("button", { name: "取消" }))
  await user.click(trigger)
  expect(dialogForNewNote().getByRole("radio", { name: "公开" })).toBeChecked()
})

it("preserves Jekyll's published article default", async () => {
  const user = userEvent.setup()
  render(<NoteSidebar {...props} nativeFramework="jekyll" defaultNoteVisibility="private" />)
  await user.click(screen.getByRole("button", { name: "新建笔记" }))
  expect(dialogForNewNote().getByRole("radio", { name: "文章" })).toBeChecked()
})

it("updates the new-note dialog language while preserving the note being edited", async () => {
  const user = userEvent.setup()
  const sidebar = <NoteSidebar {...props} defaultNoteVisibility="private" />
  const view = render(<UiLanguageProvider language="zh-CN">{sidebar}</UiLanguageProvider>)
  await user.click(screen.getByRole("button", { name: "新建笔记" }))
  await user.type(dialogForNewNote().getByRole("textbox", { name: "标题" }), "A note")
  view.rerender(<UiLanguageProvider language="en">{sidebar}</UiLanguageProvider>)

  expect(screen.getByRole("navigation", { name: "Notes" })).toBeInTheDocument()
  const dialog = within(screen.getByRole("dialog", { name: "New note" }))
  expect(dialog.getByRole("textbox", { name: "Title" })).toHaveValue("A note")
  expect(dialog.getByRole("radio", { name: "Private" })).toBeChecked()
})

function dialogForNewNote() {
  return within(screen.getByRole("dialog", { name: "新建笔记" }))
}
