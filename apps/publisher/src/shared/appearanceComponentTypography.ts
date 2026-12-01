import { z } from "zod"
import type { AppearanceComponentId } from "./appearanceComponents"

const typographySelectors = {
  domainCard: ".domain-card, .domain-card > :is(span, strong, small)",
  homeSearch: ".search > button.search-button > p",
  homeStats: ".garden-stats, .garden-kicker",
  explorer: ".explorer .tree-item-self, .explorer .tree-item-self a",
  breadcrumb: ".breadcrumb-container a",
  tableOfContents: ".toc > .toc-content.overflow > li, .toc > .toc-content.overflow > li > a",
  searchInput: ".search > .search-container > .search-space > .search-bar",
  searchResult: ".search > .search-container > .search-space > .search-layout .result-card",
  link: ".center article a:not(.tag-link):not(.domain-card)",
  tag: ".tag-link",
  codeBlock: ".center article pre, .center article pre > code",
  inlineCode: ".center article :not(pre) > code",
  blockquote: ".center article blockquote",
  table: ".center article table :is(th, td)",
  callout: ".callout",
  popover: ".popover > .popover-inner",
  tooltip: '[role="tooltip"], .tooltip',
  footer: ".page > #quartz-body > footer",
} as const satisfies Partial<Record<AppearanceComponentId, string>>

export const componentTypographyFields = {
  fontSizePx: { label: "字号", min: 8, max: 48, step: 1 },
  lineHeight: { label: "行高", min: 1, max: 3, step: 0.05 },
  headingSizePx: { label: "目录标题字号", min: 8, max: 48, step: 1 },
  indentPx: { label: "目录每级缩进", min: 0, max: 32, step: 1 },
} as const

type Field = keyof typeof componentTypographyFields
function numberField(field: Field) {
  const { min, max } = componentTypographyFields[field]
  return z.number().finite().min(min).max(max).optional()
}
const textTypography = z.strictObject({
  fontSizePx: numberField("fontSizePx"),
  lineHeight: numberField("lineHeight"),
})
const tocTypography = textTypography.extend({
  headingSizePx: numberField("headingSizePx"),
  indentPx: numberField("indentPx"),
})

type TypographyComponent = keyof typeof typographySelectors
type ComponentTypography = z.infer<typeof tocTypography>
export type ComponentTypographyOverrides = Partial<Record<TypographyComponent, ComponentTypography>>

export const componentTypographySchema: z.ZodType<ComponentTypographyOverrides> = z.strictObject(
  Object.fromEntries(
    Object.keys(typographySelectors).map((component) => [
      component,
      (component === "tableOfContents" ? tocTypography : textTypography).optional(),
    ]),
  ),
)

export function supportsComponentTypography(id: AppearanceComponentId): id is TypographyComponent {
  return Object.hasOwn(typographySelectors, id)
}

export function compileComponentTypography(overrides: ComponentTypographyOverrides | undefined) {
  if (!overrides) return ""
  const valid = componentTypographySchema.parse(overrides)
  const rules: string[] = []
  for (const id of Object.keys(typographySelectors) as TypographyComponent[]) {
    const value = valid[id]
    if (!value) continue
    const declarations: string[] = []
    if (value.fontSizePx !== undefined) declarations.push(`font-size: ${value.fontSizePx}px;`)
    if (value.lineHeight !== undefined) declarations.push(`line-height: ${value.lineHeight};`)
    if (declarations.length > 0) {
      rules.push(`${typographySelectors[id]} { ${declarations.join(" ")} }`)
    }
  }
  const toc = valid.tableOfContents
  if (toc?.headingSizePx !== undefined) {
    rules.push(`.toc > button.toc-header > h3 { font-size: ${toc.headingSizePx}px; }`)
  }
  const indent = toc?.indentPx
  if (indent !== undefined) {
    for (let depth = 1; depth <= 6; depth++) {
      rules.push(
        `.toc > .toc-content.overflow > .depth-${depth} { padding-left: ${depth * indent}px; }`,
      )
    }
  }
  return rules.join("\n")
}
