import { z } from "zod"

export const appPreferencesSchema = z.strictObject({
  language: z.enum(["system", "zh-CN", "en"]),
  updateMode: z.enum(["off", "notify", "download"]),
  updateFrequency: z.enum(["startup", "daily", "weekly"]),
  defaultNoteVisibility: z.enum(["public", "private"]),
})

export type AppPreferences = Readonly<z.infer<typeof appPreferencesSchema>>

export const DEFAULT_APP_PREFERENCES: AppPreferences = Object.freeze({
  language: "zh-CN",
  updateMode: "off",
  updateFrequency: "daily",
  defaultNoteVisibility: "public",
})

export const checkedAtSchema = z.number().int().nonnegative().max(8_640_000_000_000_000)

export const appUpdateStatusSchema = z.strictObject({
  state: z.enum([
    "idle", "checking", "current", "available", "downloading",
    "ready", "no-release", "unavailable", "error",
  ]),
  currentVersion: z.string().min(1).max(80),
  targetVersion: z.string().min(1).max(80).optional(),
  checkedAt: checkedAtSchema.optional(),
  percent: z.number().min(0).max(100).optional(),
})

export type AppUpdateStatus = Readonly<z.infer<typeof appUpdateStatusSchema>>

export const appSettingsSnapshotSchema = z.strictObject({
  preferences: appPreferencesSchema,
  update: appUpdateStatusSchema,
})

export type AppSettingsSnapshot = Readonly<z.infer<typeof appSettingsSnapshotSchema>>
