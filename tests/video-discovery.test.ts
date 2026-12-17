import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable, PassThrough } from 'node:stream'
import { EventEmitter } from 'node:events'
import childProcess from 'node:child_process'
import dns from 'node:dns/promises'
import undici from 'undici'
import {
  diversifyVideoResults,
  mergeVideoResults,
  rankVideoResults,
  resetVideoVerificationCache,
  verifyVideos,
  videoUrlsFromHtml,
} from '../src/lib/video-discovery'
import type { SearchResult } from '../src/lib/search'
import { fallbackVideoSearchPlan } from '../src/lib/search-strategy'

function candidate(url: string, acquisition?: 'direct'): SearchResult {
  return { title: url, description: '', url, kind: acquisition ? 'video' : 'link', acquisition }
}
function transport(t: any, routes: Record<string, { type: string; data: string | Buffer }>) {
  t.mock.method(dns, 'lookup', async () => ({ address: '8.8.8.8', family: 4 }))
  t.mock.method(undici, 'request', async (url: URL) => {
    const route = routes[url.pathname]
    if (!route) throw new Error('unexpected request ' + url.pathname)
    const body: any = Readable.from([Buffer.from(route.data)])
    body.dump = async () => undefined
    return { statusCode: 200, headers: { 'content-type': route.type }, body }
  })
}

function platformProbe(t: any, info: unknown, onSpawn?: () => void) {
  t.mock.method(childProcess, 'spawn', () => {
    onSpawn?.()
    const child: any = new EventEmitter()
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    child.exitCode = null
    child.signalCode = null
    child.kill = () => true
    setImmediate(() => {
      child.stdout.end(JSON.stringify(info))
      child.stderr.end()
      child.emit('close', 0)
    })
    return child
  })
}

test('免费验证器确认直链并从 Open Graph 提取视频', async (t) => {
  transport(t, {
    '/direct.mp4': { type: 'video/mp4', data: 'video' },
    '/page': {
      type: 'text/html',
      data: '<meta property="og:video" content="/movie.mp4"><p>视频页面</p>',
    },
    '/movie.mp4': { type: 'video/mp4', data: 'video' },
  })
  const direct = await verifyVideos([candidate('https://example.org/direct.mp4', 'direct')])
  assert.equal(direct[0].verification, 'verified')
  const extracted = await verifyVideos([candidate('https://example.org/page')])
  assert.equal(extracted[0].url, 'https://example.org/movie.mp4')
  assert.equal(extracted[0].sourcePageUrl, 'https://example.org/page')
  assert.equal(extracted[0].verification, 'verified')
})

test('HTML5 和 JSON-LD 只产生少量待验证媒体地址', () => {
  const urls = videoUrlsFromHtml(
    `<video src="/a.mp4"></video><source src="b.webm" type="video/webm">
     <script type="application/ld+json">{"@type":"VideoObject","contentUrl":"/c.mp4"}</script>`,
    'https://example.org/page',
  )
  assert.deepEqual(urls, [
    'https://example.org/a.mp4',
    'https://example.org/b.webm',
    'https://example.org/c.mp4',
  ])
})

test('无视频文章和内网媒体会被拒绝，不返回无效状态', async (t) => {
  transport(t, {
    '/article': { type: 'text/html', data: '<html><body>普通新闻文章</body></html>' },
    '/unsafe': {
      type: 'text/html',
      data: '<meta property="og:video" content="http://127.0.0.1/private.mp4">',
    },
  })
  platformProbe(t, { title: '普通文章', formats: [{ vcodec: 'none' }] })
  const rejected = await verifyVideos([
    candidate('https://example.org/article'),
    candidate('https://example.org/unsafe'),
  ])
  assert.equal(rejected.length, 0)
})

test('未知网站不允许进入通用 yt-dlp 解析，避免绕过统一下载安全边界', async (t) => {
  transport(t, {
    '/other': { type: 'text/html', data: '<html><body>动态页面</body></html>' },
  })
  let called = false
  platformProbe(t, { title: '其他平台视频', formats: [{ vcodec: 'h264' }] }, () => (called = true))
  const results = await verifyVideos([candidate('https://example.org/other')])
  assert.equal(results.length, 0)
  assert.equal(called, false)
})

test('单候选超时会被跳过，不会使整批搜索失败', async (t) => {
  resetVideoVerificationCache()
  t.mock.method(dns, 'lookup', async () => ({ address: '8.8.8.8', family: 4 }))
  t.mock.method(undici, 'request', async (url: URL, options: { signal: AbortSignal }) => {
    if (url.pathname === '/slow.mp4')
      return await new Promise((_, reject) =>
        options.signal.addEventListener('abort', () => reject(new Error('测试超时')), { once: true }),
      )
    const body: any = Readable.from([Buffer.from('video')])
    body.dump = async () => undefined
    return { statusCode: 200, headers: { 'content-type': 'video/mp4' }, body }
  })
  const results = await verifyVideos(
    [
      candidate('https://example.org/slow.mp4', 'direct'),
      candidate('https://example.org/good.mp4', 'direct'),
    ],
    new AbortController().signal,
    { candidateTimeoutMs: 5 },
  )
  assert.deepEqual(
    results.map((item) => item.url),
    ['https://example.org/good.mp4'],
  )
})

test('标题与摘要贴合搜索词的结果优先', () => {
  const rows = [
    { ...candidate('https://example.org/a.mp4'), title: '随机广告', description: '无关内容' },
    { ...candidate('https://example.org/b.mp4'), title: '上海外滩夜景', description: '城市街景实拍' },
  ]
  const ranked = rankVideoResults(rows, '上海外滩')
  assert.equal(ranked[0].title, '上海外滩夜景')
})

test('首批结果按平台交错，避免单一平台占满', () => {
  const rows = [
    ...Array.from({ length: 6 }, (_, i) => ({
      ...candidate(`https://youtube.com/watch?v=video${i}`),
      kind: 'video' as const,
      acquisition: 'platform' as const,
      verification: 'verified' as const,
    })),
    ...['BV1ab411c7XY', 'BV2ab411c7XY'].map((id) => ({
      ...candidate(`https://www.bilibili.com/video/${id}`),
      kind: 'video' as const,
      acquisition: 'platform' as const,
      verification: 'verified' as const,
    })),
    {
      ...candidate('https://vimeo.com/12345678'),
      kind: 'video' as const,
      acquisition: 'platform' as const,
      verification: 'verified' as const,
    },
  ]
  const diverse = diversifyVideoResults(rows)
  assert.equal(diverse.slice(0, 4).filter((item) => item.url.includes('youtube')).length, 2)
  assert.equal(diverse.slice(0, 4).filter((item) => item.url.includes('bilibili')).length, 2)
  assert.ok(diverse[4].url.includes('vimeo'))
})

test('Tavily 合并时按规范化 URL 去重并保留首次来源', () => {
  const pending = candidate('https://example.org/page?utm_source=test')
  const verified = {
    ...candidate('https://example.org/page'),
    kind: 'video' as const,
    acquisition: 'direct' as const,
    verification: 'verified' as const,
  }
  const merged = mergeVideoResults([pending], [verified])
  assert.equal(merged.length, 1)
  assert.equal(merged[0].url, pending.url)
})

test('达到目标候选数后停止启动新的 yt-dlp 探测', async (t) => {
  resetVideoVerificationCache()
  let spawns = 0
  platformProbe(t, { title: '视频', formats: [{ vcodec: 'h264' }] }, () => spawns++)
  const rows = Array.from({ length: 12 }, (_, index) => ({
    ...candidate(`https://www.youtube.com/watch?v=unique${index}`),
    kind: 'video' as const,
    acquisition: 'platform' as const,
  }))
  const verified = await verifyVideos(rows, new AbortController().signal, { target: 3 })
  assert.equal(verified.length, 3)
  assert.equal(spawns, 3, '目标为 3 时只启动 3 个初始探测，失败后再补候选')
})

test('相同实体和 URL 的技术验证命中短时缓存', async (t) => {
  resetVideoVerificationCache()
  let spawns = 0
  platformProbe(t, { title: '视频', description: '公开说明', formats: [{ vcodec: 'h264' }] }, () => spawns++)
  const row = {
    ...candidate('https://www.youtube.com/watch?v=cache01'),
    kind: 'video' as const,
    acquisition: 'platform' as const,
  }
  await verifyVideos([row])
  const cached = await verifyVideos([row])
  assert.equal(cached.length, 1)
  assert.equal(spawns, 1)
})

test('实体证据不足时读取公开字幕，且保留通用元数据', async (t) => {
  resetVideoVerificationCache()
  transport(t, {
    '/caption.vtt': {
      type: 'text/vtt',
      data: 'WEBVTT\n\n00:00:00.000 --> 00:00:02.000\n示例角色与师父讨论旅程\n',
    },
  })
  platformProbe(t, {
    title: '示例角色 精选',
    description: '',
    channel: '公开频道',
    tags: ['剧情'],
    chapters: [{ title: '第一段' }],
    formats: [{ vcodec: 'h264' }],
    automatic_captions: {
      'zh-CN': [{ ext: 'vtt', url: 'https://example.org/caption.vtt' }],
    },
  })
  const plan = { ...fallbackVideoSearchPlan('示例角色'), entityType: 'fictional_character' as const }
  const [result] = await verifyVideos(
    [
      {
        ...candidate('https://www.youtube.com/watch?v=caption'),
        title: '示例角色 精选',
        kind: 'video',
        acquisition: 'platform',
      },
    ],
    new AbortController().signal,
    { plan },
  )
  assert.equal(result.evidenceLevel, 'transcript')
  assert.match(result.evidenceText ?? '', /示例角色与师父/)
  assert.equal(result.channel, '公开频道')
  assert.deepEqual(result.tags, ['剧情'])
  assert.deepEqual(result.chapters, ['第一段'])
})
