import { createHash } from 'node:crypto'
import { z } from 'zod'

export const positiveId = z.preprocess(
  (value) => (typeof value === 'string' && /^[1-9]\d*$/.test(value) ? Number(value) : value),
  z.number().int().positive().max(2147483647),
)
export const idSchema = z
  .string()
  .refine((v) => /^[1-9]\d{0,18}$/.test(v) && BigInt(v) <= 9223372036854775807n, 'ID 格式错误')
export const idsSchema = z
  .object({
    ids: z
      .array(idSchema)
      .min(1)
      .max(100)
      .transform((v) => [...new Set(v)].map(BigInt)),
  })
  .strict()
export const materialIdsSchema = z
  .string()
  .max(20000)
  .transform((value, ctx) => {
    if (!value.trim()) return ''
    const parts = value.split(',').map((v) => v.trim())
    if (!parts.every((v) => idSchema.safeParse(v).success)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: '关联物料须为英文逗号分隔的 ID' })
      return z.NEVER
    }
    return [...new Set(parts)].join(',')
  })
export const nameSchema = z.string().trim().min(1).max(255)
export const episodesSchema = z
  .string()
  .max(2000)
  .transform((value, ctx) => {
    const parts = value.split(',').map((v) => v.trim())
    if (parts.length === 1 && parts[0] === '-1') return '-1'
    if (!parts.length || parts.some((v) => !/^[1-9]\d{0,5}$/.test(v))) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: '集数须为正整数，以逗号分隔；-1 单独表示全集' })
      return z.NEVER
    }
    return [...new Set(parts.map(Number))].sort((a, b) => a - b).join(',')
  })
const strings = z
  .array(z.string().trim().min(1).max(255))
  .max(100)
  .transform((v) => [...new Set(v)])
export const rangesSchema = z
  .array(
    z
      .object({
        startSec: z.number().min(0),
        endSec: z.number().positive(),
        description: z.string().trim().min(1).max(1000),
        quality: z.enum(['good', 'usable', 'poor']).optional(),
      })
      .strict()
      .refine((v) => v.endSec > v.startSec, '结束时间须晚于开始时间'),
  )
  .max(200)
export const semanticSchema = z
  .object({
    name: nameSchema,
    referenceUse: z.number().int().min(1).max(4).nullable(),
    applicableEpisodes: episodesSchema.nullable(),
    summary: z.string().trim().min(1).max(6000),
    expressiveMeaning: z.string().trim().max(3000),
    tags: strings,
    subjects: strings,
    locations: strings,
    qualityIssues: strings,
    usableRanges: rangesSchema,
  })
  .strict()
export const materialPatchSchema = semanticSchema
  .partial()
  .extend({
    status: z.number().int().min(0).max(1).optional(),
    remark: z.string().max(10000).nullable().optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, '修改字段不能为空')
export const bulkPatchSchema = z
  .object({
    ids: idsSchema.shape.ids,
    changes: z
      .object({
        referenceUse: z.number().int().min(1).max(4).nullable().optional(),
        applicableEpisodes: episodesSchema.nullable().optional(),
        status: z.number().int().min(0).max(1).optional(),
        remark: z.string().max(10000).nullable().optional(),
      })
      .strict()
      .refine((v) => Object.keys(v).length > 0, '修改字段不能为空'),
  })
  .strict()
export const entitySchema = z
  .object({
    name: nameSchema,
    type: z.enum(['character', 'scene', 'prop']),
    materialIds: materialIdsSchema.default(''),
    tags: strings.default([]),
    applicableEpisodes: episodesSchema.default('-1'),
    status: z.number().int().min(0).max(1).default(0),
    remark: z.string().max(10000).nullable().optional(),
  })
  .strict()
export const searchSchema = z
  .object({
    dramaId: idSchema.transform(BigInt),
    query: z.string().trim().min(1).max(2000),
    tag: z.string().max(255).optional(),
    mode: z.enum(['keyword', 'vector', 'hybrid']).default('hybrid'),
    episode: positiveId.optional(),
    referenceUse: z.number().int().min(1).max(4).optional(),
    kind: z.enum(['image', 'video', 'link', 'document']).optional(),
    topK: z.number().int().min(1).max(50).default(5),
    remark: z.string().trim().max(10000).optional(),
  })
  .strict()
export function hasEpisode(value: string | null, episode?: number): boolean {
  return episode === undefined || value === '-1' || Boolean(value?.split(',').includes(String(episode)))
}
export function hashText(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}
export function vectorText(v: {
  name: string
  summary: string | null
  expressiveMeaning: string | null
  subjects: unknown
  locations: unknown
  tags: unknown
}): string {
  return [
    `名称：${v.name}`,
    `摘要：${v.summary ?? ''}`,
    `表达含义：${v.expressiveMeaning ?? ''}`,
    `主体：${JSON.stringify(v.subjects)}`,
    `场景：${JSON.stringify(v.locations)}`,
    `标签：${JSON.stringify(v.tags)}`,
  ].join('\n')
}
export function checkRanges(kind: string, durationSec: number, ranges: z.infer<typeof rangesSchema>): void {
  if (kind !== 'video' && ranges.length) throw new Error('只有视频能填写可用时间段')
  if (ranges.some((r) => r.endSec > durationSec + 0.05)) throw new Error('可用时间段超出视频时长')
}
export function pageParams(params: URLSearchParams) {
  const page = positiveId.parse(params.get('page') ?? 1)
  const pageSize = z.coerce
    .number()
    .int()
    .min(1)
    .max(100)
    .parse(params.get('pageSize') ?? 20)
  return { page, pageSize, skip: (page - 1) * pageSize }
}

export const IMAGE_EXTENSIONS = new Set(['.bmp', '.gif', '.jpeg', '.jpg', '.png', '.tif', '.tiff', '.webp'])
export const VIDEO_EXTENSIONS = new Set(['.avi', '.m4v', '.mkv', '.mov', '.mp4', '.webm'])
export const DOCUMENT_EXTENSIONS = new Set(['.pdf', '.txt', '.md', '.docx'])
export const importSchema = z
  .object({
    target: z.enum(['materials', 'entities']),
    name: nameSchema.optional(),
    type: z.enum(['character', 'scene', 'prop']).optional(),
    referenceUse: semanticSchema.shape.referenceUse.optional(),
    applicableEpisodes: episodesSchema.nullable().optional(),
    tags: strings.default([]),
    materialIds: materialIdsSchema.default(''),
    remark: z.string().trim().max(10000).optional(),
  })
  .strict()
  .refine(
    (x) => (x.target === 'materials' ? !x.materialIds && !x.type : !!x.type),
    '请核对入库类型及关联物料',
  )
export type ImportOptions = z.infer<typeof importSchema>
