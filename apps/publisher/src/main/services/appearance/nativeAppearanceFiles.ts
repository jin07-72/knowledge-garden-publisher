import type { AppearanceSettings } from "../../../shared/appearance"
import { appearanceSettingsSchema } from "../../../shared/ipcSchemas"
import type { NativeBlogFramework } from "../../../shared/appearance"

export type NativeAppearanceTheme = "papermod" | "hugo-starter" | "landscape" | "minima" | "astro-blog"
export const nativeAppearanceFrameworks: Readonly<Record<NativeAppearanceTheme, NativeBlogFramework>> = {
  papermod: "hugo", "hugo-starter": "hugo", landscape: "hexo", minima: "jekyll", "astro-blog": "astro",
}
export const hugoStarterStylesheet = "css/garden-publisher-appearance.css"
export const minimaStylePrefix = '---\n---\n@import "minima";\n\n'
export interface NativeAppearanceFile {
  readonly path: string
  readonly text: string
}

const layouts = {
  papermod: {
    page: "body",
    content: ".post-content",
    heading: ".post-title",
    surface: ".post-entry",
    link: ".post-content a",
    code: ".post-content :is(pre, code)",
  },
  "hugo-starter": {
    page: "body",
    content: ".post-content",
    heading: ".post-title",
    surface: "body > header",
    link: ".post-content a",
    code: ".post-content :is(pre, code)",
  },
  landscape: {
    page: "body, #container",
    content: ".article-entry",
    heading: ".article-title",
    surface: ".article-inner",
    link: ".article-entry a",
    code: ".article-entry :is(pre, code)",
  },
  minima: {
    page: "body",
    content: ".post-content",
    heading: ".post-title",
    surface: ".site-header, .site-footer",
    link: ".post-content a",
    code: ".post-content :is(pre, code)",
  },
  "astro-blog": {
    page: "body",
    content: ".prose",
    heading: "article .title h1",
    surface: "body > header, body > footer",
    link: ".prose a",
    code: ".prose :is(pre, code)",
  },
} as const

const landscapeHook = `/* Managed by Knowledge Garden Publisher. */
hexo.extend.injector.register("head_end", () => {
  const root = hexo.config.root
  const path = root + "css/garden-publisher-appearance.css"
  const escaped = path.replaceAll("&", "&amp;").replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  return '<link rel="stylesheet" href="' + escaped + '">'
})
`

/** Deterministic source files for two verified theme extension points. */
export function nativeAppearanceFiles(
  theme: NativeAppearanceTheme,
  input: AppearanceSettings,
  titleSizePx?: number,
): readonly NativeAppearanceFile[] {
  const { colors, background, typography, layout } = appearanceSettingsSchema.parse(input)
  if (background.kind === "image") {
    throw new Error("Native theme image backgrounds require an asset adapter.")
  }
  const titleSize = titleSizePx ?? typography.titleSizePx ?? typography.baseSizePx * 2
  if (!Number.isFinite(titleSize) || titleSize < 12 || titleSize > 80) {
    throw new Error("Native theme title size must be between 12 and 80 pixels.")
  }
  const selectors = layouts[theme]
  const pageBackground =
    background.kind === "solid"
      ? `background-color: ${background.color}; background-image: none;`
      : `background-color: ${colors.page}; background-image: linear-gradient(${background.angle}deg, ${background.start}, ${background.end});`
  const css = [
    "/* Managed by Knowledge Garden Publisher. */",
    ":root { --kgp-native-appearance: 1; }",
    `${selectors.page} { ${pageBackground} color: ${colors.text}; }`,
    `${selectors.surface} { background-color: ${colors.surface}; }`,
    `${selectors.content} { color: ${colors.text}; font-family: ${typography.body}; font-size: ${typography.baseSizePx}px; line-height: ${typography.lineHeight}; max-width: ${layout.articleWidthCh}ch; margin-inline: auto; }`,
    `${selectors.content} :is(p, li, table) { line-height: inherit; }`,
    `${selectors.heading} { color: ${colors.heading}; font-size: ${titleSize}px; font-family: ${typography.header}; }`,
    `${selectors.link} { color: ${colors.accent}; }`,
    `${selectors.code} { font-family: ${typography.code}; }`,
    "",
  ].join("\n")

  if (theme === "papermod") {
    return [{ path: "assets/css/extended/garden-publisher-appearance.css", text: css }]
  }
  if (theme === "hugo-starter") return [{ path: `static/${hugoStarterStylesheet}`, text: css }]
  if (theme === "minima") return [{ path: "assets/main.scss", text: minimaStylePrefix + css }]
  if (theme === "astro-blog") return [{ path: "src/styles/global.css", text: css }]
  return [
    { path: "source/css/garden-publisher-appearance.css", text: css },
    { path: "scripts/garden-publisher-appearance.js", text: landscapeHook },
  ]
}
