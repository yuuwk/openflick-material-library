import { extname } from 'node:path'
import { z } from 'zod'
import { Prisma, type LibraryMaterial } from '@/generated/prisma/client'
import { db } from '../db'
import { ApiError, body, json, missing, record } from '../http'
import { allowed, bound, checkProject, type User } from '../auth'
import { config, profile } from '../config'
import { nextId } from '../snowflake'
import { resultSchema } from '../search'
import { importSchema, idSchema, pageParams } from './contracts'
import { lockProject, validateReferences } from './relations'
import { tempDir, readUpload, putFile, removeFiles } from './files'

export const queue = profile + ':material-library'
export const jobContext = z.union([
  z.object({
    input: importSchema,
    keyword: z.string().optional(),
    results: resultSchema.array().optional(),
    // 仅用户显式重试时更换，崩溃后的自动恢复仍沿用原模型操作键。
    retryToken: z.string().min(1).max(64).optional(),
  }),
  z.object({ download: z.object({ result: resultSchema }).strict() }).strict(),
])
export const historyImport = z
  .object({
    historyId: idSchema.describe('本人搜索记录的 ID，使用十进制字符串'),
    indexes: z
      .array(z.number().int().min(0))
      .min(1)
      .max(100)
      .describe('原始搜索结果的下标，从 0 开始，最多 100 项'),
    input: importSchema.describe('所选结果共用的入库选项'),
  })
  .strict()
export async function enqueue(request: Request, user: User, dramaId: bigint) {
  const clientId = bound(user)
  const id = nextId()
  const owner = { id, userId: user.userId, createdBy: user.username, clientId, dramaId, queue }
  if (request.headers.get('content-type')?.startsWith('multipart/form-data')) {
    return tempDir(async (dir) => {
      const { input, fileName, path } = await readUpload(request, dir)
      // Only a file accepted from this authenticated request can become a staging key.
      const ossKey = config.oss.prefix + 'uploads/' + id + extname(fileName).toLowerCase()
      await checkProject(user, dramaId)
      await putFile(ossKey, path)
      try {
        await db.$transaction(async (tx) => {
          await lockProject(tx, dramaId)
          await validateReferences(tx, dramaId, input.materialIds)
          await tx.materialJob.create({
            data: { ...owner, ossKey, type: 'upload', title: fileName, context: { input } },
          })
        })
      } catch (e) {
        await removeFiles([ossKey])
        throw e
      }
      return json({ jobId: id }, 202)
    })
  }
  const { historyId, indexes, input } = historyImport.parse(await body(request))
  if (input.archiveEntries) throw new ApiError('搜索入库不支持 ZIP 逐项配置')
  const history = record(
    await db.searchHistory.findFirst({ where: { id: BigInt(historyId), userId: user.userId } }),
  )
  const list = resultSchema.array().parse(history.results)
  const results = [...new Set(indexes)].map((i) => record(list[i]))
  if (input.target === 'entities' && results.some((row) => row.kind === 'link'))
    throw new ApiError('资产仅支持实际图片或视频文件，请将链接保存为物料')
  await db.$transaction(async (tx) => {
    await lockProject(tx, dramaId)
    await validateReferences(tx, dramaId, input.materialIds)
    await tx.materialJob.create({
      data: {
        ...owner,
        type: 'search',
        title: history.query,
        context: { input, keyword: history.keyword, results },
      },
    })
  })
  return json({ jobId: id }, 202)
}
export async function schedule(
  tx: Prisma.TransactionClient,
  material: LibraryMaterial,
  type: 'retry' | 'vector',
) {
  const { id: materialId, uploadedBy: userId, createdBy, clientId, dramaId, name } = material
  if (type === 'vector' && !material.summary) throw new ApiError('请先完成盘点')
  const active = await tx.materialJob.findFirst({
    where: { dramaId, materialId, status: { in: ['queued', 'running'] } },
  })
  if (active) return active.id
  if (material.processingStatus === 'deleting') throw new ApiError('物料正在删除', 409)
  await tx.libraryMaterial.update({ where: { id: materialId }, data: { processingStatus: 'pending' } })
  const id = nextId()
  await tx.materialJob.create({
    data: {
      id,
      dramaId,
      userId,
      createdBy,
      clientId,
      queue,
      materialId,
      type,
      title: name,
      context: { input: { target: 'materials', tags: [], materialIds: '' } },
    },
  })
  return id
}
export const jobStatus = z.enum([
  'all',
  'queued',
  'running',
  'completed',
  'partialFailed',
  'failed',
  'cancelled',
])
export async function listJobs(request: Request, user: User, dramaId?: bigint) {
  const params = new URL(request.url).searchParams,
    { page, pageSize, skip } = pageParams(params)
  if (dramaId && params.get('watch') === '1')
    return json({
      remaining: await db.materialJob.count({
        where: { queue, dramaId, status: { in: ['running', 'queued'] } },
      }),
    })
  const status = jobStatus.parse(params.get('status') || 'all')
  const where = { dramaId, queue, drama: allowed(user), ...(status !== 'all' ? { status } : {}) }
  const [items, total] = await db.$transaction([
    db.materialJob.findMany({
      where,
      orderBy: { id: 'desc' },
      take: pageSize,
      skip,
      select: {
        id: true,
        dramaId: true,
        drama: { select: { name: true } },
        type: true,
        title: true,
        status: true,
        createdAt: true,
        error: true,
        items: {
          select: {
            originalPath: true,
            error: true,
            status: true,
            materialId: true,
            entityId: true,
            stage: true,
          },
        },
      },
    }),
    db.materialJob.count({ where }),
  ])
  return json({ items, page, total, totalPages: Math.ceil(total / pageSize) })
}
export async function markInterrupted(
  tx: Prisma.TransactionClient,
  job: { id: bigint; materialId: bigint | null },
  status: 'cancelled' | 'failed',
) {
  const unfinished = { jobId: job.id, status: { in: ['pending', 'running'] } }
  const items = await tx.materialJobItem.findMany({ where: unfinished, select: { materialId: true } })
  const ids = [job.materialId, ...items.map((item) => item.materialId)].filter(
    (id): id is bigint => id != null,
  )
  await tx.materialJobItem.updateMany({ where: unfinished, data: { status } })
  await tx.libraryMaterial.updateMany({
    where: { id: { in: ids }, processingStatus: { in: ['pending', 'vector'] } },
    data: { processingStatus: 'failed' },
  })
}
export async function controlJob(request: Request, user: User, id: bigint, action: string) {
  const job = record(await db.materialJob.findFirst({ where: { id, queue, drama: allowed(user) } }))
  if (request.method !== 'POST') return missing()
  if (action === 'cancel') {
    await db.$transaction(async (tx) => {
      const result = await tx.materialJob.updateMany({
        where: { id, status: { in: ['queued', 'running'] } },
        data: { status: 'cancelled', finishedAt: new Date() },
      })
      if (!result.count) throw new ApiError('任务已经结束', 409)
      await markInterrupted(tx, job, 'cancelled')
    })
    return json({ status: 'cancelled' })
  }
  if (action === 'retry') {
    const context = jobContext.parse(job.context)
    const updated = await db.$transaction(async (tx) => {
      await lockProject(tx, job.dramaId)
      const unknownCall = await tx.materialModelCall.findFirst({
        where: { jobId: id, status: 'unknown' },
        select: { id: true },
      })
      const result = await tx.materialJob.updateMany({
        where: { id, workerId: null, status: { in: ['cancelled', 'failed', 'partialFailed'] } },
        data: {
          status: 'queued',
          error: null,
          attempts: 0,
          finishedAt: null,
          ...('download' in context || !unknownCall
            ? {}
            : { context: { ...context, retryToken: String(nextId()) } }),
        },
      })
      if (!result.count) throw new ApiError('任务仍在运行或已完成，请稍后刷新', 409)
      const unfinished = { jobId: id, status: { notIn: ['created', 'reused', 'skipped'] } }
      const items = await tx.materialJobItem.findMany({ where: unfinished })
      const ids = [
        ...new Set(
          [job.materialId, ...items.map((item) => item.materialId)].filter((id): id is bigint => id !== null),
        ),
      ]
      if (ids.length) {
        const pending = await tx.libraryMaterial.updateMany({
          where: { id: { in: ids }, processingStatus: 'failed' },
          data: { processingStatus: 'pending' },
        })
        if (pending.count !== ids.length)
          throw new ApiError('物料已删除、恢复或正由其他任务处理，请刷新后查看', 409)
      }
      await tx.materialJobItem.updateMany({ where: unfinished, data: { status: 'pending', error: null } })
      return result
    })
    return json(updated, 202)
  }
  return missing()
}
