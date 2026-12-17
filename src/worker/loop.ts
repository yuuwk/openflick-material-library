import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { db } from '../lib/db'
import { config } from '../lib/config'
import { markInterrupted, queue } from '../lib/material-library/jobs'
import { executeJob } from './process'
import { cleanupResolvedUploads } from './staging'
import { removeFiles } from '../lib/material-library/files'

const cfg = config.worker
export async function claim() {
  return db.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<
      { id: bigint }[]
    >`SELECT id FROM material_job WHERE queue=${queue} AND status='queued'
      ORDER BY id FOR UPDATE SKIP LOCKED LIMIT 1`
    if (!rows.length) return null
    return tx.materialJob.update({
      where: { id: rows[0].id },
      data: {
        status: 'running',
        workerId: randomUUID(),
        heartbeatAt: new Date(),
        startedAt: new Date(),
        attempts: { increment: 1 },
      },
    })
  })
}
export async function recover() {
  const expired = {
    queue,
    workerId: { not: null },
    heartbeatAt: { lt: new Date(Date.now() - cfg.leaseTimeoutSeconds * 1000) },
  }
  await db.materialJob.updateMany({ where: { ...expired, status: 'cancelled' }, data: { workerId: null } })
  await db.$transaction(async (tx) => {
    const stopped = await tx.materialJob.updateManyAndReturn({
      where: { ...expired, status: 'running', attempts: { gte: cfg.maxAttempts } },
      data: {
        status: 'failed',
        error: '后台任务多次中断，请检查后重试',
        workerId: null,
        finishedAt: new Date(),
      },
      select: { id: true, materialId: true },
    })
    for (const job of stopped) await markInterrupted(tx, job, 'failed')
  })
  await db.materialJob.updateMany({
    where: { ...expired, status: 'running', attempts: { lt: cfg.maxAttempts } },
    data: { status: 'queued', workerId: null },
  })
}
// OSS operations are idempotent. A crash before acknowledgement leaves the key for retry.
async function cleanupDeletedFiles() {
  const batch = await db.deletedProjectFile.findMany({
    where: { retryAt: { lte: new Date() } },
    orderBy: { retryAt: 'asc' },
    take: 16,
  })
  for (let i = 0; i < batch.length; i += 4) {
    await Promise.all(
      batch.slice(i, i + 4).map(async ({ ossKey }) => {
        try {
          await removeFiles([ossKey])
        } catch {
          await db.deletedProjectFile.updateMany({
            where: { ossKey },
            data: { retryAt: new Date(Date.now() + 60000) },
          })
          console.warn('项目文件清理失败，稍后重试')
          return
        }
        await db.deletedProjectFile.deleteMany({ where: { ossKey } })
      }),
    )
  }
  return batch.length
}
async function cleanupDirectDownloads() {
  const jobs = await db.materialJob.findMany({
    where: {
      type: 'download',
      ossKey: { not: null },
      OR: [
        { status: 'completed', finishedAt: { lt: new Date(Date.now() - 24 * 3600_000) } },
        { status: { in: ['failed', 'cancelled'] } },
      ],
    },
    take: 10,
    orderBy: { updatedAt: 'asc' },
  })
  for (const job of jobs) {
    if (!job.ossKey) continue
    await removeFiles([job.ossKey])
    await db.materialJob.updateMany({
      where: { id: job.id, ossKey: job.ossKey, status: job.status },
      data: { ossKey: null },
    })
  }
}
export async function run() {
  if (!cfg.enabled) return
  let stopping = false
  const stop = () => {
    stopping = true
  }
  process.once('SIGTERM', stop)
  process.once('SIGINT', stop)
  console.info('启动物料任务队列', queue)
  async function loop(index: number) {
    let nextRecovery = 0
    while (!stopping) {
      try {
        if (index === 0 && Date.now() >= nextRecovery) {
          await recover()
          nextRecovery = Date.now() + cfg.heartbeatSeconds * 1000
        }
        const job = await claim()
        if (job) {
          await executeJob(job)
          continue
        }
      } catch (e) {
        console.error('任务队列异常', e instanceof Error ? e.name : '')
      }
      await sleep(cfg.pollIntervalMs)
    }
  }
  async function cleanupLoop() {
    let nextDownloadCleanup = 0,
      nextUploadCleanup = 0
    while (!stopping) {
      try {
        if (await cleanupDeletedFiles()) continue
        if (Date.now() >= nextUploadCleanup) {
          await cleanupResolvedUploads()
          nextUploadCleanup = Date.now() + 60_000
        }
        if (Date.now() >= nextDownloadCleanup) {
          await cleanupDirectDownloads()
          nextDownloadCleanup = Date.now() + 3600_000
        }
      } catch (e) {
        console.error('文件清理异常', e instanceof Error ? e.name : '')
      }
      await sleep(cfg.pollIntervalMs)
    }
  }
  await Promise.all([cleanupLoop(), ...Array.from({ length: cfg.concurrency }, (_, i) => loop(i))])
  await db.$disconnect()
}
