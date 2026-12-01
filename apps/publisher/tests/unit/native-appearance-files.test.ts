import { describe, expect, it } from "vitest"
import { DEFAULT_APPEARANCE } from "../../src/shared/appearance"
import { nativeAppearanceFiles } from "../../src/main/services/appearance/nativeAppearanceFiles"

const settings = {
  ...DEFAULT_APPEARANCE,
  typography: { ...DEFAULT_APPEARANCE.typography, baseSizePx: 19, lineHeight: 1.6 },
  layout: { ...DEFAULT_APPEARANCE.layout, articleWidthCh: 62 },
}

describe("native theme stylesheet handoff", () => {
  it("writes CSS through PaperMod's established extended CSS entry point", () => {
    const [file] = nativeAppearanceFiles("papermod", settings, 33)
    expect(file?.path).toBe("assets/css/extended/garden-publisher-appearance.css")
    expect(file?.text).toMatch(/\.post-content.*font-size: 19px/)
    expect(file?.text).toMatch(/\.post-title.*font-size: 33px/)
    expect(file?.text).toContain("max-width: 62ch")
    expect(file?.text).not.toContain("#quartz-body")
  })

  it("uses Hexo's head injection hook and Landscape's actual selectors", () => {
    const [css, hook] = nativeAppearanceFiles("landscape", settings)
    expect(css?.path).toBe("source/css/garden-publisher-appearance.css")
    expect(css?.text).toMatch(/\.article-entry.*font-size: 19px/)
    expect(hook?.path).toBe("scripts/garden-publisher-appearance.js")
    expect(hook?.text).toContain('injector.register("head_end"')
    expect(hook?.text).toContain("hexo.config.root")
  })

  it("refuses values and controls outside the supported native theme settings", () => {
    expect(() => nativeAppearanceFiles("papermod", settings, Infinity)).toThrow()
    expect(() =>
      nativeAppearanceFiles("landscape", {
        ...settings,
        typography: { ...settings.typography, body: "bad; display:none" },
      }),
    ).toThrow()
  })
})
