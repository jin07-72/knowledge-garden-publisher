// @vitest-environment node
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, it } from "vitest"
import { createAppPreferencesStore } from "../../src/main/services/appPreferences"
import { DEFAULT_APP_PREFERENCES } from "../../src/shared/appSettings"

it("starts with safe defaults and preserves a check timestamp during preference changes", async () => {
  const root = await mkdtemp(join(tmpdir(), "garden-app-settings-"))
  try {
    const file = join(root, "preferences.json")
    const store = createAppPreferencesStore(file)
    expect(await store.load()).toEqual({ preferences: DEFAULT_APP_PREFERENCES })
    const preferences = {
      ...DEFAULT_APP_PREFERENCES,
      language: "en",
      updateMode: "notify",
      updateFrequency: "weekly",
      defaultNoteVisibility: "private",
    } as const
    await Promise.all([store.markChecked(2100), store.save(preferences), store.markChecked(2000), store.setPendingUpdate(true)])
    expect(await createAppPreferencesStore(file).load()).toEqual({
      preferences,
      checkedAt: 2100,
      pendingUpdate: true,
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it("falls back to safe defaults after an invalid settings file", async () => {
  const root = await mkdtemp(join(tmpdir(), "garden-app-settings-"))
  try {
    const file = join(root, "preferences.json")
    await writeFile(file, '{"preferences":{"updateMode":"inject"}}')
    expect(await createAppPreferencesStore(file).load()).toEqual({ preferences: DEFAULT_APP_PREFERENCES })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
