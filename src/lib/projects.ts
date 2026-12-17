import { Prisma } from '@/generated/prisma/client'
import { z } from 'zod'
import { admin, allowed, directory, type User } from './auth'
import { db } from './db'
import { ApiError, body, json, missing, record } from './http'
import { lockProject } from './material-library/relations'
import { config } from './config'
import { nameSchema, pageParams } from './material-library/contracts'
import { nextId } from './snowflake'
export const project = z
  .object({
    name: nameSchema,
    remark: z.string().trim().max(10000).nullable().optional().describe('项目备注，传 null 清空'),
  })
  .strict()

// Historical duplicates may keep their name. Serialize new claims on the same
// trimmed name across Web processes, including concurrent creates and renames.
async function saveProject(input: z.infer<typeof project>, id?: bigint) {
  return db.$transaction(async (tx) => {
    if (id !== undefined) {
      await lockProject(tx, id)
      const existing = record(await tx.libraryDrama.findUnique({ where: { id }, select: { name: true } }))
      if (existing.name === input.name) return tx.libraryDrama.update({ where: { id }, data: input })
    }
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${input.name}, 0))`
    if (await tx.libraryDrama.findFirst({ where: { name: input.name }, select: { id: true } }))
      throw new ApiError('项目名称已存在，请使用其他名称', 409)
    return id === undefined
      ? tx.libraryDrama.create({ data: { id: nextId(), ...input } })
      : tx.libraryDrama.update({ where: { id }, data: input })
  })
}

type ProjectEpisodeRow = { drama_id: bigint; episode: string; count: number }
async function projectEpisodes(ids: bigint[]) {
  const result = new Map<string, { episode: number; count: number }[]>()
  if (!ids.length) return result
  const rows = await db.$queryRaw<ProjectEpisodeRow[]>`
    WITH project_episode AS (
      SELECT DISTINCT material.drama_id, e.episode FROM library_material material
      CROSS JOIN LATERAL unnest(string_to_array(material.applicable_episodes, ',')) AS e(episode)
      WHERE material.drama_id IN (${Prisma.join(ids)}) AND e.episode ~ '^[1-9][0-9]{0,5}$'
      UNION
      SELECT DISTINCT asset.drama_id, e.episode FROM library_entity asset
      CROSS JOIN LATERAL unnest(string_to_array(asset.applicable_episodes, ',')) AS e(episode)
      WHERE asset.drama_id IN (${Prisma.join(ids)}) AND e.episode ~ '^[1-9][0-9]{0,5}$'
    ), episode_item AS (
      SELECT material.drama_id, e.episode, 'material' AS source, material.id
      FROM library_material material
      CROSS JOIN LATERAL unnest(string_to_array(material.applicable_episodes, ',')) AS e(episode)
      WHERE material.drama_id IN (${Prisma.join(ids)}) AND e.episode ~ '^[1-9][0-9]{0,5}$'
      UNION
      SELECT asset.drama_id, e.episode, 'entity' AS source, asset.id
      FROM library_entity asset
      CROSS JOIN LATERAL unnest(string_to_array(asset.applicable_episodes, ',')) AS e(episode)
      WHERE asset.drama_id IN (${Prisma.join(ids)}) AND e.episode ~ '^[1-9][0-9]{0,5}$'
      UNION ALL
      SELECT material.drama_id, p.episode, 'material', material.id
      FROM library_material material
      JOIN project_episode p ON p.drama_id = material.drama_id
      WHERE material.drama_id IN (${Prisma.join(ids)}) AND material.applicable_episodes = '-1'
      UNION ALL
      SELECT asset.drama_id, p.episode, 'entity', asset.id
      FROM library_entity asset
      JOIN project_episode p ON p.drama_id = asset.drama_id
      WHERE asset.drama_id IN (${Prisma.join(ids)}) AND asset.applicable_episodes = '-1'
    )
    SELECT drama_id, episode, COUNT(*)::integer AS count
    FROM episode_item
    GROUP BY drama_id, episode
    ORDER BY drama_id, episode::integer
  `
  for (const row of rows) {
    const key = row.drama_id.toString()
    result.set(key, [...(result.get(key) ?? []), { episode: Number(row.episode), count: Number(row.count) }])
  }
  return result
}

export async function projects(request: Request, user: User) {
  if (request.method === 'POST') {
    admin(user)
    const input = project.parse(await body(request))
    return json(await saveProject(input), 201)
  }
  if (request.method !== 'GET') return missing()
  const params = new URL(request.url).searchParams
  const { page, pageSize, skip } = pageParams(params)
  const where = { ...allowed(user), name: { contains: params.get('keyword') || '' } }
  const [items, total] = await db.$transaction([
    db.libraryDrama.findMany({
      where,
      include: { _count: { select: { materials: true, entities: true } } },
      orderBy: { id: 'desc' },
      skip,
      take: pageSize,
    }),
    db.libraryDrama.count({ where }),
  ])
  const episodes = await projectEpisodes(items.map((item) => item.id))
  return json({
    items: items.map((item) => ({ ...item, episodes: episodes.get(item.id.toString()) ?? [] })),
    page,
    total,
    totalPages: Math.ceil(total / pageSize),
  })
}
export const projectMembers = z
  .object({
    userIds: z.array(z.string().min(1).max(64)).max(10000).describe('完整授权名单，空数组清空全部授权'),
  })
  .strict()
export async function projectSettings(request: Request, user: User, id: bigint, action?: string) {
  if (!action && request.method === 'GET')
    return json(await db.libraryDrama.findUniqueOrThrow({ where: { id } }))
  admin(user)
  if (!action && request.method === 'DELETE') return deleteProject(request, id)
  if (!action && request.method === 'PATCH') {
    const input = project.parse(await body(request))
    return json(await saveProject(input, id))
  }
  if (action === 'users') {
    const users = await directory(request, user)
    if (request.method === 'PUT') {
      const input = projectMembers.parse(await body(request))
      const ids = [...new Set(input.userIds)]
      const valid = new Set(users.map((u) => u.id))
      if (ids.some((v) => !valid.has(v))) return json({ error: '选中的用户已不存在，请刷新名单' }, 400)
      await db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM library_drama WHERE id=${id} FOR UPDATE`
        await tx.libraryDramaPermission.deleteMany({ where: { dramaId: id } })
        await tx.libraryDramaPermission.createMany({ data: ids.map((userId) => ({ userId, dramaId: id })) })
      })
      return json({ userIds: ids })
    }
    if (request.method === 'GET') {
      const selected = await db.libraryDramaPermission.findMany({ where: { dramaId: id } })
      return json({ users, userIds: selected.map((p) => p.userId) })
    }
  }
  return missing()
}

export const deleteConfirmation = z
  .object({
    confirmName: z.string().min(1).max(255).describe('二次确认时填写的项目完整名称'),
    materials: z.number().int().nonnegative().describe('项目内的物料数量'),
    entities: z.number().int().nonnegative().describe('项目内的资产数量'),
  })
  .strict()

async function deleteProject(request: Request, dramaId: bigint) {
  const confirmation = deleteConfirmation.parse(await body(request))
  const where = { dramaId }
  await db.$transaction(
    async (tx) => {
      await lockProject(tx, dramaId)
      const row = record(await tx.libraryDrama.findUnique({ where: { id: dramaId } }))
      if (row.name !== confirmation.confirmName) throw new ApiError('项目名称不匹配，请重新确认', 409)
      const jobs = await tx.materialJob.findMany({
        where,
        select: { id: true, ossKey: true, status: true, workerId: true },
      })
      if (jobs.some((job) => job.workerId || ['queued', 'running'].includes(job.status)))
        throw new ApiError('该项目还有入库任务，请等待任务结束或取消后再删除', 409)
      const materials = await tx.libraryMaterial.findMany({
        where,
        select: { ossKey: true, keyframes: true },
      })
      const entities = await tx.libraryEntity.findMany({ where, select: { ossKey: true } })
      if (materials.length !== confirmation.materials || entities.length !== confirmation.entities)
        throw new ApiError('项目内容已变化，请刷新后重新确认删除', 409)

      // Record only exact keys created for this project. Never delete an OSS prefix.
      const keys = new Set<string>()
      const prefix = config.oss.prefix + dramaId + '/'
      for (const item of [...materials, ...entities]) {
        if (item.ossKey) keys.add(item.ossKey)
      }
      for (const item of materials) for (const frame of item.keyframes as string[]) keys.add(frame)
      if ([...keys].some((k) => !k.startsWith(prefix)))
        throw new ApiError('项目文件归属异常，未执行删除', 409)
      for (const job of jobs) {
        if (!job.ossKey) continue
        if (
          !job.ossKey.startsWith(config.oss.prefix + 'uploads/' + job.id + '.') &&
          !job.ossKey.startsWith(config.oss.prefix + 'downloads/' + job.id + '.')
        )
          throw new ApiError('任务文件归属异常，未执行删除', 409)
        keys.add(job.ossKey)
      }
      if (keys.size) await tx.deletedProjectFile.createMany({ data: [...keys].map((ossKey) => ({ ossKey })) })
      await tx.materialJob.deleteMany({ where })
      await tx.libraryEntity.deleteMany({ where })
      await tx.libraryMaterial.deleteMany({ where })
      await tx.libraryDrama.delete({ where: { id: dramaId } })
    },
    { timeout: 30000 },
  )
  return json({ deletedId: dramaId })
}
