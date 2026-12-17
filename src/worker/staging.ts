import type { MaterialJob, Prisma } from '@/generated/prisma/client'
import { config } from '../lib/config'
import { db } from '../lib/db'
import { removeFiles } from '../lib/material-library/files'
import { DOCUMENT_EXTENSIONS, IMAGE_EXTENSIONS, VIDEO_EXTENSIONS } from '../lib/material-library/contracts'

const uploadExtensions = new Set([...IMAGE_EXTENSIONS, ...VIDEO_EXTENSIONS, ...DOCUMENT_EXTENSIONS, '.zip'])

const completedItems = ['created', 'reused', 'skipped']
const settledJobs = ['completed', 'failed', 'cancelled', 'partialFailed']

type UploadReference = Pick<MaterialJob, 'id' | 'type' | 'materialId'>

async function removeStagingFile(job: { id: bigint; ossKey: string | null }) {
  if (!job.ossKey) return false
  // Never turn an unchecked database value into an arbitrary OSS deletion.
  const keyPrefix = `${config.oss.prefix}uploads/${job.id}`
  const extension = job.ossKey.slice(keyPrefix.length)
  if (!job.ossKey.startsWith(keyPrefix) || !uploadExtensions.has(extension)) {
    console.error('暂存文件归属异常，未执行删除', String(job.id))
    return false
  }
  try {
    await removeFiles([job.ossKey])
  } catch {
    console.warn('暂存文件清理失败，稍后重试', String(job.id))
    return false
  }
  // A crash after OSS acknowledgement is safe: deletion is idempotent and will be retried.
  await db.materialJob.updateMany({ where: { id: job.id, ossKey: job.ossKey }, data: { ossKey: null } })
  return true
}

/**
 * Remove an original upload only after every failed item is either done or its
 * material has completed through a separate retry job. The latter is important
 * because detail-page retries intentionally receive a new job/model operation ID.
 */
export async function cleanupResolvedUploads(reference?: UploadReference) {
  const where: Prisma.MaterialJobWhereInput = {
    type: 'upload',
    ossKey: { not: null },
    workerId: null,
    status: { in: settledJobs },
  }
  if (reference) {
    const sources: Prisma.MaterialJobWhereInput[] = []
    if (reference.type === 'upload') sources.push({ id: reference.id })
    if (reference.materialId) sources.push({ items: { some: { materialId: reference.materialId } } })
    if (!sources.length) return
    where.OR = sources
  }
  let cursor: bigint | undefined
  while (true) {
    const jobs = await db.materialJob.findMany({
      where,
      orderBy: { id: 'asc' },
      take: 64,
      // Keyset pagination skips retained failures without starving later cleanup candidates.
      ...(cursor === undefined ? {} : { cursor: { id: cursor }, skip: 1 }),
      select: {
        id: true,
        ossKey: true,
        items: { select: { status: true, materialId: true } },
      },
    })
    if (!jobs.length) return
    cursor = jobs.at(-1)!.id
    const unresolved = jobs.flatMap((job) =>
      job.items.filter((item) => !completedItems.includes(item.status) && item.materialId),
    )
    const completed = unresolved.length
      ? await db.libraryMaterial.findMany({
          where: { id: { in: unresolved.map((item) => item.materialId!) }, processingStatus: 'completed' },
          select: { id: true },
        })
      : []
    const completedIds = new Set(completed.map((item) => item.id))
    for (const job of jobs) {
      // A failed download/extraction may have no items yet; its source is still required for retry.
      if (!job.items.length) continue
      const resolved = job.items.every(
        (item) =>
          completedItems.includes(item.status) ||
          (item.materialId !== null && completedIds.has(item.materialId)),
      )
      if (resolved) await removeStagingFile(job)
    }
  }
}
