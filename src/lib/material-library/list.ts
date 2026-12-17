import { z } from 'zod'
import type { LibraryMaterial, Prisma } from '@/generated/prisma/client'
import { db } from '../db'
import { body, json } from '../http'
import { bound, checkProject, type User } from '../auth'
import { searchSchema, pageParams, positiveId, entitySchema } from './contracts'
import { presentFile } from './files'
import { embedText } from './models'
import { searchVectors } from './vectors'
import { nextId } from '../snowflake'
export const resourceFilters = z.object({
  keyword: z.string().trim().optional().describe('关键词，匹配名称、文件名、标签、备注等内容'),
  tag: z.string().trim().optional().describe('按单个完整标签筛选'),
  remark: z.string().trim().optional().describe('按备注中包含的文字筛选'),
  status: z
    .union([z.literal('all'), z.coerce.number().int().min(0).max(1)])
    .default(0)
    .describe('0 启用，1 停用，all 全部'),
  kind: searchSchema.shape.kind.describe('媒体类型，image 图片、video 视频、document 文档、link 链接'),
  episode: positiveId.optional().describe('筛选适用于该集或全集的记录，传正整数'),
})
export const entityFilters = resourceFilters.extend({
  type: entitySchema.shape.type.optional().describe('资产类别，character 角色、scene 场景、prop 道具'),
})
export const materialFilters = resourceFilters.extend({
  processingStatus: z
    .enum(['pending', 'vector', 'completed', 'failed', 'deleting'])
    .optional()
    .describe('处理进度，pending 待处理、vector 向量化、completed 已完成、failed 失败、deleting 删除中'),
  referenceUse: z.coerce
    .number()
    .int()
    .min(1)
    .max(4)
    .optional()
    .describe('参考用途，1 角色、2 场景、3 道具、4 生成视频参考'),
})
function lexical(row: LibraryMaterial, query: string) {
  const q = query.toLowerCase(),
    name = row.name.toLowerCase()
  const subjects = (row.subjects as string[]).map((v) => v.toLowerCase())
  const hay = [
    row.name,
    row.fileName,
    row.remark,
    row.summary,
    row.expressiveMeaning,
    JSON.stringify(row.tags),
    JSON.stringify(row.subjects),
    JSON.stringify(row.locations),
  ]
    .join(' ')
    .toLowerCase()
  const tokens = [q, ...q.split(/[\s，,、。；;]+/).filter((v) => v.length > 1)]
  return (
    (name === q ? 100 : name.includes(q) ? 20 : 0) +
    subjects.filter((v) => v.length > 0 && q.includes(v)).length * 30 +
    tokens.filter((v) => hay.includes(v)).length
  )
}

function episodeWhere(episode?: number) {
  if (!episode) return {}
  const s = String(episode)
  return {
    OR: [
      { applicableEpisodes: '-1' },
      { applicableEpisodes: s },
      { applicableEpisodes: { startsWith: s + ',' } },
      { applicableEpisodes: { endsWith: ',' + s } },
      { applicableEpisodes: { contains: ',' + s + ',' } },
    ],
  }
}
export async function list(dramaId: bigint, entities: boolean, params: URLSearchParams) {
  const { page, pageSize, skip } = pageParams(params)
  const {
    keyword = '',
    tag,
    kind,
    remark,
    status,
    episode,
  } = resourceFilters.parse({
    keyword: params.get('keyword') ?? undefined,
    tag: params.get('tag') ?? undefined,
    kind: params.get('kind') || undefined,
    remark: params.get('remark') ?? undefined,
    status: params.get('status') ?? undefined,
    episode: params.get('episode') ?? undefined,
  })
  const common = {
    dramaId,
    ...(status === 'all' ? {} : { status }),
    kind,
    ...episodeWhere(episode),
    ...(tag ? { tags: { array_contains: [tag] } } : {}),
    ...(remark ? { remark: { contains: remark } } : {}),
  }
  const take = pageSize
  if (entities) {
    const type = entityFilters.shape.type.parse(params.get('type') || undefined)
    const where = { ...common, type }
    const rows = await db.libraryEntity.findMany({
      where,
      orderBy: { id: 'desc' },
      ...(!keyword ? { take, skip } : {}),
    })
    const selected = keyword
      ? rows.filter((r) =>
          [r.name, r.fileName, r.remark, ...(r.tags as string[])]
            .join(' ')
            .toLowerCase()
            .includes(keyword.toLowerCase()),
        )
      : rows
    const total = keyword ? selected.length : await db.libraryEntity.count({ where })
    return json({
      items: (keyword ? selected.slice(skip, skip + take) : selected).map(presentFile),
      page,
      total,
      totalPages: Math.ceil(total / pageSize),
    })
  }
  const processingStatus = materialFilters.shape.processingStatus.parse(
    params.get('processingStatus') || undefined,
  )
  const referenceUse = materialFilters.shape.referenceUse.parse(params.get('referenceUse') || undefined)
  const where: Prisma.LibraryMaterialWhereInput = { ...common, processingStatus, referenceUse }
  const rows = await db.libraryMaterial.findMany({
    where,
    orderBy: { id: 'desc' },
    ...(!keyword ? { take, skip } : {}),
  })
  const selected = keyword ? rows.filter((row) => lexical(row, keyword) > 0) : rows
  const total = keyword ? selected.length : await db.libraryMaterial.count({ where })
  return json({
    items: (keyword ? selected.slice(skip, skip + take) : selected).map(presentFile),
    page,
    total,
    totalPages: Math.ceil(total / pageSize),
  })
}
export async function tags(dramaId: bigint) {
  const groups = await Promise.all([
    db.libraryMaterial.findMany({ where: { dramaId }, select: { tags: true } }),
    db.libraryEntity.findMany({ where: { dramaId }, select: { tags: true } }),
  ])
  return json([...new Set(groups.flat().flatMap((v) => v.tags as string[]))].sort())
}
export async function queryMaterials(request: Request, user: User) {
  const input = searchSchema.parse(await body(request)),
    dramaId = input.dramaId
  await checkProject(user, dramaId)
  const candidates = await db.libraryMaterial.findMany({
    where: {
      dramaId,
      status: 0,
      processingStatus: 'completed',
      ...episodeWhere(input.episode),
      kind: input.kind,
      referenceUse: input.referenceUse,
      ...(input.remark ? { remark: { contains: input.remark } } : {}),
      ...(input.tag ? { tags: { array_contains: [input.tag] } } : {}),
    },
  })
  if (!candidates.length) return json({ mode: input.mode, items: [], total: 0, totalPages: 0, page: 1 })
  const words = candidates
    .map((row) => ({ row, lexical: lexical(row, input.query) }))
    .filter((v) => v.lexical > 0)
    .sort((a, b) => b.lexical - a.lexical)
  let vectorScores: Array<{ id: bigint; score: number }> = []
  if (input.mode !== 'keyword') {
    const vector = await embedText(
      { userId: user.userId, username: user.username, clientId: bound(user), dramaId },
      'query:' + nextId(),
      input.query,
      true,
    )
    vectorScores = await searchVectors(
      vector,
      dramaId,
      candidates.map((r) => r.id),
      Math.min(100, input.topK * 3),
    )
  }
  const scored = new Map<bigint, { row: LibraryMaterial; score: number; matchedBy: string[] }>()
  if (input.mode !== 'vector')
    words.forEach((v, i) =>
      scored.set(v.row.id, { row: v.row, score: 1 / (60 + i + 1), matchedBy: ['keyword'] }),
    )
  vectorScores.forEach((v, i) => {
    const row = candidates.find((r) => r.id === v.id)!
    const prior = scored.get(row.id)
    scored.set(row.id, {
      row,
      score: input.mode === 'vector' ? v.score : (prior?.score ?? 0) + 1 / (60 + i + 1),
      matchedBy: [...(prior?.matchedBy ?? []), 'vector'],
    })
  })
  const identityMatch = (row: LibraryMaterial) =>
    Number(
      (row.subjects as string[]).some((name) => name.length > 0 && input.query.includes(name)) ||
        row.name === input.query,
    )
  const sorted = [...scored.values()]
    .sort((a, b) => identityMatch(b.row) - identityMatch(a.row) || b.score - a.score)
    .slice(0, input.topK)
  return json({
    mode: input.mode,
    items: sorted.map((v) => ({ ...presentFile(v.row), score: v.score, matchedBy: v.matchedBy })),
    page: 1,
    total: sorted.length,
    totalPages: 1,
  })
}
