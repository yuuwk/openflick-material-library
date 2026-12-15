import type { Prisma } from '@/generated/prisma/client'
import { ApiError } from '../http'
import { materialIdsSchema } from './contracts'

export function splitIds(value: string) {
  return materialIdsSchema.parse(value).split(',').filter(Boolean).map(BigInt)
}
export async function lockProject(tx: Prisma.TransactionClient, dramaId: bigint) {
  await tx.$queryRaw`SELECT id FROM library_drama WHERE id=${dramaId} FOR UPDATE`
}
export async function validateReferences(tx: Prisma.TransactionClient, dramaId: bigint, materialIds: string) {
  const ids = splitIds(materialIds)
  if (!ids.length) return
  const count = await tx.libraryMaterial.count({
    where: { id: { in: ids }, dramaId, processingStatus: { not: 'deleting' } },
  })
  if (count !== ids.length) throw new ApiError('只能关联当前项目内存在的物料', 400)
}
export async function detachReferences(
  tx: Prisma.TransactionClient,
  dramaId: bigint,
  ids: bigint[],
  confirmed: boolean,
  checkOnly = false,
) {
  const removing = new Set(ids)
  const entities = await tx.libraryEntity.findMany({
    where: { dramaId, materialIds: { not: '' } },
    select: { id: true, name: true, materialIds: true },
  })
  const affected = entities.filter((e) => splitIds(e.materialIds).some((id) => removing.has(id)))
  if (affected.length && !confirmed)
    throw new ApiError('物料已被资产引用，删除将同时解除关联', 409, {
      references: affected.map(({ id, name }) => ({ id, name })),
    })
  if (checkOnly) return affected.length
  for (const e of affected) {
    const materialIds = splitIds(e.materialIds)
      .filter((id) => !removing.has(id))
      .join(',')
    await tx.libraryEntity.update({ where: { id: e.id }, data: { materialIds } })
  }
  return affected.length
}
