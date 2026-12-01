import { createHash } from "node:crypto"
import type { AppearanceSettings, BlogFramework } from "../../../shared/appearance"
import { DEFAULT_APPEARANCE } from "../../../shared/appearance"
import type { AppearanceSnapshot, AppError } from "../../../shared/contracts"
import { inspectBlogFramework } from "../blogFramework"
import { detectNativeAppearanceTheme, NativeAppearanceAdapter } from "./nativeAppearanceAdapter"
import { QuartzAppearanceAdapter } from "./quartzAppearanceAdapter"

export { detectBlogFramework } from "../blogFramework"

export interface AppearanceWrite {
  readonly path: string
  readonly expectedHash: string | null
  readonly bytes: Uint8Array
}

export interface AppearanceDelete {
  readonly path: string
  readonly expectedHash: string
}

export interface AppearancePlan {
  readonly baselineHash: string
  readonly settings: AppearanceSettings
  readonly writes: readonly AppearanceWrite[]
  readonly deletes: readonly AppearanceDelete[]
}

/** A validated, in-memory asset. It deliberately contains no filesystem path. */
export interface StagedAppearanceAsset {
  readonly token: string
  readonly name: string
  readonly extension: ".png" | ".jpg" | ".jpeg" | ".gif" | ".webp" | ".avif"
  readonly hash: string
  readonly bytes: Uint8Array
}

export interface AppearanceAdapter {
  readonly framework: BlogFramework
  previewCss?(settings: AppearanceSettings): string
  prepareDirectories?(): Promise<void>
  read(): Promise<AppearanceSnapshot>
  plan(
    settings: AppearanceSettings,
    baselineHash: string,
    staged?: StagedAppearanceAsset,
  ): Promise<AppearancePlan>
}

class UnsupportedAppearanceAdapter implements AppearanceAdapter {
  constructor(readonly framework: BlogFramework) {}

  async read(): Promise<AppearanceSnapshot> {
    const label =
      this.framework === "unknown"
        ? "This blog framework is not recognized or supported."
        : "此外观界面支持 Hugo PaperMod、Hexo Landscape、Jekyll Minima 2 和 Astro 官方博客模板。"
    return {
      framework: this.framework,
      supported: false,
      settings: DEFAULT_APPEARANCE,
      baselineHash: createHash("sha256").update(`unsupported:${this.framework}`).digest("hex"),
      canUndo: false,
      message: label,
    }
  }

  async plan(): Promise<AppearancePlan> {
    throw {
      code: "APPEARANCE_UNSUPPORTED",
      message: "This blog framework does not have an appearance adapter.",
    } satisfies AppError
  }
}

export async function createAppearanceAdapter(root: string): Promise<AppearanceAdapter> {
  const project = await inspectBlogFramework(root)
  if (project.framework === "quartz") return new QuartzAppearanceAdapter(root)
  if (project.framework !== "unknown") {
    const theme = await detectNativeAppearanceTheme(root, project)
    if (theme) return new NativeAppearanceAdapter(root, theme, true)
  }
  return new UnsupportedAppearanceAdapter(project.framework)
}
