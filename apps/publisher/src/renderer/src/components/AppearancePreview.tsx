import { APPEARANCE_COMPONENTS, type AppearanceState } from "../../../shared/appearanceComponents"
import type { AppearancePreviewTarget } from "../../../shared/contracts"
import { ScaledPreviewFrame } from "./ScaledPreviewFrame"

interface AppearancePreviewProps {
  readonly previewUrl?: string
  readonly state: "idle" | "updating" | "ready" | "error"
  readonly previewTarget?: AppearancePreviewTarget
  readonly pageWidthPx?: number
  readonly rebuilding?: boolean
  readonly onLoad?: () => void
}

const stateLabels: Readonly<Record<AppearanceState, string>> = {
  normal: "正常",
  hover: "悬停",
  selected: "选中",
}

export function AppearancePreview({
  previewUrl,
  state,
  previewTarget,
  pageWidthPx,
  rebuilding,
  onLoad,
}: AppearancePreviewProps): React.JSX.Element {
  const targetDescription = previewTarget
    ? `当前强制预览：${APPEARANCE_COMPONENTS[previewTarget.componentId].label}（${stateLabels[previewTarget.state]}状态）`
    : undefined
  const desktopWidth = Math.max(1280, (pageWidthPx ?? 1440) + 48)

  return (
    <section className="appearance-preview" aria-label="实时预览" aria-busy={rebuilding}>
      <div className="appearance-preview-heading">
        <div>
          <strong>本地实时预览</strong>
          <small>草稿不会写入博客，应用后仍需单独发布。</small>
          {targetDescription ? (
            <small className="appearance-preview-target">{targetDescription}</small>
          ) : null}
        </div>
        {rebuilding ? <span role="status">正在重建本地预览…</span> : null}
        {!rebuilding && previewUrl && state === "updating" ? (
          <span role="status">正在更新预览…</span>
        ) : null}
        {!rebuilding && previewUrl && state === "ready" ? (
          <span role="status">实时预览已更新</span>
        ) : null}
        {!rebuilding && previewUrl && state === "error" ? (
          <span role="alert">实时预览暂时无法更新</span>
        ) : null}
      </div>
      {previewUrl ? (
        <ScaledPreviewFrame
          title="博客外观实时预览"
          sandbox="allow-same-origin allow-scripts"
          src={previewUrl}
          desktopWidth={desktopWidth}
          onLoad={onLoad}
        />
      ) : (
        <div className="appearance-preview-unavailable">
          <strong>本地预览不可用</strong>
          <span>请先启动并修复本地预览，再应用外观。</span>
        </div>
      )}
    </section>
  )
}
