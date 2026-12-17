import test from 'node:test'
import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import {
  downloadPlatformVideo,
  platformDownloadFormat,
  probePlatformVideo,
  videoPlatform,
} from '../src/lib/material-library/video-page'

function processDouble() {
  const child: any = new EventEmitter()
  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  child.exitCode = null
  child.signalCode = null
  child.killed = false
  child.kill = () => {
    child.killed = true
    return true
  }
  return child
}
function finish(child: any, output: string) {
  child.stdout.end(output)
  child.stderr.end()
  setImmediate(() => child.emit('close', 0))
}

test('平台 URL 使用精确主机和单视频路径', () => {
  assert.equal(videoPlatform('https://www.bilibili.com/video/BV1ab411c7XY/'), 'bilibili')
  assert.equal(videoPlatform('https://www.youtube.com/watch?v=abcdefghijk'), 'youtube')
  assert.equal(videoPlatform('https://youtu.be/abcdefghijk'), 'youtube')
  assert.equal(videoPlatform('https://vimeo.com/12345678'), 'vimeo')
  assert.equal(videoPlatform('https://www.douyin.com/video/1234567890'), 'douyin')
  assert.equal(videoPlatform('https://www.tiktok.com/@user/video/1234567890'), 'tiktok')
  assert.equal(videoPlatform('https://example.org/watch'), null)
  for (const url of [
    'https://www.bilibili.com.evil.test/video/BV1ab411c7XY',
    'https://www.bilibili.com/list/watchlater',
    'http://www.bilibili.com/video/BV1ab411c7XY',
    'https://youtube.com.evil.test/watch?v=abcdefghijk',
    'https://vimeo.com/categories',
    'http://127.0.0.1/video/BV1ab411c7XY',
  ])
    assert.equal(videoPlatform(url), null, url)
})

test('未知网站在启动 yt-dlp 前就会被拒绝', async () => {
  await assert.rejects(
    probePlatformVideo('https://example.org/watch', new AbortController().signal),
    /暂不支持平台解析/,
  )
})

test('B站 yt-dlp 使用 DASH 合并且无本机配置、Cookie 或敏感环境', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'material-platform-'))
  try {
    t.mock.method(childProcess, 'spawn', (command: string, args: string[], options: any) => {
      assert.equal(command, 'yt-dlp')
      assert.ok(args.includes('--ignore-config'))
      assert.ok(args.includes('--no-simulate'))
      assert.ok(args.includes('--no-playlist'))
      assert.ok(
        args.includes(
          'bv*[ext=mp4][height<=1080][vcodec^=avc]+ba[ext=m4a]/bv*[ext=mp4][height<=1080]+ba[ext=m4a]/bv*[height<=1080]+ba/best[ext=mp4][height<=1080]/best[height<=1080]',
        ),
      )
      assert.equal(args[args.indexOf('--concurrent-fragments') + 1], '4')
      assert.ok(!args.some((arg) => arg.includes('cookie')))
      assert.equal(args.at(-1), 'https://www.bilibili.com/video/BV1ab411c7XY/')
      assert.equal(args.at(-2), '--')
      assert.equal(options.shell, false)
      for (const key of [
        'DATABASE_URL',
        'OSS_ACCESS_KEY_SECRET',
        'TAVILY_API_KEY',
        'ARK_API_KEY',
        'GEMINI_API_KEY',
      ])
        assert.ok(!(key in options.env), key)
      const child = processDouble()
      const path = join(directory, 'source.mp4')
      void writeFile(path, Buffer.from('video')).then(() => finish(child, path + '\n'))
      return child
    })
    const result = await downloadPlatformVideo(
      'https://www.bilibili.com/video/BV1ab411c7XY/',
      directory,
      new AbortController().signal,
    )
    assert.equal(result.platform, 'bilibili')
    assert.equal(result.fileName, 'source.mp4')
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('yt-dlp 返回任务目录外路径会被拒绝', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'material-platform-'))
  try {
    t.mock.method(childProcess, 'spawn', () => {
      const child = processDouble()
      finish(child, resolve(tmpdir(), 'outside.mp4') + '\n')
      return child
    })
    await assert.rejects(
      downloadPlatformVideo(
        'https://www.youtube.com/watch?v=abcdefghijk',
        directory,
        new AbortController().signal,
      ),
      /不安全路径/,
    )
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('元数据探测只读信息并保留内容证据，不触发正式下载', async (t) => {
  t.mock.method(childProcess, 'spawn', (_command: string, args: string[]) => {
    assert.ok(args.includes('--dump-single-json'))
    assert.ok(args.includes('--skip-download'))
    assert.ok(!args.includes('--no-simulate'))
    assert.ok(args.includes('youtube:skip=translated_subs'))
    assert.ok(args.includes('--cache-dir'))
    const child = processDouble()
    finish(
      child,
      JSON.stringify({
        title: '公开视频',
        description: '视频说明',
        channel: '发布频道',
        tags: ['标签'],
        chapters: [{ title: '章节' }],
        duration: 12.4,
        formats: [{ vcodec: 'h264' }],
      }),
    )
    return child
  })
  const result = await probePlatformVideo(
    'https://www.youtube.com/watch?v=abcdefghijk',
    new AbortController().signal,
  )
  assert.equal(result.description, '视频说明')
  assert.equal(result.channel, '发布频道')
  assert.deepEqual(result.tags, ['标签'])
  assert.deepEqual(result.chapters, ['章节'])
  assert.equal(result.durationSeconds, 12)
})

test('通用平台优先 1080p H.264/AAC 分轨，再回退现成 MP4', () => {
  const format = platformDownloadFormat('youtube')
  assert.ok(format.startsWith('bv*[ext=mp4][height<=1080][vcodec^=avc]+ba[ext=m4a]/'))
  assert.ok(format.includes('best[ext=mp4][height<=1080][acodec!=none]'))
})

test('元数据探测在搜索阶段拒绝直播和超过下载上限的视频', async (t) => {
  let calls = 0
  t.mock.method(childProcess, 'spawn', () => {
    const live = calls++ === 0
    const child = processDouble()
    finish(
      child,
      JSON.stringify({
        title: '视频',
        duration: live ? 10 : 3601,
        is_live: live,
        live_status: live ? 'is_live' : 'not_live',
        formats: [{ vcodec: 'h264' }],
      }),
    )
    return child
  })
  await assert.rejects(
    probePlatformVideo('https://www.youtube.com/watch?v=live0001', new AbortController().signal),
    /可下载/,
  )
  await assert.rejects(
    probePlatformVideo('https://www.youtube.com/watch?v=long0001', new AbortController().signal),
    /可下载/,
  )
})
