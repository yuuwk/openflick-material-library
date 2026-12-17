import { z } from 'zod'
import { config } from './config'
import { db } from './db'
import { ApiError, body, json, missing } from './http'
import { nextId } from './snowflake'
import type { User } from './auth'
import { modelCall, optimize, RejectedCall } from './material-library/models'
import { publicUrl } from './material-library/download'
import { idSchema, pageParams } from './material-library/contracts'

export const resultSchema = z.object({
  title: z.string().max(255).describe('搜索候选标题'),
  description: z.string().max(3000).describe('搜索结果摘要'),
  url: z.string().url().describe('候选的媒体或网页地址'),
  kind: z.enum(['image', 'video', 'link']).describe('候选类型，image 图片、video 视频、link 网页链接'),
  sourcePageUrl: z.string().url().optional().describe('媒体所在的网页地址'),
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
    .array(z.object({ url: z.string(), title: z.string().nullish(), content: z.string().nullish() }))
    .optional(),
})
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
  ) {
    if (seen.has(url) || url.length > 8192) return
    try {
      const parsed = publicUrl(url)
      if (source) publicUrl(source)
      items.push({
        url,
        kind,
        title: (title || parsed.hostname).slice(0, 255),
        description: (description || '').slice(0, 3000),
        ...(source ? { sourcePageUrl: source } : {}),
      })
      seen.add(url)
    } catch {
      return
    }
  }
  if (kind === 'image')
    for (const image of data.images ?? []) {
      if (typeof image === 'string') add(image, 'image')
      else add(image.url, 'image', image.description, image.description, image.source_url)
    }
  for (const result of data.results ?? []) {
    const { url, title, content } = result
    if (kind === 'image') {
      if (/\.(png|jpe?g|webp|gif|bmp|tiff?)([?#]|$)/i.test(url)) add(url, 'image', title, content)
    } else
      add(
        url,
        kind === 'video' && /\.(mp4|webm|mov|avi|mkv)([?#]|$)/i.test(url) ? 'video' : 'link',
        title,
        content,
        url,
      )
  }
  return items.slice(0, config.tavily.maxResults)
}
export async function search(request: Request, user: User, historyId?: string) {
  const userId = user.userId
  if (request.method === 'GET') {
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
  if (historyId === 'optimize') {
    const { query, kind } = optimizationInput.parse(await body(request))
    const keyword = await optimize(owner, query, { image: '图片', video: '视频', web: '网页' }[kind])
    return json({ keyword })
  }
  if (historyId) return missing()
  const { query, kind, keyword = query, optimize: legacyOptimize } = searchInput.parse(await body(request))
  if (legacyOptimize) throw new ApiError('搜索词优化已改为先预览，请刷新页面后再试', 409)
  const cfg = config.tavily
  if (!cfg.apiKey) throw new ApiError('未配置 TAVILY_API_KEY', 503)
  const id = nextId()
  const results = await modelCall(owner, 'search:' + id, 'tavily', '在线搜索', async () => {
    const response = await fetch(cfg.baseUrl + '/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + cfg.apiKey },
      body: JSON.stringify({
        query: keyword + (kind === 'video' ? ' (video OR mp4 OR footage OR clip)' : ''),
        search_depth: cfg.searchDepth,
        max_results: cfg.maxResults,
        include_images: kind === 'image',
        include_image_descriptions: kind === 'image',
      }),
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(cfg.timeout),
    })
    if (!response.ok) throw new RejectedCall('Tavily 搜索失败（' + response.status + '）', 502)
    return { result: candidates(await response.json(), kind), inputTokens: 0, outputTokens: 0 }
  })
  return json(
    await db.searchHistory.create({
      data: { id, userId, kind, query, keyword, results: resultSchema.array().parse(results) },
    }),
  )
}
