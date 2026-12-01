import type { AppearanceBackground, AppearanceSettings } from "../../../shared/appearance"
import { AppearanceColorPicker } from "./AppearanceColorPicker"

const colorFields = [
  ["surface", "卡片与文章背景", true],
  ["text", "正文颜色", false],
  ["heading", "文章标题颜色", false],
  ["accent", "文章链接颜色", false],
] as const

function Range({ label, value, min, max, step = 1, unit = "", onChange }: {
  readonly label: string
  readonly value: number
  readonly min: number
  readonly max: number
  readonly step?: number
  readonly unit?: string
  readonly onChange: (value: number) => void
}): React.JSX.Element {
  return (
    <label>
      <span>{label} <span aria-hidden="true">{value}{unit}</span></span>
      <input type="range" min={min} max={max} step={step} value={value}
        onChange={(event) => onChange(event.currentTarget.valueAsNumber)} />
    </label>
  )
}

export function NativeAppearanceControls({ settings, disabled, onChange }: {
  readonly settings: AppearanceSettings
  readonly disabled: boolean
  readonly onChange: (settings: AppearanceSettings) => void
}): React.JSX.Element {
  const update = (value: Partial<AppearanceSettings>) => onChange({ ...settings, ...value, preset: "custom" })
  const background = settings.background
  const setBackground = (value: AppearanceBackground) => update({ background: value })
  const setTypography = (value: Partial<AppearanceSettings["typography"]>) =>
    update({ typography: { ...settings.typography, ...value } })
  return (
    <div className="appearance-controls">
      <fieldset className="appearance-section" disabled={disabled}>
        <legend>页面背景</legend>
        <label>
          <span>背景样式</span>
          <select value={background.kind} onChange={(event) => setBackground(
            event.currentTarget.value === "solid"
              ? { kind: "solid", color: background.kind === "gradient" ? background.start : settings.colors.page }
              : { kind: "gradient", start: background.kind === "solid" ? background.color : settings.colors.page,
                  end: settings.colors.surface, angle: 135 },
          )}>
            <option value="solid">纯色</option>
            <option value="gradient">渐变</option>
          </select>
        </label>
        {background.kind === "solid" ? (
          <AppearanceColorPicker label="背景颜色" value={background.color} allowAlpha
            disabled={disabled} onChange={(color) => setBackground({ kind: "solid", color })} />
        ) : null}
        {background.kind === "gradient" ? (
          <>
            <AppearanceColorPicker label="渐变起始色" value={background.start} allowAlpha
              disabled={disabled} onChange={(start) => setBackground({ ...background, start })} />
            <AppearanceColorPicker label="渐变结束色" value={background.end} allowAlpha
              disabled={disabled} onChange={(end) => setBackground({ ...background, end })} />
            <Range label="渐变角度" value={background.angle} min={0} max={360} unit="°"
              onChange={(angle) => setBackground({ ...background, angle })} />
          </>
        ) : null}
      </fieldset>
      <fieldset className="appearance-section" disabled={disabled}>
        <legend>文章颜色</legend>
        {colorFields.map(([field, label, allowAlpha]) => (
          <AppearanceColorPicker key={field} label={label} value={settings.colors[field]}
            allowAlpha={allowAlpha} disabled={disabled}
            onChange={(color) => update({ colors: { ...settings.colors, [field]: color } })} />
        ))}
      </fieldset>
      <fieldset className="appearance-section" disabled={disabled}>
        <legend>文章字号与排版</legend>
        <Range label="文章标题字号" value={settings.typography.titleSizePx ?? settings.typography.baseSizePx * 2}
          min={12} max={80} unit=" px" onChange={(titleSizePx) => setTypography({ titleSizePx })} />
        <Range label="正文字号" value={settings.typography.baseSizePx} min={10} max={32} unit=" px"
          onChange={(baseSizePx) => setTypography({
            baseSizePx, titleSizePx: settings.typography.titleSizePx ?? settings.typography.baseSizePx * 2,
          })} />
        <Range label="正文行高" value={settings.typography.lineHeight} min={1} max={3} step={0.05}
          onChange={(lineHeight) => setTypography({ lineHeight })} />
        <Range label="正文最大宽度" value={settings.layout.articleWidthCh} min={32} max={120} unit=" ch"
          onChange={(articleWidthCh) => update({ layout: { ...settings.layout, articleWidthCh } })} />
      </fieldset>
    </div>
  )
}
