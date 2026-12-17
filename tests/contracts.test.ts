import test from 'node:test'
import assert from 'node:assert/strict'
import { acceptsOrigin } from '../src/lib/auth'
import { createHash } from 'node:crypto'
import { Readable } from 'node:stream'
import { join, resolve } from 'node:path'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import dns from 'node:dns/promises'
import undici from 'undici'
import JSZip from 'jszip'
import { generator } from '../src/lib/snowflake'
import {
  materialIdsSchema,
  idSchema,
  checkRanges,
  vectorText,
  episodesSchema,
  hasEpisode,
  importSchema,
  hashText,
} from '../src/lib/material-library/contracts'
import { parseInventory, vectorLiteral } from '../src/lib/material-library/models'
import { archivePath } from '../src/lib/material-library/media'
import { downloadMedia, publicUrl, streamMediaDownload } from '../src/lib/material-library/download'
import { documentText } from '../src/lib/material-library/documents'
import { candidates, resultSchema, search, videoSearchRounds } from '../src/lib/search'
import { creator } from '../src/components/library'

test('创建者使用入库用户名快照，历史空值有明确占位', () => {
  assert.equal(creator('小林'), '小林')
  assert.equal(creator('  小林  '), '小林')
  for (const value of [null, undefined, '', '   ']) assert.equal(creator(value), '未知用户')
})

test('只允许配置中的主站和额外站点提交写请求', () => {
  const sites = { baseUrl: 'https://example.com', additionalOrigins: ['https://www.example.com'] }
  assert.equal(acceptsOrigin(sites.baseUrl, sites), true)
  assert.equal(acceptsOrigin('https://www.example.com', sites), true)
  for (const origin of [
    null,
    'null',
    'http://www.example.com',
    'https://www.example.com:8080',
    'https://www.example.com.other.com',
  ])
    assert.equal(acceptsOrigin(origin, sites), false)
})
test('雪花 ID 同毫秒、跨节点无重复，时钟回退停止发号', () => {
  const a = generator(1, 1, 1),
    b = generator(1, 2, 1)
  const fixed = 1800000000000
  const ids = Array.from({ length: 4096 }, () => a(fixed))
  assert.equal(new Set(ids).size, 4096)
  assert.ok(ids[0] > BigInt(Number.MAX_SAFE_INTEGER))
  assert.ok(!ids.includes(b(fixed)))
  assert.throws(() => a(fixed))
  assert.throws(() => a(fixed - 1))
  assert.ok(a(fixed + 1) > ids.at(-1)!)
})
test('关联物料只用英文逗号，保持顺序、去重、不丢精度', () => {
  const a = '125888400000000001',
    b = '125888400000000002'
  assert.equal(materialIdsSchema.parse([a, b, a].join(', ')), a + ',' + b)
  assert.equal(materialIdsSchema.parse(''), '')
  for (const v of ['0', '1.2', '1,', '1，2', 'a', '-2', '9223372036854775808'])
    assert.equal(materialIdsSchema.safeParse(v).success, false)
  assert.equal(idSchema.safeParse(Number(a)).success, false)
  assert.equal(importSchema.safeParse({ target: 'materials', materialIds: a }).success, false)
})
test('ZIP 逐项配置校验路径、目标类型、公共字段和重复项', () => {
  const entry = {
    path: '目录/角色.png',
    name: '角色一',
    applicableEpisodes: '2,1',
    tags: ['人工'],
    remark: '保留',
  }
  const parsed = importSchema.parse({ target: 'materials', archiveEntries: [entry] })
  assert.equal(parsed.archiveEntries?.[0].name, '角色一')
  assert.equal(parsed.archiveEntries?.[0].applicableEpisodes, '1,2')
  assert.deepEqual(parsed.archiveEntries?.[0].tags, ['人工'])
  assert.equal(
    importSchema.safeParse({
      target: 'entities',
      materialIds: '',
      archiveEntries: [{ ...entry, type: 'character' }],
    }).success,
    true,
  )
  for (const input of [
    { target: 'materials', archiveEntries: [{ ...entry, path: '../越界.png' }] },
    { target: 'materials', archiveEntries: [{ ...entry, path: '程序.exe' }] },
    { target: 'materials', archiveEntries: [entry, { ...entry, path: '目录/角色.PNG' }] },
    { target: 'entities', archiveEntries: [entry] },
    { target: 'entities', archiveEntries: [{ ...entry, path: '文档.txt', type: 'scene' }] },
    { target: 'materials', archiveEntries: [{ ...entry, type: 'scene' }] },
    { target: 'materials', name: '公共名称', archiveEntries: [entry] },
  ])
    assert.equal(importSchema.safeParse(input).success, false, JSON.stringify(input))
})

test('全集、部分集数和未指定遵从主站语义', () => {
  assert.equal(episodesSchema.parse('10, 1,1'), '1,10')
  assert.ok(hasEpisode('-1', 7))
  assert.ok(!hasEpisode('10,11', 1))
  assert.ok(!hasEpisode(null, 1))
  assert.ok(!episodesSchema.safeParse('-1,2').success)
})
test('视频片段不得越界，图片不得声明时间段', () => {
  const segments = [{ startSec: 1, endSec: 2, description: '行人走过' }]
  assert.throws(() => checkRanges('image', 4, segments))
  assert.throws(() => checkRanges('video', 1, segments))
  assert.doesNotThrow(() => checkRanges('video', 2, segments))
})
test('AI 多义用途留空，盘点关键词规范化，向量只随可检索字段变化', () => {
  const meta = parseInventory({
    name: '街道',
    summary: '日景',
    expressiveMeaning: '繁华',
    subjects: ['行人'],
    tags: '建筑、建筑，上海',
    locations: [],
    qualityIssues: [],
    applicableEpisodes: null,
    referenceUse: [1, 2],
    usableRanges: [],
  })
  assert.deepEqual(meta.tags, ['建筑', '上海'])
  assert.equal(meta.referenceUse, null)
  assert.notEqual(hashText(vectorText(meta)), hashText(vectorText({ ...meta, name: '夜景' })))
  assert.equal(hashText('test'), createHash('sha256').update('test').digest('hex'))
  assert.throws(() => vectorLiteral([1]))
  assert.throws(() => vectorLiteral(Array(768).fill(0)))
  assert.throws(() => vectorLiteral(Array(768).fill(NaN)))
})
test('网页和直链分开，去重并丢弃不支持的 URL', () => {
  const items = candidates(
    {
      results: [
        { url: 'https://example.org/v.mp4' },
        { url: 'https://example.org/v.mp4' },
        { url: 'https://example.org/watch' },
        { url: 'file:///tmp/image.jpg' },
      ],
    },
    'video',
  )
  assert.deepEqual(
    items.map((i) => i.kind),
    ['video', 'link'],
  )
  for (const v of [
    'file:///tmp/pic',
    'http://localhost/',
    'http://127.0.0.1/',
    'http://[::1]/',
    'http://[::ffff:127.0.0.1]/',
    'http://10.1.2.3/',
  ])
    assert.throws(() => publicUrl(v))
})
test('视频检索先国外、再国内平台、最后扩大中文检索', () => {
  const rounds = videoSearchRounds('上海街景')
  assert.ok(rounds[0].excludeDomains?.includes('bilibili.com'))
  assert.ok(rounds[1].includeDomains?.includes('bilibili.com'))
  assert.ok(rounds[1].includeDomains?.includes('douyin.com'))
  assert.equal(rounds[2].includeDomains, undefined)
  assert.equal(rounds.length, 3)
})
test('Commons 页面和直链均不进入新候选，旧历史字段仍可读取', async () => {
  const items = candidates(
    {
      results: [
        { url: 'https://commons.wikimedia.org/wiki/File:Test_Street.webm', title: '开放视频' },
        { url: 'https://upload.wikimedia.org/wikipedia/commons/a/ab/Test.ogv' },
        { url: 'https://example.org/video.mp4' },
        { url: 'https://example.org/watch' },
      ],
    },
    'video',
  )
  assert.deepEqual(
    items.map((item) => item.url),
    ['https://example.org/video.mp4', 'https://example.org/watch'],
  )
  const images = candidates(
    {
      images: [
        { url: 'https://upload.wikimedia.org/wikipedia/commons/a/ab/Test.jpg' },
        { url: 'https://example.org/scene.jpg' },
      ],
    },
    'image',
  )
  assert.deepEqual(
    images.map((item) => item.url),
    ['https://example.org/scene.jpg'],
  )
  const legacy = resultSchema.parse({
    title: '旧 Commons 历史',
    description: '',
    url: 'https://commons.wikimedia.org/wiki/File:Old.webm',
    kind: 'video',
    acquisition: 'commons',
    provider: 'commons',
  })
  assert.equal(legacy.acquisition, 'commons')
  const owner = {
    userId: '1',
    username: 'test',
    isAdmin: true,
    boundClientId: null,
  } as Parameters<typeof search>[1]
  await assert.rejects(
    search(
      new Request(
        'https://example.org/material-library/api/search/download?kind=video&url=' +
          encodeURIComponent('https://upload.wikimedia.org/wikipedia/commons/a/ab/Test.ogv'),
      ),
      owner,
      'download',
    ),
    /Commons 来源已停用/,
  )
})
test('媒体下载在跳转前后都标明服务身份，失败时保留来源站状态码', async (t) => {
  t.mock.method(dns, 'lookup', async () => ({ address: '8.8.8.8', family: 4 }))
  const calls: string[] = []
  t.mock.method(undici, 'request', async (url: URL, options: { headers: Record<string, string> }) => {
    assert.match(
      options.headers['user-agent'],
      /^OpenFlickMaterialLibrary\/\S+ \(https:\/\/openflick\.net\/material-library\)/,
    )
    calls.push(url.pathname)
    const body = { dump: async () => {} }
    return url.pathname === '/start'
      ? { statusCode: 302, headers: { location: '/image.png' }, body }
      : { statusCode: 403, headers: {}, body }
  })
  await assert.rejects(
    downloadMedia('https://example.org/start', 'image', tmpdir(), new AbortController().signal),
    /HTTP 403/,
  )
  assert.deepEqual(calls, ['/start', '/image.png'])
})
test('搜索媒体以同源附件流式下载，保留内容并清理文件名', async (t) => {
  t.mock.method(dns, 'lookup', async () => ({ address: '8.8.8.8', family: 4 }))
  t.mock.method(undici, 'request', async () => ({
    statusCode: 200,
    headers: { 'content-type': 'image/png', 'content-length': '4' },
    body: Readable.from([Buffer.from('test')]),
  }))
  const response = await streamMediaDownload(
    'https://example.org/image.png',
    'image',
    '街景/参考',
    new AbortController().signal,
  )
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('content-type'), 'image/png')
  assert.equal(response.headers.get('content-length'), '4')
  assert.match(response.headers.get('content-disposition')!, /^attachment;/)
  assert.ok(response.headers.get('content-disposition')!.includes(encodeURIComponent('街景_参考.png')))
  assert.equal(Buffer.from(await response.arrayBuffer()).toString(), 'test')
})
test('ZIP 文件名在 Windows 和 macOS 均按相对路径处理', () => {
  for (const name of ['../outside', '/outside', 'foo/../../bar', 'Z:\\outside', 'foo:bar', 'a\\b', 'con.txt'])
    assert.throws(() => archivePath('data', name))
  assert.equal(archivePath('data', '照片/图.png'), resolve('data', '照片', '图.png'))
})
test('DOCX 和 Markdown 提取正文供盘点', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'material-doc-'))
  try {
    const zip = new JSZip()
    zip.file('word/document.xml', '<w:p><w:t>上海 &amp; 南京</w:t></w:p>')
    const file = join(dir, 'style.docx')
    await writeFile(file, await zip.generateAsync({ type: 'nodebuffer' }))
    assert.equal(await documentText(file), '上海 & 南京')
    await writeFile(join(dir, 'plan.md'), '# 参考')
    assert.equal(await documentText(join(dir, 'plan.md')), '# 参考')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
