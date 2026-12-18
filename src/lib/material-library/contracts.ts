import { createHash } from 'node:crypto'
import { z } from 'zod'
import {
  DOCUMENT_EXTENSIONS,
  IMAGE_EXTENSIONS,
  VIDEO_EXTENSIONS,
  isSafeArchiveEntryName,
  isMediaFile,
  isUploadableFile,
} from './upload-rules'
export { DOCUMENT_EXTENSIONS, IMAGE_EXTENSIONS, VIDEO_EXTENSIONS }

export const positiveId = z.preprocess(
  (value) => (typeof value === 'string' && /^[1-9]\d*$/.test(value) ? Number(value) : value),
  z.number().int().positive().max(2147483647),
)
export const idSchema = z
  .string()
  .refine((v) => /^[1-9]\d{0,18}$/.test(v) && BigInt(v) <= 9223372036854775807n, 'ID 格式错误')
  .describe('雪花 ID，使用十进制字符串，最大 9223372036854775807')
export const idsSchema = z
  .object({
    ids: z
      .array(idSchema)
      .min(1)
      .max(100)
      .transform((v) => [...new Set(v)].map(BigInt))
      .describe('同一项目中需要批量操作的 ID，最多 100 个'),
  })
  .strict()
export const rightsSchema = z
  .object({
    license: z.string().max(255).optional().describe('授权许可证名称'),
    licenseUrl: z.string().max(2048).url().optional().describe('授权许可证链接'),
    artist: z.string().max(2000).optional().describe('素材作者或权利人'),
    credit: z.string().max(3000).optional().describe('素材来源或版权归属'),
    attribution: z.string().max(3000).optional().describe('使用时需要保留的署名文本'),
  })
  .strict()
  .describe('来源素材的授权与署名信息')
export type MediaRights = z.infer<typeof rightsSchema>
export const materialIdsSchema = z
  .string()
  .max(20000)
  .describe('同项目物料 ID 用英文逗号分隔，空字符串解除关联')
  .transform((value, ctx) => {
    if (!value.trim()) return ''
    const parts = value.split(',').map((v) => v.trim())
    if (!parts.every((v) => idSchema.safeParse(v).success)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: '关联物料须为英文逗号分隔的 ID' })
      return z.NEVER
    }
    return [...new Set(parts)].join(',')
  })
export const nameSchema = z.string().trim().min(1).max(255).describe('去除首尾空白后的显示名称')
export const episodesSchema = z
  .string()
  .max(2000)
  .describe('正整数集数用英文逗号分隔，-1 表示全集')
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
        startSec: z.number().min(0).describe('片段起点，单位秒'),
        endSec: z.number().positive().describe('片段终点，单位秒，必须晚于起点且不超过视频时长'),
        description: z.string().trim().min(1).max(1000).describe('此片段的内容或适合使用的镜头'),
        quality: z
          .enum(['good', 'usable', 'poor'])
          .optional()
          .describe('片段质量，good 良好、usable 可用、poor 较差'),
      })
      .strict()
      .refine((v) => v.endSec > v.startSec, '结束时间须晚于开始时间'),
  )
  .max(200)
export const semanticSchema = z
  .object({
    name: nameSchema,
    referenceUse: z
      .number()
      .int()
      .min(1)
      .max(4)
      .describe('1 角色，2 场景，3 道具，4 生成视频参考')
      .nullable(),
    applicableEpisodes: episodesSchema.nullable(),
    summary: z.string().trim().min(1).max(6000).describe('物料内容摘要，供检索和选材使用'),
    expressiveMeaning: z.string().trim().max(3000).describe('画面传达的含义、情绪或叙事作用'),
    tags: strings.describe('用于筛选和检索的标签列表'),
    subjects: strings.describe('画面中的人物、物体等主体名称'),
    locations: strings.describe('涉及的地点或场景'),
    qualityIssues: strings.describe('模糊、水印等影响使用的问题'),
    usableRanges: rangesSchema.describe('视频可用片段，非视频须为空数组'),
  })
  .strict()
export const materialPatchSchema = semanticSchema
  .partial()
  .extend({
    status: z.number().int().min(0).max(1).optional().describe('启用状态，0 启用、1 停用'),
    remark: z.string().max(10000).nullable().optional().describe('备注信息'),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, '修改字段不能为空')
export const bulkPatchSchema = z
  .object({
    ids: idsSchema.shape.ids,
    changes: z
      .object({
        referenceUse: z
          .number()
          .int()
          .min(1)
          .max(4)
          .nullable()
          .optional()
          .describe('参考用途，1 角色、2 场景、3 道具、4 生成视频参考'),
        applicableEpisodes: episodesSchema.nullable().optional(),
        status: z.number().int().min(0).max(1).optional().describe('启用状态，0 启用、1 停用'),
        remark: z.string().max(10000).nullable().optional().describe('备注信息'),
      })
      .strict()
      .refine((v) => Object.keys(v).length > 0, '修改字段不能为空')
      .describe('所有选中物料共用的修改内容，至少提供一项'),
  })
  .strict()
export const entitySchema = z
  .object({
    name: nameSchema,
    type: z.enum(['character', 'scene', 'prop']).describe('资产类型，character 角色、scene 场景、prop 道具'),
    materialIds: materialIdsSchema.default(''),
    tags: strings.default([]).describe('用于筛选和检索的标签列表'),
    applicableEpisodes: episodesSchema.nullable().default('-1'),
    status: z.number().int().min(0).max(1).default(0).describe('启用状态，0 启用、1 停用'),
    remark: z.string().max(10000).nullable().optional().describe('备注信息'),
  })
  .strict()
export const searchSchema = z
  .object({
    dramaId: idSchema.transform(BigInt).describe('要检索的项目 ID，使用十进制字符串'),
    query: z.string().trim().min(1).max(2000).describe('检索需求或搜索原词'),
    tag: z.string().max(255).optional().describe('按单个完整标签筛选'),
    mode: z
      .enum(['keyword', 'vector', 'hybrid'])
      .default('hybrid')
      .describe('检索方式，keyword 文字、vector 向量、hybrid 混合'),
    episode: positiveId.optional().describe('筛选适用于该集或全集的记录，传正整数'),
    referenceUse: z
      .number()
      .int()
      .min(1)
      .max(4)
      .optional()
      .describe('参考用途，1 角色、2 场景、3 道具、4 生成视频参考'),
    kind: z
      .enum(['image', 'video', 'link', 'document'])
      .optional()
      .describe('媒体类型，image 图片、video 视频、document 文档、link 链接'),
    topK: z.number().int().min(1).max(50).default(5).describe('按得分返回的最大条数'),
    remark: z.string().trim().max(10000).optional().describe('备注信息'),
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
export const pageQuery = z.object({
  page: positiveId.default(1).describe('页码，从 1 开始'),
  pageSize: z.coerce.number().int().min(1).max(100).default(20).describe('每页返回的条数，最多 100 条'),
})
export function pageParams(params: URLSearchParams) {
  const { page, pageSize } = pageQuery.parse({
    page: params.get('page') ?? undefined,
    pageSize: params.get('pageSize') ?? undefined,
  })
  return { page, pageSize, skip: (page - 1) * pageSize }
}

const importFields = {
  name: nameSchema.optional(),
  type: z
    .enum(['character', 'scene', 'prop'])
    .describe('资产类型，character 角色、scene 场景、prop 道具')
    .optional(),
  referenceUse: semanticSchema.shape.referenceUse.optional(),
  applicableEpisodes: episodesSchema.nullable().optional(),
  tags: strings.default([]).describe('用于筛选和检索的标签列表'),
  remark: z.string().trim().max(10000).optional().describe('备注信息'),
}
export const archiveEntrySchema = z
  .object({
    path: z
      .string()
      .min(1)
      .max(500)
      .describe('ZIP 内的相对文件路径')
      .refine(isSafeArchiveEntryName, 'ZIP 相对路径不安全')
      .refine(isUploadableFile, 'ZIP 包含不支持的文件格式'),
    ...importFields,
  })
  .strict()
export type ArchiveEntryOptions = z.infer<typeof archiveEntrySchema>
export const importSchema = z
  .object({
    target: z.enum(['materials', 'entities']).describe('入库位置，materials 物料库、entities 资产库'),
    ...importFields,
    materialIds: materialIdsSchema.default(''),
    archiveEntries: z
      .array(archiveEntrySchema)
      .min(1)
      .max(500)
      .optional()
      .describe('ZIP 内每个文件的独立入库配置，最多 500 项'),
  })
  .strict()
  .superRefine((input, ctx) => {
    if (!input.archiveEntries) {
      if (input.target === 'materials' ? !!input.materialIds || !!input.type : !input.type)
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: '请核对入库类型及关联物料' })
      return
    }
    if (
      input.name ||
      input.type ||
      input.referenceUse ||
      input.applicableEpisodes ||
      input.tags.length ||
      input.remark ||
      (input.target === 'materials' && input.materialIds)
    ) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'ZIP 文件请使用逐项配置，公共字段仅保留资产关联' })
    }
    const paths = new Set<string>()
    input.archiveEntries.forEach((entry, index) => {
      const identity = entry.path.toLowerCase()
      if (paths.has(identity))
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['archiveEntries', index, 'path'],
          message: 'ZIP 相对路径重复',
        })
      paths.add(identity)
      if (input.target === 'entities' && !entry.type)
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['archiveEntries', index, 'type'],
          message: '请选择资产类型',
        })
      if (input.target === 'entities' && !isMediaFile(entry.path))
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['archiveEntries', index, 'path'],
          message: '资产 ZIP 仅支持图片和视频',
        })
      if (input.target === 'materials' && entry.type)
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['archiveEntries', index, 'type'],
          message: '物料不能填写资产类型',
        })
    })
  })
export type ImportOptions = z.infer<typeof importSchema>
