import { randomUUID } from "node:crypto"
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises"
import { dirname } from "node:path"
import { z } from "zod"
import {
  appPreferencesSchema,
  checkedAtSchema,
  DEFAULT_APP_PREFERENCES,
  type AppPreferences,
} from "../../shared/appSettings"

const preferencesFileSchema = z.strictObject({
  preferences: appPreferencesSchema,
  checkedAt: checkedAtSchema.optional(),
  pendingUpdate: z.boolean().optional(),
})

type StoredPreferences = z.infer<typeof preferencesFileSchema>

export function createAppPreferencesStore(file: string) {
  let writes = Promise.resolve()

  const load = async (): Promise<StoredPreferences> => {
    const contents = await readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error
      return undefined
    })
    if (contents !== undefined) {
      try {
        const stored = preferencesFileSchema.safeParse(JSON.parse(contents))
        if (stored.success) return stored.data
      } catch {
        // An interrupted edit or obsolete settings file falls back to defaults.
      }
    }
    return { preferences: DEFAULT_APP_PREFERENCES }
  }

  const persist = async (data: StoredPreferences): Promise<void> => {
    await mkdir(dirname(file), { recursive: true })
    const pending = `${file}.${randomUUID()}.tmp`
    await writeFile(pending, JSON.stringify(data, null, 2) + "\n", { flag: "wx", mode: 0o600 })
    try {
      await rename(pending, file)
    } finally {
      await unlink(pending).catch(() => undefined)
    }
  }

  const serialize = <T>(action: () => Promise<T>): Promise<T> => {
    const result = writes.then(action)
    writes = result.then(() => undefined, () => undefined)
    return result
  }

  return {
    load: () => serialize(load),
    save: (input: AppPreferences) => serialize(async () => {
      const next = { ...(await load()), preferences: appPreferencesSchema.parse(input) }
      await persist(next)
      return next
    }),
    markChecked: (input: number) => serialize(async () => {
      const checkedAt = checkedAtSchema.parse(input)
      const current = await load()
      if ((current.checkedAt ?? -1) < checkedAt) await persist({ ...current, checkedAt })
    }),
    setPendingUpdate: (pendingUpdate: boolean) => serialize(async () => {
      const current = await load()
      if (Boolean(current.pendingUpdate) !== pendingUpdate) await persist({ ...current, pendingUpdate })
    }),
  }
}
