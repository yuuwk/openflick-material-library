import { Prisma } from '@/generated/prisma/client'
import { z } from 'zod'
import { admin, allowed, directory, type User } from './auth'
import { db } from './db'
import { ApiError, body, json, missing, record } from './http'
import { lockProject } from './material-library/relations'
import { config } from './config'
import { nameSchema, pageParams } from './material-library/contracts'
import { nextId } from './snowflake'
const episodeName = z.string().trim().max(80)
export const episodeNamesSchema = z
  .record(z.string().regex(/^[1-9]\d{0,2}$/), episodeName.min(1))
  .describe('分集名称，键为集号，空对象清除全部名称')

export const project = z
  .object({
    name: nameSchema,
    episodeCount: z
      .number()
      .int()
      .min(1)
      .max(500)
      .nullable()
      .optional()
      .describe('项目预设集数，传 null 清除预设'),
    episodeNames: episodeNamesSchema.optional(),
    remark: z.string().trim().max(10000).nullable().optional().describe('项目备注，传 null 清空'),
  })
  .strict()

// Historical duplicates may keep their name. Serialize new claims on the same
// trimmed name across Web processes, including concurrent creates and renames.
async function saveProject(input: z.infer<typeof project>, id?: bigint) {
  return db.$transaction(async (tx) => {
    if (id !== undefined) await lockProject(tx, id)
    const existing =
      id === undefined
        ? undefined
        : record(
            await tx.libraryDrama.findUnique({
              where: { id },
              select: { name: true, episodeCount: true, episodeNames: true },
            }),
          )
    if (existing?.name !== input.name) {
      await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${input.name}, 0))`
      if (await tx.libraryDrama.findFirst({ where: { name: input.name }, select: { id: true } }))
        throw new ApiError('项目名称已存在，请使用其他名称', 409)
    }
    const count = input.episodeCount === undefined ? existing?.episodeCount : input.episodeCount
    const names = input.episodeNames ?? episodeNamesSchema.parse(existing?.episodeNames ?? {})
    const episodeNames = Object.fromEntries(
      Object.entries(names).filter(([number]) => Number(number) <= (count ?? 0)),
    )
    if (input.episodeNames && Object.keys(input.episodeNames).length !== Object.keys(episodeNames).length)
      throw new ApiError('集数命名必须在项目预设集数范围内', 400)
    const data = { ...input, episodeNames }
    return id === undefined
      ? tx.libraryDrama.create({ data: { id: nextId(), ...data } })
      : tx.libraryDrama.update({ where: { id }, data })
  })
}

type ProjectEpisodeRow = { drama_id: bigint; episode: string; count: number }
async function projectEpisodes(ids: bigint[]) {
  const result = new Map<string, { episode: number; count: number }[]>()
  if (!ids.length) return result
  const rows = await db.$queryRaw<ProjectEpisodeRow[]>`
    WITH entries AS (
      SELECT drama_id, applicable_episodes FROM library_material WHERE drama_id IN (${Prisma.join(ids)})
      UNION ALL
      SELECT drama_id, applicable_episodes FROM library_entity WHERE drama_id IN (${Prisma.join(ids)})
    ), counts AS (
      SELECT drama_id, episode, count(*) AS total FROM entries
      CROSS JOIN LATERAL unnest(string_to_array(applicable_episodes, ',')) AS e(episode)
      WHERE episode = '-1' OR episode ~ '^[1-9][0-9]{0,5}'
      GROUP BY drama_id, episode
    ), numbers AS (
      SELECT id AS drama_id, generate_series(1, episode_count)::text AS episode
      FROM library_drama WHERE id IN (${Prisma.join(ids)})
      UNION
      SELECT drama_id, episode FROM counts WHERE episode <> '-1'
    )
    SELECT n.drama_id, n.episode, (COALESCE(c.total,0) + COALESCE(a.total,0))::integer AS count
    FROM numbers n
    LEFT JOIN counts c USING (drama_id, episode)
    LEFT JOIN counts a ON a.drama_id = n.drama_id AND a.episode = '-1'
    ORDER BY n.drama_id, n.episode::integer
  `
  for (const row of rows) {
    const key = row.drama_id.toString()
    const list = result.get(key) ?? []
    list.push({ episode: Number(row.episode), count: row.count })
    result.set(key, list)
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
export const episodeRename = z
  .object({
    episode: z.number().int().min(1).max(500).describe('预设范围内的分集编号'),
    name: episodeName.describe('分集名称，空字符串移除名称'),
  })
  .strict()

export async function renameEpisode(request: Request, user: User, id: bigint) {
  admin(user)
  const { episode, name } = episodeRename.parse(await body(request))
  return db.$transaction(async (tx) => {
    await lockProject(tx, id)
    const project = record(await tx.libraryDrama.findUnique({ where: { id } }))
    if (!project.episodeCount || episode > project.episodeCount)
      throw new ApiError('只能为项目预设范围内的集数命名', 400)
    const episodeNames = episodeNamesSchema.parse(project.episodeNames)
    if (name) episodeNames[episode] = name
    else delete episodeNames[episode]
    return json(await tx.libraryDrama.update({ where: { id }, data: { episodeNames } }))
  })
}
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
