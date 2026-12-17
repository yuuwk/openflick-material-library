import { Client } from 'pg'
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { readFileSync, mkdirSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { once } from 'node:events'
export const base =
  process.env.MATERIAL_TEST_PROXY === '1' ? 'http://127.0.0.1:46690' : 'http://127.0.0.1:46689'
const fake = 'http://127.0.0.1:46688'
export const users = [
  { id: 'admin-id', username: 'admin' },
  { id: 'u1', username: '小林' },
  { id: 'u2', username: '17700001234' },
  { id: 'u3', username: '未绑定用户' },
]
const secret = randomBytes(32).toString('hex')
export const objects = new Map<string, Buffer>()
export const calls = {
  inventory: 0,
  search: 0,
  lastQuery: '',
  embedding: 0,
  optimize: 0,
  rejectVector: false,
  unknownVector: false,
  rejectCleanup: false,
  rejectUploadCleanup: false,
  holdInventory: false,
}
export const mock = createServer(async (req, res) => {
  const url = new URL(req.url || '/', fake)
  const chunks: Buffer[] = []
  for await (const c of req) chunks.push(c)
  const bytes = Buffer.concat(chunks)
  function json(data: unknown, status = 200) {
    res.writeHead(status, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(data))
  }
  if (url.pathname === '/api/internal/material-center/authenticate') {
    if (req.headers['x-material-service-secret'] !== secret) return json({}, 403)
    const who = users.find((u) => 'auth-token=' + u.id === req.headers.cookie)
    if (!who) return json({}, 401)
    const isAdmin = who.id === users[0].id
    if (url.searchParams.get('directory')) return isAdmin ? json({ users }) : json({}, 403)
    return json({
      userId: who.id,
      username: who.username,
      isAdmin,
      boundClientId: who.id === 'u3' ? null : 'client-' + who.id,
    })
  }
  if (url.pathname === '/responses') {
    const text = JSON.parse(bytes.toString()).input[0].content.at(-1).text as string
    const optimize = text.includes('浓缩成')
    if (optimize) calls.optimize++
    else calls.inventory++
    if (calls.holdInventory) await sleep(1200)
    return json({
      usage: { input_tokens: 90, output_tokens: 26 },
      output_text: optimize
        ? '上海 南京路 历史街景'
        : JSON.stringify({
            name: '老上海街道',
            summary: '上海街道与行人',
            expressiveMeaning: '旧时光',
            subjects: ['行人'],
            locations: ['上海'],
            tags: ['建筑', '上海'],
            qualityIssues: [],
            applicableEpisodes: '8',
            referenceUse: 1,
            usableRanges: [],
          }),
    })
  }
  if (url.pathname.endsWith(':countTokens')) return json({ totalTokens: 23 })
  if (url.pathname.endsWith(':embedContent')) {
    calls.embedding++
    if (calls.rejectVector) return json({ error: 'test rejection' }, 429)
    if (calls.unknownVector) {
      req.socket.destroy()
      return
    }
    return json({ embedding: { values: Array(768).fill(0.05) } })
  }
  if (url.pathname === '/search') {
    calls.search++
    const request = JSON.parse(bytes.toString())
    calls.lastQuery = request.query
    const domestic =
      Array.isArray(request.include_domains) && request.include_domains.includes('bilibili.com')
    return json({
      images: [{ url: 'https://example.org/scene.jpg', description: '测试图片' }],
      results: [
        { title: '上海城市记忆', url: 'https://example.org/history', content: '街道和建筑' },
        { title: '上海图书馆', url: 'https://example.org/library' },
        { title: '街景记录', url: 'https://example.org/video.mp4' },
        {
          title: '开放街景影像',
          url: 'https://example.org/open-video.mp4',
          content: '可直接下载的公开视频',
        },
        {
          title: '缺失影像',
          url: 'https://commons.wikimedia.org/wiki/File:Missing.webm',
          content: 'Commons 候选应在进入解析前被过滤',
        },
        ...(domestic
          ? [
              {
                title: 'B站街道实拍',
                url: 'https://www.bilibili.com/video/BV1ab411c7XY/',
                content: '公开平台单视频页面',
              },
              ...Array.from({ length: 6 }, (_, index) => ({
                title: `上海街景补充 ${index + 1}`,
                url: `https://example.org/domestic-${index + 1}.mp4`,
                content: '上海街道实拍视频',
              })),
            ]
          : []),
      ],
    })
  }
  if (req.method === 'PUT') {
    objects.set(url.pathname, bytes)
    res.writeHead(200, { etag: '"fixture"' })
    res.end()
    return
  }
  if (req.method === 'DELETE' && calls.rejectCleanup && url.pathname.includes('/materials/'))
    return json({}, 403)
  if (req.method === 'DELETE' && calls.rejectUploadCleanup && url.pathname.includes('/uploads/'))
    return json({}, 403)
  if (req.method === 'DELETE') {
    objects.delete(url.pathname)
    res.writeHead(204)
    res.end()
    return
  }
  const data = objects.get(url.pathname)
  if (data) {
    res.writeHead(200, {
      'Content-Type': url.pathname.endsWith('.jpg')
        ? 'image/jpeg'
        : url.pathname.endsWith('.png')
          ? 'image/png'
          : 'application/octet-stream',
      'Content-Length': data.length,
      ...(url.searchParams.get('response-content-disposition')
        ? { 'Content-Disposition': url.searchParams.get('response-content-disposition')! }
        : {}),
    })
    res.end(data)
    return
  }
  json({ error: 'missing' }, 404)
})

export function sample(name: string, color = '0xb66749') {
  mkdirSync('runtime/fixtures', { recursive: true })
  const path = resolve('runtime', 'fixtures', name)
  execFileSync(
    'ffmpeg',
    [
      '-loglevel',
      'error',
      '-nostdin',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=c=' + color + ':s=320x200:d=1',
      '-vf',
      'drawbox=x=36:y=40:w=120:h=120:c=0xecd7af:t=fill,drawbox=x=82:y=75:w=165:h=65:c=0x273e46:t=fill',
      ...(name.endsWith('.mp4') ? ['-c:v', 'libx264'] : ['-frames:v', '1']),
      path,
    ],
    { windowsHide: true },
  )
  return readFileSync(path)
}
export async function waitFor<T>(
  fn: () => Promise<T | undefined | false>,
  description: string,
  limit = 30000,
) {
  const end = Date.now() + limit
  while (Date.now() < end) {
    const ret = await fn()
    if (ret) return ret
    await sleep(150)
  }
  throw new Error('超时：' + description)
}
export function session(id = 'admin-id') {
  return async (path: string, method = 'GET', data?: unknown, status = 200) => {
    const form = data instanceof FormData
    const res = await fetch(base + '/material-library/api' + path, {
      method,
      headers: {
        cookie: 'auth-token=' + id,
        origin: base,
        ...(form ? {} : { 'content-type': 'application/json' }),
      },
      body: form ? data : JSON.stringify(data),
      redirect: 'manual',
    })
    const text = await res.text()
    assert.equal(res.status, status, path + ' ' + res.status + ' ' + text.slice(0, 360))
    return text ? JSON.parse(text) : res
  }
}
export const api = session()
export function file(name: string, data: Buffer, options: Record<string, unknown> = {}) {
  const form = new FormData()
  form.set('options', JSON.stringify({ target: 'materials', ...options }))
  form.set('file', new Blob([new Uint8Array(data)]), name)
  return form
}
export async function fixture(fn: (db: Client, startWorker: () => ChildProcess) => Promise<void>) {
  const cfg = process.env.MATERIAL_TEST_DATABASE_URL
  if (!cfg || !['127.0.0.1', 'localhost'].includes(new URL(cfg).hostname))
    throw new Error('请设置仅指向本机测试 PG 的 MATERIAL_TEST_DATABASE_URL')
  const server = new Client({ connectionString: cfg })
  await server.connect()
  const name = 'material_test_' + randomBytes(8).toString('hex')
  await server.query('CREATE DATABASE ' + name)
  if (process.env.MATERIAL_TEST_UTC === '1')
    await server.query('ALTER DATABASE ' + name + " SET timezone='UTC'")
  const url = new URL(cfg)
  url.pathname = '/' + name
  const database = new Client({ connectionString: url.href })
  const children: ChildProcess[] = []
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    APP_PROFILE: 'test',
    NODE_ENV: 'production',
    NEXT_TELEMETRY_DISABLED: '1',
    DATABASE_URL: url.href,
    OPENFLICK_BASE_URL: base,
    OPENFLICK_INTERNAL_URL: fake,
    OPENFLICK_SERVICE_SECRET: secret,
    OSS_ENDPOINT: 'http://localhost:46688',
    OSS_REGION: 'oss-cn-shanghai',
    OSS_BUCKET: 'of-test-only',
    OSS_ACCESS_KEY_ID: 'test-only',
    OSS_ACCESS_KEY_SECRET: secret,
    TAVILY_API_KEY: secret,
    GEMINI_API_KEY: secret,
    ARK_API_KEY: secret,
  }
  function start(worker = false) {
    const args = worker
      ? ['--require', './tests/remote.cjs', '--import', 'tsx', 'src/worker/index.ts']
      : [
          '--require',
          './tests/remote.cjs',
          'node_modules/next/dist/bin/next',
          'start',
          '-p',
          '46689',
          '-H',
          '127.0.0.1',
        ]
    const child = spawn(process.execPath, args, {
      env: { ...env, SNOWFLAKE_WORKER_ID: worker ? '2' : '1' },
      windowsHide: true,
      stdio: 'inherit',
    })
    children.push(child)
    return child
  }
  try {
    await database.connect()
    for (const migration of readdirSync('prisma/migrations')
      .filter((n) => /^\d+_/.test(n))
      .sort()) {
      await database.query(readFileSync('prisma/migrations/' + migration + '/migration.sql', 'utf8'))
    }
    mock.listen(46688, '127.0.0.1')
    sample('platform.mp4', '0x7a5c48')
    await once(mock, 'listening')
    const web = start()
    await waitFor(async () => {
      if (web.exitCode !== null) throw new Error('应用启动失败')
      return await fetch(base + '/material-library')
        .then((r) => r.ok)
        .catch(() => false)
    }, 'Next 服务启动')
    await fn(database, () => start(true))
  } finally {
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) {
        const exit = once(child, 'exit')
        child.kill()
        await exit
      }
    }
    mock.closeAllConnections()
    mock.close()
    await database.end()
    await server.query('DROP DATABASE ' + name + ' WITH (FORCE)')
    await server.end()
  }
}
