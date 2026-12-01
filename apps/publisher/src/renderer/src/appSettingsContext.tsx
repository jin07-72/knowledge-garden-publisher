import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react"
import { DEFAULT_APP_PREFERENCES, type AppPreferences, type AppUpdateStatus } from "../../shared/appSettings"
import type { GardenApi, IpcResult } from "../../shared/contracts"
import { UiLanguageProvider } from "./uiLanguage"

interface AppSettingsController {
  readonly preferences: AppPreferences
  readonly update: AppUpdateStatus
  readonly error?: string
  save(preferences: AppPreferences): Promise<boolean>
  check(): Promise<void>
  download(): Promise<void>
  install(): Promise<boolean>
}

const AppSettingsContext = createContext<AppSettingsController | undefined>(undefined)

export function useAppSettings(): AppSettingsController | undefined {
  return useContext(AppSettingsContext)
}

export function AppSettingsProvider({
  api,
  children,
}: {
  readonly api: GardenApi["settings"]
  readonly children: ReactNode
}): React.JSX.Element {
  const [preferences, setPreferences] = useState(DEFAULT_APP_PREFERENCES)
  const [update, setUpdate] = useState<AppUpdateStatus>({ state: "unavailable", currentVersion: "—" })
  const [error, setError] = useState<string>()
  const statusRevision = useRef(0)
  const preferenceRevision = useRef(0)

  useEffect(() => {
    if (!api) return
    let active = true
    const updateRead = statusRevision.current
    const preferencesRead = preferenceRevision.current
    const stop = api.onUpdateStatus((status) => {
      if (!active) return
      statusRevision.current += 1
      setUpdate(status)
    })
    void api.read().then((result) => {
      if (!active) return
      if (!result.ok) {
        setError(result.error.message)
        return
      }
      if (preferencesRead === preferenceRevision.current) setPreferences(result.value.preferences)
      if (updateRead === statusRevision.current) setUpdate(result.value.update)
    }).catch(() => {
      if (active) setError("The application settings could not be read.")
    })
    return () => {
      active = false
      stop()
    }
  }, [api])

  const run = async <T,>(operation: () => Promise<IpcResult<T>>): Promise<IpcResult<T>> => {
    setError(undefined)
    const result = await operation().catch(() => ({
      ok: false,
      error: { code: "SERVICE_UNAVAILABLE", message: "The application could not complete the settings operation." },
    }) as const)
    if (!result.ok) setError(result.error.message)
    return result
  }

  const runUpdate = async (operation: () => Promise<IpcResult<AppUpdateStatus>>): Promise<void> => {
    const revision = statusRevision.current
    const result = await run(operation)
    if (result.ok && revision === statusRevision.current) setUpdate(result.value)
  }

  const value: AppSettingsController | undefined = api ? {
    preferences,
    update,
    error,
    save: async (next) => {
      const revision = ++preferenceRevision.current
      const result = await run(() => api.save(next))
      if (!result.ok) return false
      if (revision === preferenceRevision.current) setPreferences(result.value)
      return true
    },
    check: () => runUpdate(() => api.checkUpdate()),
    download: () => runUpdate(() => api.downloadUpdate()),
    install: async () => (await run(() => api.installUpdate())).ok,
  } : undefined

  return (
    <UiLanguageProvider language={preferences.language}>
      <AppSettingsContext.Provider value={value}>{children}</AppSettingsContext.Provider>
    </UiLanguageProvider>
  )
}
