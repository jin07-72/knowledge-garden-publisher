import { ExternalLink } from "lucide-react"
import { useId } from "react"
import type { BlogDisplayRecord, BlogLinkOpenRequest } from "../../../shared/contracts"
import { useUiText } from "../uiLanguage"

type LinkKind = BlogLinkOpenRequest["kind"]

export function getBlogAddressIds(prefix: string) {
  return {
    repository: `${prefix}-repository`,
    website: `${prefix}-website`,
    local: `${prefix}-local`,
  }
}

export interface BlogAddressRowsProps {
  readonly blog: BlogDisplayRecord
  /** Supply a unique instance prefix when another control describes these values. */
  readonly idPrefix?: string
  readonly onOpenLink?: (kind: LinkKind) => void
  readonly disabled?: boolean
  readonly getLinkButtonProps?: (kind: LinkKind) => {
    readonly role: "menuitem"
    readonly "data-menu-index": number
    readonly tabIndex: number
    readonly onFocus: () => void
  }
}

export function BlogAddressRows({
  blog,
  idPrefix,
  onOpenLink,
  disabled = false,
  getLinkButtonProps,
}: BlogAddressRowsProps): React.JSX.Element {
  const t = useUiText()
  const generatedId = useId()
  const ids = getBlogAddressIds(idPrefix ?? generatedId)
  const repository = blog.repository.display === "未配置仓库"
    ? t("未配置仓库", "No repository configured")
    : blog.repository.display
  const website = blog.website.source === "unconfigured"
    ? t("未配置网站", "No website configured")
    : blog.website.url
  const rows = [
    {
      label: t("仓库", "Repo"),
      openLabel: t(`打开 ${blog.name} 的仓库`, `Open repository for ${blog.name}`),
      value: repository,
      kind: "repository" as const,
      available: !!blog.repository.url,
    },
    {
      label: t("网站", "Website"),
      openLabel: t(`打开 ${blog.name} 的网站`, `Open website for ${blog.name}`),
      value: website,
      kind: "website" as const,
      available: blog.website.source !== "unconfigured",
    },
    { label: t("本地", "Local"), value: blog.path, kind: undefined, available: false },
  ]

  return (
    <dl className="blog-address-rows">
      {rows.map(({ label, openLabel, value, kind, available }) => (
        <div className="blog-address-row" key={kind ?? "local"}>
          <dt>{label}</dt>
          <dd id={ids[kind ?? "local"]} title={value} aria-label={value}>
            <span className="blog-address-value">{value}</span>
            {available && kind ? (
              <button
                {...getLinkButtonProps?.(kind)}
                type="button"
                className="blog-address-open"
                aria-label={openLabel}
                aria-describedby={ids[kind]}
                disabled={disabled || !onOpenLink}
                onClick={() => {
                  if (!disabled) onOpenLink?.(kind)
                }}
              >
                <ExternalLink size={14} aria-hidden="true" />
              </button>
            ) : null}
          </dd>
        </div>
      ))}
    </dl>
  )
}
