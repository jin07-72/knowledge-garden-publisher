import { z } from "zod"

export const WORDPRESS_REQUEST = "garden:wordpress:request"
const kind = z.enum(["posts", "pages"])
const id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER)
const revision = z.string().regex(/^[a-f0-9]{64}$/)
const color = z.string().regex(/^#[a-f0-9]{6}$/i)
const appearanceValues = z.strictObject({
  background: color.optional(), text: color.optional(), heading: color.optional(), link: color.optional(),
  fontSize: z.number().min(10).max(32).optional(),
  lineHeight: z.number().min(1).max(3).optional(),
  width: z.number().min(32).max(120).optional(),
})
export type WordPressAppearanceValues = z.infer<typeof appearanceValues>

export const wordpressRequestSchema = z.discriminatedUnion("method", [
  z.strictObject({ method: z.literal("connect"), url: z.string().trim().max(2048), username: z.string().trim().min(1).max(120), password: z.string().min(1).max(128) }),
  z.strictObject({ method: z.literal("disconnect") }),
  z.strictObject({ method: z.literal("list"), kind, page: z.number().int().min(1).max(10_000) }),
  z.strictObject({ method: z.literal("read"), kind, id }),
  z.strictObject({ method: z.literal("save"), kind, id: id.optional(), revision: revision.optional(),
    title: z.string().trim().min(1).max(256), body: z.string().max(2_000_000) }),
  z.strictObject({ method: z.literal("trash"), kind, id, revision }),
  z.strictObject({ method: z.literal("appearance") }),
  z.strictObject({ method: z.literal("applyAppearance"), revision, values: appearanceValues }),
  z.strictObject({ method: z.literal("undoAppearance") }),
])

export type WordPressRequest = z.infer<typeof wordpressRequestSchema>
export type WordPressContentKind = z.infer<typeof kind>
export interface WordPressArticle {
  readonly type: "article"
  readonly id: number
  readonly title: string
  readonly body: string
  readonly status: string
  readonly revision: string
}
export type WordPressResult =
  | { readonly type: "connection"; readonly url: string }
  | { readonly type: "done" }
  | { readonly type: "list"; readonly items: readonly { readonly id: number; readonly title: string; readonly status: string }[]; readonly pages: number }
  | WordPressArticle
  | { readonly type: "appearance"; readonly revision: string; readonly values: WordPressAppearanceValues; readonly canUndo: boolean }
export type WordPressClient = (request: WordPressRequest) => Promise<WordPressResult>
export const wordpressResultSchema: z.ZodType<WordPressResult> = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("connection"), url: z.string().max(2048) }),
  z.strictObject({ type: z.literal("done") }),
  z.strictObject({ type: z.literal("list"), pages: z.number().int().min(1).max(10_000),
    items: z.array(z.strictObject({ id, title: z.string(), status: z.string() })).max(30) }),
  z.strictObject({ type: z.literal("article"), id, title: z.string(), body: z.string(), status: z.string(), revision }),
  z.strictObject({ type: z.literal("appearance"), revision, canUndo: z.boolean(), values: appearanceValues }),
])
