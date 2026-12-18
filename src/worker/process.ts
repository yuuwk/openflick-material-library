import { extname, basename, join } from 'node:path'
import { mkdir, stat } from 'node:fs/promises'
import type { MaterialJob, MaterialJobItem, Prisma } from '@/generated/prisma/client'
import { config } from '../lib/config'
import { db } from '../lib/db'
import { ApiError, record, safeMessage } from '../lib/http'
import { nextId } from '../lib/snowflake'
import type { SearchResult } from '../lib/search'
import {
  hashText,
  vectorText,
  type ArchiveEntryOptions,
  type ImportOptions,
} from '../lib/material-library/contracts'
import { jobContext, markInterrupted, schedule } from '../lib/material-library/jobs'
import { extractZip, fileHash, mediaKind, normalizeAndFrames, probe } from '../lib/material-library/media'
import { documentText } from '../lib/material-library/documents'
import { frameData, getFile, putFile, removeFiles, sizeLimit, tempDir } from '../lib/material-library/files'
import { lockProject, validateReferences } from '../lib/material-library/relations'
import { downloadMedia } from '../lib/material-library/download'
import { downloadPlatformVideo } from '../lib/material-library/video-page'
import { embedText, inventory } from '../lib/material-library/models'
import { upsertVector } from '../lib/material-library/vectors'
import { cleanupResolvedUploads } from './staging'

type Entry = { name: string; path?: string; result?: SearchResult; supported?: boolean }
type Run = {
  job: MaterialJob
  input: ImportOptions
  keyword?: string
  retryToken?: string
  archiveEntries?: Map<string, ArchiveEntryOptions>
  signal: AbortSignal
  check: () => Promise<void>
}
const done = ['created', 'skipped', 'reused']

async function ensureLease(tx: Prisma.TransactionClient, job: MaterialJob) {
  const rows = await tx.$queryRaw<
    { id: bigint }[]
  >`SELECT id FROM material_job WHERE id=${job.id} AND status='running' AND worker_id=${job.workerId} FOR UPDATE`
  if (!rows.length) throw new ApiError('任务已取消或已被其他进程接手')
}
async function finish(run: Run, item: MaterialJobItem, id: bigint) {
  const { job, check, retryToken } = run
  await check()
  const operationId = String(job.id) + (retryToken ? ':' + retryToken : '')
  let material = record(
    await db.libraryMaterial.findFirst({
      where: { id, dramaId: job.dramaId, processingStatus: { not: 'deleting' } },
    }),
  )
  const owner = {
    userId: material.uploadedBy,
    clientId: material.clientId,
    dramaId: job.dramaId,
    jobId: job.id,
    materialId: id,
  }
  if (!material.summary) {
    await db.materialJobItem.update({ where: { id: item.id }, data: { stage: 'semantic' } })
    const frames = await Promise.all((material.keyframes as string[]).map(frameData))
    const meta = material.technical as { text?: string; explicitName?: boolean }
    const info = await inventory(
      owner,
      'material:' + id + ':vision:' + operationId,
      material.fileName,
      material.kind,
      frames,
      meta.text,
    )
    await check()
    const tags = [...new Set([...(material.tags as string[]), ...info.tags])].slice(0, 100)
    material = await db.$transaction(async (tx) => {
      await lockProject(tx, job.dramaId)
      await ensureLease(tx, job)
      const current = await tx.libraryMaterial.findUniqueOrThrow({
        where: { id },
        select: { applicableEpisodes: true },
      })
      return tx.libraryMaterial.update({
        where: { id, processingStatus: { not: 'deleting' } },
        data: {
          ...info,
          name: meta.explicitName ? material.name : info.name,
          tags,
          referenceUse: material.referenceUse ?? info.referenceUse,
          applicableEpisodes:
            current.applicableEpisodes ?? (material.applicableEpisodes ? null : info.applicableEpisodes),
          usableRanges: [],
          processingStatus: 'vector',
        },
      })
    })
  }
  await check()
  await db.materialJobItem.update({ where: { id: item.id }, data: { stage: 'vector' } })
  const text = vectorText(material),
    hash = hashText(text)
  const embedding = await embedText(
    owner,
    'material:' + id + ':embedding:' + config.embedding.model + ':' + hash + ':' + operationId,
    text,
  )
  await check()
  await db.$transaction(async (tx) => {
    await ensureLease(tx, job)
    await tx.libraryMaterial.update({
      where: { id, processingStatus: { not: 'deleting' }, updatedAt: material.updatedAt },
      data: { processingStatus: 'completed', contentHash: hash },
    })
    await upsertVector(tx, id, embedding, hash)
    await tx.materialJobItem.update({ where: { id: item.id }, data: { status: 'created', stage: 'done' } })
  })
}

async function reuse(tx: Prisma.TransactionClient, run: Run, itemId: bigint, hash: string) {
  const { job, input } = run
  const existing = await tx.libraryMaterial.findUnique({
    where: { dramaId_sha256: { dramaId: job.dramaId, sha256: hash } },
  })
  if (!existing) return false
  if (existing.processingStatus === 'deleting') throw new ApiError('相同的物料正在删除')
  if (existing.processingStatus !== 'completed')
    throw new ApiError('项目已有同一文件，请等待原任务完成或重试该物料')
  const tags = [...new Set([...(existing.tags as string[]), ...input.tags])]
  const update = await tx.libraryMaterial.update({
    where: { id: existing.id },
    data: {
      ...(input.remark ? { remark: input.remark } : {}),
      ...(input.name ? { name: input.name } : {}),
      ...(input.referenceUse ? { referenceUse: input.referenceUse } : {}),
      ...(input.applicableEpisodes ? { applicableEpisodes: input.applicableEpisodes } : {}),
      tags,
    },
  })
  if (hashText(vectorText(update)) !== existing.contentHash) await schedule(tx, update, 'vector')
  await tx.materialJobItem.update({
    where: { id: itemId },
    data: { materialId: existing.id, status: 'reused', stage: 'done' },
  })
  return true
}

async function importEntry(run: Run, entry: Entry, item: MaterialJobItem, dir: string) {
  const { job, input, check, signal, keyword } = run
  const { dramaId } = job,
    result = entry.result
  const entity = input.target === 'entities'
  const link = result?.kind === 'link'
  if (result?.acquisition === 'commons') throw new ApiError('Commons 来源已停用，请重新搜索其他来源', 410)
  if (result?.acquisition === 'platform')
    await db.materialJobItem.update({ where: { id: item.id }, data: { stage: 'resolving' } })
  if (!entry.path && result && result.kind !== 'link')
    await db.materialJobItem.update({ where: { id: item.id }, data: { stage: 'downloading' } })
  const local = entry.path
    ? { path: entry.path, fileName: basename(entry.name) }
    : result?.acquisition === 'platform'
      ? await downloadPlatformVideo(result.url, dir, signal)
      : result && result.kind !== 'link'
        ? await downloadMedia(result.url, result.kind, dir, signal)
        : null
  await db.materialJobItem.update({ where: { id: item.id }, data: { stage: 'technical' } })
  const original = local?.fileName ?? result?.title ?? entry.name
  const kind = link ? 'link' : (mediaKind(original) ?? 'document')
  if (entity && kind !== 'image' && kind !== 'video') throw new ApiError('资产只允许图片或视频')
  if (local && (await stat(local.path)).size > sizeLimit(original)) throw new ApiError('文件过大')
  const hash = local && !entity ? await fileHash(local.path) : null
  if (
    hash &&
    (await db.$transaction(async (tx) => {
      await lockProject(tx, dramaId)
      await ensureLease(tx, job)
      return reuse(tx, run, item.id, hash)
    }))
  )
    return
  const id = nextId()
  const prefix = config.oss.prefix + dramaId + '/'
  let fileName = original,
    file = local?.path
  const sourceRights = result?.rights
  const rights = sourceRights
    ? (Object.fromEntries(
        Object.entries(sourceRights).filter(([, value]) => value !== undefined),
      ) as Prisma.InputJsonObject)
    : undefined
  const technical: Prisma.InputJsonObject & Record<string, Prisma.InputJsonValue> = {
    explicitName: !!input.name,
    ...(rights && Object.keys(rights).length ? { rights } : {}),
  }
  const frames: string[] = []
  if (local) {
    if (kind === 'document') {
      technical.text = await documentText(local.path)
      technical.sizeBytes = (await stat(local.path)).size
    } else if (kind === 'image' || kind === 'video') {
      const media = entity
        ? {
            fileName: local.fileName,
            technical: await probe(local.path, kind, signal),
            file: local.path,
            frames: [],
          }
        : await normalizeAndFrames(local.path, kind, dir, signal)
      if (
        kind === 'image' &&
        !['png', 'mjpeg', 'webp', 'tiff', 'gif', 'bmp', 'apng'].includes(media.technical.videoCodec)
      )
        throw new ApiError('文件内容与图片格式不符')
      if (kind === 'video' && !media.technical.durationSec) throw new ApiError('视频缺少有效时长')
      fileName = basename(original, extname(original)) + extname(media.fileName)
      file = media.file
      Object.assign(technical, media.technical)
      frames.push(...media.frames)
    }
  } else if (result) technical.text = result.title + '\n' + result.description
  const keyframes = frames.map((_, i) => prefix + 'keyframes/' + id + '/' + i + '.jpg')
  const ossKey = file
    ? prefix + (entity ? 'assets/' : 'materials/') + id + extname(fileName).toLowerCase()
    : null
  const data = {
    id,
    dramaId,
    uploadedBy: job.userId,
    createdBy: job.createdBy,
    name: input.name || result?.title || basename(original, extname(original)) || original,
    kind,
    fileName,
    tags: input.tags,
    remark: input.remark ?? null,
    sourceType: result ? (result.provider ?? 'tavily') : 'upload',
    sourceUrl: result?.url,
    sourcePageUrl: result?.acquisition === 'platform' ? result.url : result?.sourcePageUrl,
    searchKeyword: keyword,
  }
  const uploaded: string[] = []
  let saved = false
  try {
    await check()
    if (file && ossKey) {
      await putFile(ossKey, file)
      uploaded.push(ossKey)
    }
    for (const [index, path] of frames.entries()) {
      await putFile(keyframes[index], path)
      uploaded.push(keyframes[index])
    }
    await check()
    saved = await db.$transaction(async (tx) => {
      await lockProject(tx, dramaId)
      await ensureLease(tx, job)
      if (entity) {
        await validateReferences(tx, dramaId, input.materialIds)
        await tx.libraryEntity.create({
          data: {
            ...data,
            technical,
            ossKey: record(ossKey),
            type: record(input.type),
            applicableEpisodes: input.applicableEpisodes,
            materialIds: input.materialIds,
          },
        })
        await tx.materialJobItem.update({
          where: { id: item.id },
          data: { entityId: id, status: 'created', stage: 'done' },
        })
      } else {
        if (hash && (await reuse(tx, run, item.id, hash))) return false
        await tx.libraryMaterial.create({
          data: {
            ...data,
            ossKey,
            sha256: hash,
            clientId: job.clientId,
            applicableEpisodes: input.applicableEpisodes,
            referenceUse: input.referenceUse,
            technical,
            keyframes,
          },
        })
        await tx.materialJobItem.update({
          where: { id: item.id },
          data: { materialId: id, stage: 'semantic' },
        })
      }
      return true
    })
  } finally {
    if (!saved && uploaded.length) await removeFiles(uploaded)
  }
  if (saved && !entity) await finish(run, item, id)
}

async function processOne(run: Run, entry: Entry, root: string) {
  const { job, check } = run
  await check()
  const item = await db.materialJobItem.upsert({
    where: { jobId_originalPath: { jobId: job.id, originalPath: entry.name } },
    update: {},
    create: { id: nextId(), jobId: job.id, originalPath: entry.name, materialId: job.materialId },
  })
  if (done.includes(item.status)) return
  await check()
  // 搜索条目名称是展示标题，下载后由 importEntry 按实际文件校验类型。
  const unsupported =
    entry.supported === false || (run.input.target === 'entities' && !entry.result && !mediaKind(entry.name))
  if (unsupported) {
    await db.materialJobItem.update({
      where: { id: item.id },
      data: {
        status: 'skipped',
        error: entry.supported === false ? '不支持的文件格式' : '资产仅支持图片或视频',
      },
    })
    return
  }
  const options = run.archiveEntries?.get(entry.name)
  if (run.archiveEntries && !options) throw new ApiError('ZIP 文件清单与逐项配置不一致')
  const entryRun: Run = options
    ? { ...run, input: { ...options, target: run.input.target, materialIds: run.input.materialIds } }
    : run
  await db.materialJobItem.update({ where: { id: item.id }, data: { status: 'running', error: null } })
  try {
    if (item.materialId) await finish(run, item, item.materialId)
    else {
      const dir = join(root, String(item.id))
      await mkdir(dir, { recursive: true })
      await importEntry(entryRun, entry, item, dir)
    }
  } catch (error) {
    await check()
    const current = await db.materialJobItem.update({
      where: { id: item.id },
      data: { status: 'failed', error: safeMessage(error) },
    })
    if (current.materialId)
      await db.libraryMaterial.updateMany({
        where: { id: current.materialId, processingStatus: { in: ['pending', 'vector'] } },
        data: { processingStatus: 'failed' },
      })
  }
}

export async function executeJob(job: MaterialJob) {
  const lease = { id: job.id, workerId: job.workerId }
  const active = { ...lease, status: 'running' }
  const abort = new AbortController()
  const beat = setInterval(() => {
    void db.materialJob
      .updateMany({ where: active, data: { heartbeatAt: new Date() } })
      .then((res) => {
        if (!res.count) abort.abort()
      })
      .catch(() => abort.abort())
  }, config.worker.heartbeatSeconds * 1000)
  async function check() {
    abort.signal.throwIfAborted()
    if (!(await db.materialJob.count({ where: active }))) throw new ApiError('任务已取消或已被其他进程接手')
  }
  try {
    const context = jobContext.parse(job.context)
    if ('download' in context) {
      const { result } = context.download
      if (result.acquisition === 'commons') throw new ApiError('Commons 来源已停用，请重新搜索其他来源', 410)
      const item = await db.materialJobItem.upsert({
        where: { jobId_originalPath: { jobId: job.id, originalPath: result.title } },
        update: {},
        create: { id: nextId(), jobId: job.id, originalPath: result.title },
      })
      await db.materialJobItem.update({
        where: { id: item.id },
        data: { status: 'running', stage: 'resolving', error: null },
      })
      await check()
      let uploadedKey: string | undefined
      try {
        await tempDir(async (root) => {
          let file: { path: string; fileName: string }
          if (result.acquisition === 'platform') {
            file = await downloadPlatformVideo(result.url, root, abort.signal)
          } else {
            await db.materialJobItem.update({ where: { id: item.id }, data: { stage: 'downloading' } })
            file = await downloadMedia(result.url, 'video', root, abort.signal)
          }
          await check()
          const key =
            config.oss.prefix + 'downloads/' + job.id + (extname(file.path) || extname(file.fileName))
          uploadedKey = key
          await putFile(key, file.path)
          await db.materialJob.updateMany({ where: active, data: { ossKey: key } })
          await check()
          const completed = await db.materialJob.updateMany({
            where: active,
            data: { status: 'completed', finishedAt: new Date(), workerId: null, error: null },
          })
          if (!completed.count) throw new ApiError('任务已取消或已被其他进程接手')
          await db.materialJobItem.update({
            where: { id: item.id },
            data: { status: 'created', stage: 'done' },
          })
        })
      } catch (error) {
        const current = await db.materialJob.findFirst({
          where: { id: job.id },
          select: { status: true, ossKey: true },
        })
        const key = current?.ossKey ?? uploadedKey
        if (key && current?.status !== 'completed') {
          try {
            await removeFiles([key])
            await db.materialJob.updateMany({ where: { id: job.id, ossKey: key }, data: { ossKey: null } })
          } catch {
            await db.materialJob
              .updateMany({ where: { id: job.id }, data: { ossKey: key } })
              .catch(() => undefined)
            console.warn('免入库下载文件清理失败，等待后台重试', String(job.id))
          }
        }
        throw error
      }
      return
    }
    const { input, keyword, results, retryToken } = context
    const archiveEntries = input.archiveEntries
      ? new Map(input.archiveEntries.map((entry) => [entry.path, entry]))
      : undefined
    const run = { job, input, keyword, retryToken, archiveEntries, signal: abort.signal, check }
    await check()
    await tempDir(async (root) => {
      let entries: Entry[]
      if (job.materialId) entries = [{ name: job.title }]
      else if (results) entries = results.map((result, i) => ({ name: i + 1 + '. ' + result.title, result }))
      else {
        const path = join(root, 'upload' + extname(job.title).toLowerCase())
        await getFile(record(job.ossKey), path)
        entries =
          extname(job.title).toLowerCase() === '.zip'
            ? await extractZip(path, join(root, 'zip'), abort.signal)
            : [{ name: job.title, path }]
      }
      if (!entries.length) throw new ApiError('没有找到可入库的文件')
      if (archiveEntries) {
        const actual = new Set(
          entries
            .filter((entry) => entry.supported && (input.target !== 'entities' || mediaKind(entry.name)))
            .map((entry) => entry.name),
        )
        if (
          actual.size !== archiveEntries.size ||
          [...archiveEntries.keys()].some((path) => !actual.has(path))
        )
          throw new ApiError('ZIP 文件清单与逐项配置不一致，请重新选择文件')
      }
      for (const entry of entries) await processOne(run, entry, root)
    })
    const items = await db.materialJobItem.findMany({ where: { jobId: job.id } })
    const success = items.filter((i) => i.status === 'created' || i.status === 'reused').length
    const status = !success
      ? 'failed'
      : items.some((i) => i.status === 'failed')
        ? 'partialFailed'
        : 'completed'
    const result = await db.materialJob.updateMany({
      where: active,
      data: {
        status,
        finishedAt: new Date(),
        workerId: null,
        error: success
          ? null
          : (items.find((item) => item.status === 'failed')?.error ?? '未成功入库，请查看明细'),
      },
    })
    if (result.count && status !== 'failed')
      await cleanupResolvedUploads(job).catch(() => console.warn('暂存文件清理暂不可用', String(job.id)))
  } catch (error) {
    await db.$transaction(async (tx) => {
      const stopped = await tx.materialJob.updateMany({
        where: active,
        data: { status: 'failed', finishedAt: new Date(), error: safeMessage(error), workerId: null },
      })
      if (stopped.count) await markInterrupted(tx, job, 'failed')
    })
  } finally {
    clearInterval(beat)
    await db.materialJob.updateMany({ where: { ...lease, status: 'cancelled' }, data: { workerId: null } })
  }
}
