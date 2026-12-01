import { createContext, useContext, useEffect, type ReactNode } from "react"
import type { AppPreferences } from "../../shared/appSettings"

const UiLanguage = createContext<"zh-CN" | "en">("zh-CN")
const chinese = (zh: string, _en: string): string => zh
const english = (_zh: string, en: string): string => en

export function useUiText(): (zh: string, en: string) => string {
  return useContext(UiLanguage) === "en" ? english : chinese
}

export function UiLanguageProvider({
  language,
  children,
}: {
  readonly language: AppPreferences["language"]
  readonly children: ReactNode
}): React.JSX.Element {
  const resolved = language === "system"
    ? (navigator.language.toLowerCase().startsWith("en") ? "en" : "zh-CN")
    : language
  useEffect(() => {
    document.documentElement.lang = resolved
  }, [resolved])
  return <UiLanguage.Provider value={resolved}>{children}</UiLanguage.Provider>
}
