import { z } from 'zod'
import { db } from '../db'
import { ApiError, body, json, missing, record } from '../http'
import {
  entitySchema,
  idsSchema,
  idSchema,
  materialPatchSchema,
  bulkPatchSchema,
  hashText,
  vectorText,
  checkRanges,
} from './contracts'
import { list } from './list'
import { schedule } from './jobs'
import { lockProject, validateReferences, detachReferences, splitIds } from './relations'
import { presentFile, removeFiles, signed } from './files'

export const removeInput = idsSchema.extend({
  confirmDetach: z.boolean().default(false).describe('已确认解除关联后才可传 true'),
})
export const entityPatch = entitySchema.partial()
export const processInput = z.object({
  operation: z.enum(['retry', 'rebuildVector']).describe('retry 重试处理，rebuildVector 仅重建向量'),
})
async function remove(request: Request, dramaId: bigint, entity: boolean) {
  const { ids, confirmDetach } = removeInput.parse(await body(request))
  const where = { dramaId, id: { in: ids } }
  // 先预检整批并冻结关联。清理失败的行保留文件 Key，允许重试。
  const targets = await db.$transaction(async (tx) => {
    await lockProject(tx, dramaId)
    if (entity) {
      const assets = await tx.libraryEntity.findMany({ where })
      if (assets.length !== ids.length) missing()
      return assets.map((row) => ({ id: row.id, keys: [row.ossKey] }))
    }
    const rows = await tx.libraryMaterial.findMany({ where })
    if (rows.length !== ids.length) missing()
    const inProgress = { OR: [{ status: { in: ['queued', 'running'] } }, { workerId: { not: null } }] }
    if (
      await tx.materialJob.count({
        where: {
          dramaId,
          ...inProgress,
          AND: [
            {
              OR: [
                { materialId: { in: ids } },
                { items: { some: { materialId: { in: ids }, status: { notIn: ['created', 'reused'] } } } },
              ],
            },
          ],
        },
      })
    )
      throw new ApiError('物料仍在处理，请先取消对应任务并等待释放', 409)
    await detachReferences(tx, dramaId, ids, confirmDetach, true)
    await tx.libraryMaterial.updateMany({ where, data: { processingStatus: 'deleting' } })
    return rows.map((row) => ({
      id: row.id,
      keys: [...(row.ossKey ? [row.ossKey] : []), ...(row.keyframes as string[])],
    }))
  })
  const failedIds: bigint[] = []
  for (const row of targets) {
    try {
      await removeFiles(row.keys)
      if (entity) await db.libraryEntity.delete({ where: { id: row.id, dramaId } })
      else
        await db.$transaction(async (tx) => {
          await lockProject(tx, dramaId)
          await detachReferences(tx, dramaId, [row.id], true)
          await tx.libraryMaterial.delete({ where: { id: row.id, dramaId, processingStatus: 'deleting' } })
        })
    } catch {
      failedIds.push(row.id)
    }
  }
  return json({
    deletedCount: ids.length - failedIds.length,
    failedIds,
    ...(failedIds.length ? { warning: failedIds.length + ' 项未完成清理，请稍后重试删除' } : {}),
  })
}

async function edit(request: Request, dramaId: bigint, entity: boolean, id: bigint) {
  const where = { id, dramaId }
  const input = await body(request)
  if (entity) {
    const changes = entityPatch.parse(input)
    await db.$transaction(async (tx) => {
      await lockProject(tx, dramaId)
      await validateReferences(tx, dramaId, changes.materialIds ?? '')
      await tx.libraryEntity.update({ where, data: changes })
    })
    return json({ updated: true })
  }
  const changes = materialPatchSchema.parse(input)
  await db.$transaction(async (tx) => {
    await lockProject(tx, dramaId)
    const row = record(await tx.libraryMaterial.findFirst({ where }))
    if (row.processingStatus !== 'completed') throw new ApiError('处理完成后才能编辑物料', 409)
    if (changes.usableRanges)
      try {
        checkRanges(
          row.kind,
          Number((row.technical as { durationSec?: number }).durationSec ?? 0),
          changes.usableRanges,
        )
      } catch (e) {
        throw new ApiError((e as Error).message)
      }
    const updated = await tx.libraryMaterial.update({
      where: { ...where, updatedAt: row.updatedAt },
      data: changes,
    })
    if (hashText(vectorText(updated)) !== row.contentHash) await schedule(tx, updated, 'vector')
  })
  return json({ updated: true })
}
async function processMaterial(request: Request, dramaId: bigint, id: bigint) {
  const { operation } = processInput.parse(await body(request))
  const jobId = await db.$transaction(async (tx) => {
    await lockProject(tx, dramaId)
    const row = record(await tx.libraryMaterial.findFirst({ where: { dramaId, id } }))
    if (
      await tx.materialJobItem.count({
        where: {
          materialId: id,
          status: { in: ['pending', 'running'] },
          job: { OR: [{ status: { in: ['running', 'queued'] } }, { workerId: { not: null } }] },
        },
      })
    )
      throw new ApiError('已有任务在处理该物料', 409)
    return schedule(tx, row, operation === 'retry' ? 'retry' : 'vector')
  })
  return json({ jobId }, 202)
}
export async function resources(request: Request, dramaId: bigint, entity: boolean, path: string[]) {
  const method = request.method
  if (!path.length && method === 'GET') return list(dramaId, entity, new URL(request.url).searchParams)
  if (path.length === 1 && path[0] === 'batch-delete' && method === 'POST')
    return remove(request, dramaId, entity)
  if (path.length === 1 && path[0] === 'batch' && method === 'PATCH' && !entity) {
    const input = bulkPatchSchema.parse(await body(request))
    await db.$transaction(async (tx) => {
      await lockProject(tx, dramaId)
      const changed = await tx.libraryMaterial.updateMany({
        where: { id: { in: input.ids }, dramaId, processingStatus: 'completed' },
        data: input.changes,
      })
      if (changed.count !== input.ids.length) throw new ApiError('只可修改当前项目已处理完成的物料', 409)
    })
    return json({ updatedCount: input.ids.length })
  }
  const id = BigInt(idSchema.parse(path[0])),
    where = { id, dramaId }
  if (path.length === 1 && method === 'PATCH') return edit(request, dramaId, entity, id)
  if (!entity && path.length === 2 && path[1] === 'process' && method === 'POST')
    return processMaterial(request, dramaId, id)
  if (method !== 'GET') return missing()
  const row = record(
    entity ? await db.libraryEntity.findFirst({ where }) : await db.libraryMaterial.findFirst({ where }),
  )
  if (path.length === 2 && path[1] === 'download') {
    if (!row.ossKey) throw new ApiError('链接资料请前往来源页查看')
    return new Response(null, {
      status: 302,
      headers: { Location: signed(row.ossKey, row.fileName, true), 'Cache-Control': 'no-store' },
    })
  }
  if (path.length !== 1) return missing()
  if ('materialIds' in row) {
    const ids = splitIds(row.materialIds)
    const materials = await db.libraryMaterial.findMany({ where: { id: { in: ids }, dramaId } })
    const byId = new Map(materials.map((m) => [m.id, presentFile(m)]))
    return json({ ...presentFile(row), materials: ids.map((i) => byId.get(i)).filter(Boolean) })
  }
  return json(presentFile(row))
}
