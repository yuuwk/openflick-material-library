import { z } from 'zod'
import { extname } from 'node:path'
import { Prisma } from '@/generated/prisma/client'
import { config, profile } from './config'
import { db } from './db'
import { ApiError, body, json, missing } from './http'
import { nextId } from './snowflake'
import type { User } from './auth'
import { checkProject } from './auth'
import { signed } from './material-library/files'
import { modelCall, optimize, RejectedCall } from './material-library/models'
import { publicUrl, streamMediaDownload } from './material-library/download'
import { idSchema, pageParams, rightsSchema } from './material-library/contracts'
import { mergeVideoResults, verifyVideos } from './video-discovery'
import { collectVideoSearchResults } from './search-runner'
import { videoPlatform } from './material-library/video-page'
import {
  judgeVideoRelevance,
  planVideoSearch,
  type SearchCandidate,
  type VideoSearchPlan,
} from './search-strategy'

export const resultSchema = z.object({
  title: z.string().max(255).describe('搜索候选标题'),
  description: z.string().max(3000).describe('搜索结果摘要'),
  url: z.string().url().describe('候选的媒体或网页地址'),
  kind: z.enum(['image', 'video', 'link']).describe('候选类型，image 图片、video 视频、link 网页链接'),
  sourcePageUrl: z.string().url().optional().describe('媒体所在的网页地址'),
  acquisition: z
    .enum(['direct', 'commons', 'platform'])
    .optional()
    .describe('媒体获取方式，direct 直链、commons 历史兼容、platform 平台页面'),
  provider: z.enum(['tavily', 'commons']).optional().describe('搜索结果来源'),
  verification: z.enum(['pending', 'verified', 'rejected']).optional().describe('视频可访问性验证状态'),
  searchScore: z.number().min(0).max(1).optional().describe('搜索引擎返回的相关度分数'),
  channel: z.string().max(255).optional().describe('视频发布频道或账号'),
  tags: z.array(z.string().max(100)).max(20).optional().describe('视频平台返回的主题标签'),
  chapters: z.array(z.string().max(255)).max(20).optional().describe('视频章节标题'),
  durationSeconds: z.number().int().nonnegative().max(86400).optional().describe('视频时长，单位为秒'),
  evidenceLevel: z
    .enum(['title', 'snippet', 'metadata', 'transcript'])
    .optional()
    .describe('内容相关性证据等级'),
  relevanceScore: z.number().min(0).max(1).optional().describe('语义复核后的相关性分数'),
  relevanceReason: z.string().max(200).optional().describe('相关性判断理由'),
  rights: rightsSchema.optional().describe('来源素材的授权与署名信息'),
})
export type SearchResult = z.infer<typeof resultSchema>
export const optimizationInput = z
  .object({
    kind: z.enum(['image', 'video', 'web']).describe('搜索范围，image 图片、video 视频、web 网页'),
    query: z.string().trim().min(1).max(300).describe('检索需求或搜索原词'),
  })
  .strict()
export const searchInput = optimizationInput
  .extend({
    keyword: z.string().trim().min(1).max(300).optional().describe('实际提交的搜索词，省略时使用 query 原词'),
    optimize: z.boolean().optional().describe('旧参数，请省略。传 true 返回 409，请先调用优化接口'),
  })
  .strict()
export const downloadInput = z
  .object({
    kind: z.enum(['image', 'video']).describe('直链下载的媒体类型，image 图片、video 视频'),
    url: z.string().max(8192).describe('搜索结果中的公开图片或视频直链'),
    name: z.string().max(255).default('download').describe('建议的下载文件名，扩展名按实际媒体类型补齐'),
  })
  .strict()
export const candidateDownloadInput = z
  .object({
    dramaId: idSchema.describe('下载任务所属的已授权项目 ID'),
    historyId: idSchema.describe('当前用户的视频搜索记录 ID'),
    index: z.number().int().min(0).max(99).describe('视频在搜索结果中的下标，从 0 开始'),
  })
  .strict()
const responseSchema = z.object({
  images: z
    .array(
      z.union([
        z.string(),
        z.object({ url: z.string(), description: z.string().nullish(), source_url: z.string().nullish() }),
      ]),
    )
    .optional(),
  results: z
    .array(
      z.object({
        url: z.string(),
        title: z.string().nullish(),
        content: z.string().nullish(),
        score: z.number().min(0).max(1).nullish(),
      }),
    )
    .optional(),
  usage: z.object({ credits: z.number().int().positive().optional() }).optional(),
})
const videoUrlPattern = /\.(mp4|webm|mov|m4v|avi|mkv|ogv|ogg)([?#]|$)/i
function isCommonsSource(value: string) {
  try {
    return ['commons.wikimedia.org', 'upload.wikimedia.org'].includes(publicUrl(value).hostname)
  } catch {
    return false
  }
}
const domesticDomains = ['bilibili.com', 'douyin.com', 'ixigua.com', 'youku.com']
export type VideoSearchRound = {
  query: string
  includeDomains?: string[]
  excludeDomains?: string[]
  language?: string
}
export function videoSearchRounds(keyword: string, plan?: VideoSearchPlan): VideoSearchRound[] {
  const query = keyword.replace(/^(?:请帮我|请|帮我|我想找|我要找)\s*/, '').trim()
  if (plan?.queries.length) {
    const rounds = plan.queries.map((query) => ({
      query,
      language: plan.language === 'zh' ? 'zh-cn' : undefined,
    }))
    if (
      rounds.length < 3 &&
      !rounds.some((round) => round.query.trim().toLowerCase() === query.toLowerCase())
    )
      rounds.push({ query, language: plan.language === 'zh' ? 'zh-cn' : undefined })
    return rounds
  }
  return [
    {
      query: `${query} (footage OR video OR clip OR mp4 OR webm)`,
      excludeDomains: domesticDomains,
    },
    {
      query: `${query} (视频 OR 素材 OR 实拍 OR 片段)`,
      includeDomains: domesticDomains,
    },
    { query: `${query} (视频素材 OR 实拍视频 OR 高清视频)` },
  ]
}
export function candidates(input: unknown, kind: string): SearchResult[] {
  const data = responseSchema.parse(input),
    items: SearchResult[] = [],
    seen = new Set<string>()
  function add(
    url: string,
    kind: SearchResult['kind'],
    title?: string | null,
    description?: string | null,
    source?: string | null,
    acquisition?: 'direct' | 'commons' | 'platform',
    searchScore?: number | null,
  ) {
    if (seen.has(url) || url.length > 8192 || isCommonsSource(url) || (source && isCommonsSource(source)))
      return
    try {
      const parsed = publicUrl(url)
      if (source) publicUrl(source)
      items.push({
        url,
        kind,
        title: (title || parsed.hostname).slice(0, 255),
        description: (description || '').slice(0, 3000),
        ...(source ? { sourcePageUrl: source } : {}),
        ...(acquisition ? { acquisition } : {}),
        ...(searchScore != null ? { searchScore } : {}),
        provider: 'tavily',
      })
      seen.add(url)
    } catch {}
  }
  if (kind === 'image')
    for (const image of data.images ?? []) {
      if (typeof image === 'string') add(image, 'image')
      else add(image.url, 'image', image.description, image.description, image.source_url)
    }
  for (const result of data.results ?? []) {
    const { url, title, content, score } = result
    if (kind === 'image') {
      if (/\.(png|jpe?g|webp|gif|bmp|tiff?)([?#]|$)/i.test(url)) add(url, 'image', title, content)
    } else {
      const acquisition =
        kind === 'video' && videoPlatform(url)
          ? 'platform'
          : kind === 'video' && videoUrlPattern.test(url)
            ? 'direct'
            : undefined
      add(url, acquisition ? 'video' : 'link', title, content, url, acquisition, score)
    }
  }
  const results = kind === 'video' ? mergeVideoResults(items) : items
  return results.slice(0, config.tavily.maxResults)
}
async function tavilyRound(
  owner: { userId: string; username: string; clientId: string | null },
  operationKey: string,
  kind: string,
  keyword: string,
  round: VideoSearchRound,
  signal: AbortSignal,
) {
  const cfg = config.tavily
  const result = await modelCall(owner, operationKey, 'tavily', '在线搜索', async () => {
    const response = await fetch(cfg.baseUrl + '/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + cfg.apiKey },
      body: JSON.stringify({
        query: kind === 'video' ? round.query : keyword,
        search_depth: kind === 'video' ? 'basic' : cfg.searchDepth,
        max_results: cfg.maxResults,
        chunks_per_source: kind === 'video' ? 3 : undefined,
        include_usage: true,
        safe_search: kind === 'video' ? true : undefined,
        language: kind === 'video' ? round.language : undefined,
        include_images: kind === 'image',
        include_image_descriptions: kind === 'image',
        ...(round.includeDomains ? { include_domains: round.includeDomains } : {}),
        ...(round.excludeDomains ? { exclude_domains: round.excludeDomains } : {}),
      }),
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(cfg.timeout)]),
    })
    if (!response.ok) throw new RejectedCall('Tavily 搜索失败（' + response.status + '）', 502)
    const data = await response.json()
    const usage = responseSchema.parse(data).usage
    const credits = usage?.credits ?? (kind === 'video' ? 1 : 2)
    return {
      result: candidates(data, kind),
      inputTokens: 0,
      outputTokens: 0,
      // 现有 tavilyPerCall 对应 advanced 的 2 credits；basic/fast 为 1 credit。
      costCNY: (config.pricing.tavilyPerCall * credits) / 2,
    }
  })
  return resultSchema.array().parse(result)
}
export async function search(request: Request, user: User, historyId?: string) {
  const userId = user.userId
  if (request.method === 'GET') {
    if (historyId === 'download-status') {
      const jobId = idSchema.parse(new URL(request.url).searchParams.get('jobId'))
      const job = recordHistory(
        await db.materialJob.findFirst({
          where: { id: BigInt(jobId), userId, type: 'download' },
          select: { dramaId: true, status: true, error: true, ossKey: true },
        }),
      )
      await checkProject(user, job.dramaId)
      return json({ status: job.status, error: job.error, ready: job.status === 'completed' && !!job.ossKey })
    }
    if (historyId === 'download') {
      const params = new URL(request.url).searchParams,
        jobId = params.get('jobId')
      if (jobId) {
        const job = recordHistory(
          await db.materialJob.findFirst({
            where: { id: BigInt(idSchema.parse(jobId)), userId, type: 'download' },
          }),
        )
        await checkProject(user, job.dramaId)
        if (job.status !== 'completed' || !job.ossKey) throw new ApiError('下载文件尚未准备好', 409)
        const name = job.title.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').slice(0, 180) || 'video'
        return new Response(null, {
          status: 302,
          headers: {
            Location: signed(job.ossKey, name + extname(job.ossKey), true),
            'Cache-Control': 'private, no-store',
          },
        })
      }
      const input = downloadInput.parse(Object.fromEntries(params))
      if (isCommonsSource(input.url)) throw new ApiError('Commons 来源已停用，请重新搜索其他来源', 410)
      return await streamMediaDownload(input.url, input.kind, input.name, request.signal)
    }
    if (historyId === 'latest') {
      const kind = optimizationInput.shape.kind.parse(new URL(request.url).searchParams.get('kind'))
      return json({
        row: await db.searchHistory.findFirst({ where: { userId, kind }, orderBy: { id: 'desc' } }),
      })
    }
    if (historyId)
      return json(
        await db.searchHistory.findFirstOrThrow({ where: { userId, id: BigInt(idSchema.parse(historyId)) } }),
      )
    const { page, skip, pageSize } = pageParams(new URL(request.url).searchParams)
    const [items, total] = await db.$transaction([
      db.searchHistory.findMany({
        where: { userId },
        omit: { results: true },
        orderBy: { id: 'desc' },
        skip,
        take: pageSize,
      }),
      db.searchHistory.count({ where: { userId } }),
    ])
    return json({ items, page, total, totalPages: Math.ceil(total / pageSize) })
  }
  if (request.method !== 'POST') return missing()
  const owner = { userId, username: user.username, clientId: user.boundClientId }
  if (historyId === 'download') {
    const input = candidateDownloadInput.parse(await body(request)),
      history = recordHistory(
        await db.searchHistory.findFirst({ where: { id: BigInt(input.historyId), userId } }),
      ),
      result = recordHistory(resultSchema.array().parse(history.results)[input.index])
    if (isCommonsSource(result.url) || (result.sourcePageUrl && isCommonsSource(result.sourcePageUrl)))
      throw new ApiError('Commons 来源已停用，请重新搜索其他来源', 410)
    if (result.kind !== 'video') throw new ApiError('只有视频需要后台解析下载')
    const dramaId = BigInt(input.dramaId)
    await checkProject(user, dramaId)
    const id = nextId()
    await db.materialJob.create({
      data: {
        id,
        dramaId,
        userId,
        clientId: user.boundClientId ?? '',
        queue: profile + ':material-library',
        type: 'download',
        title: result.title,
        context: { download: { result } } as Prisma.InputJsonObject,
      },
    })
    return json({ jobId: id }, 202)
  }
  if (historyId === 'optimize') {
    const { query, kind } = optimizationInput.parse(await body(request))
    const keyword = await optimize(owner, query, { image: '图片', video: '视频', web: '网页' }[kind])
    return json({ keyword })
  }
  if (historyId) return missing()
  const { query, kind, keyword = query, optimize: legacyOptimize } = searchInput.parse(await body(request))
  if (legacyOptimize) throw new ApiError('搜索词优化已改为先预览，请刷新页面后再试', 409)
  if (!config.tavily.apiKey) throw new ApiError('未配置 TAVILY_API_KEY', 503)
  const id = nextId()
  let results: SearchCandidate[] = []
  if (kind === 'video') {
    const plan = await planVideoSearch(owner, keyword)
    results = await collectVideoSearchResults({
      rounds: videoSearchRounds(keyword, plan),
      keyword,
      plan,
      retrieve: (round, index) =>
        tavilyRound(owner, `search:${id}:${index}`, kind, keyword, round, request.signal),
      verify: (candidates, target) => verifyVideos(candidates, request.signal, { target, plan }),
      judge: (candidates) => judgeVideoRelevance(owner, keyword, plan, candidates),
    })
  } else {
    results = await tavilyRound(owner, `search:${id}:0`, kind, keyword, { query: keyword }, request.signal)
  }
  return json(
    await db.searchHistory.create({
      data: { id, userId, kind, query, keyword, results: resultSchema.array().parse(results) },
    }),
  )
}
function recordHistory<T>(value: T | null | undefined): T {
  if (value == null) throw new ApiError('找不到当前用户的搜索历史', 404)
  return value
}
