import { cleanup, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"
import { DEFAULT_APPEARANCE } from "../../src/shared/appearance"
import { ComponentColorEditor } from "../../src/renderer/src/components/ComponentColorEditor"

afterEach(() => {
  cleanup()
})

describe("ComponentColorEditor", () => {
  it("collapses typography and color independently while retaining the directory values", async () => {
    const user = userEvent.setup()
    render(
      <ComponentColorEditor
        settings={{
          ...DEFAULT_APPEARANCE,
          componentTypography: { tableOfContents: { fontSizePx: 14 } },
        }}
        disabled={false}
        onChange={vi.fn()}
        onPreviewTargetChange={vi.fn()}
      />,
    )
    await user.click(screen.getByRole("button", { name: "文章目录" }))
    const typography = screen.getByText("字体与排版", { selector: "summary" })
    const color = screen.getByText("颜色与状态", { selector: "summary" })
    const size = screen.getByLabelText(/目录条目字号/)
    expect(typography.closest("details")).not.toHaveAttribute("open")
    expect(color.closest("details")).toHaveAttribute("open")
    await user.click(typography)
    expect(size).toBeVisible()
    expect(size).toHaveValue(14)
    await user.click(color)
    expect(color.closest("details")).not.toHaveAttribute("open")
    expect(size).toBeVisible()
    await user.click(typography)
    await user.click(typography)
    expect(size).toHaveValue(14)
  })

  it("keeps slot color options collapsed by default, emits focusSeq on click, and restores inheritance", async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    const onTargetChange = vi.fn()
    render(
      <ComponentColorEditor
        settings={DEFAULT_APPEARANCE}
        disabled={false}
        onChange={onChange}
        onPreviewTargetChange={onTargetChange}
      />,
    )

    expect(screen.queryByLabelText("卡片背景颜色值")).not.toBeInTheDocument()

    await user.type(screen.getByRole("searchbox", { name: "搜索组件" }), "领域")
    await user.click(screen.getByRole("button", { name: "领域卡片" }))
    expect(onTargetChange).toHaveBeenLastCalledWith({
      componentId: "domainCard",
      state: "normal",
      focusSeq: 1,
    })

    await user.click(screen.getByRole("tab", { name: "悬停" }))
    expect(onTargetChange).toHaveBeenLastCalledWith({
      componentId: "domainCard",
      state: "hover",
      focusSeq: 1,
    })

    await user.click(screen.getByRole("button", { name: "设置卡片背景覆盖" }))
    expect(screen.getByLabelText("卡片背景颜色值")).toBeVisible()
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        preset: "custom",
        componentColors: {
          domainCard: {
            hover: {
              surface: DEFAULT_APPEARANCE.colors.surface.toUpperCase(),
            },
          },
        },
      }),
    )

    await user.click(screen.getByRole("button", { name: "卡片背景恢复继承" }))
    expect(screen.queryByLabelText("卡片背景颜色值")).not.toBeInTheDocument()
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ componentColors: {} }))
  })

  it("disables unsupported states and increments focusSeq on each component selection", async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    const onTargetChange = vi.fn()
    render(
      <ComponentColorEditor
        settings={DEFAULT_APPEARANCE}
        disabled={false}
        onChange={onChange}
        onPreviewTargetChange={onTargetChange}
      />,
    )

    await user.click(screen.getByRole("tab", { name: "悬停" }))
    expect(onTargetChange).toHaveBeenLastCalledWith({ componentId: "domainCard", state: "hover" })

    await user.click(screen.getByRole("button", { name: "分隔线" }))
    expect(onTargetChange).toHaveBeenLastCalledWith({
      componentId: "divider",
      state: "normal",
      focusSeq: 1,
    })
    expect(screen.getByRole("tab", { name: "正常" })).toHaveAttribute("aria-selected", "true")
    expect(screen.getByRole("tab", { name: "悬停" })).toBeDisabled()
    expect(screen.getByRole("tab", { name: "选中" })).toBeDisabled()

    await user.click(screen.getByRole("button", { name: "分隔线" }))
    expect(onTargetChange).toHaveBeenLastCalledWith({
      componentId: "divider",
      state: "normal",
      focusSeq: 2,
    })
  })

  it("restores all overrides for the selected component", async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(
      <ComponentColorEditor
        settings={{
          ...DEFAULT_APPEARANCE,
          componentColors: {
            domainCard: {
              normal: { surface: "#112233CC" },
              hover: { title: "#FFFFFF" },
            },
            tag: {
              normal: { text: "#AABBCC" },
            },
          },
        }}
        disabled={false}
        onChange={onChange}
        onPreviewTargetChange={vi.fn()}
      />,
    )

    await user.click(screen.getByRole("button", { name: "恢复本组件全部继承" }))
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        componentColors: {
          tag: {
            normal: { text: "#AABBCC" },
          },
        },
      }),
    )
  })
})
