import childProcess, { type ChildProcess } from 'node:child_process'
import { basename, join, resolve, sep } from 'node:path'
import { readdir, stat } from 'node:fs/promises'
import { config } from '../config'
import { ApiError } from '../http'
import { publicUrl } from './download'
import { sizeLimit } from './files'

export type VideoPlatform = 'bilibili' | 'youtube' | 'vimeo' | 'douyin' | 'tiktok' | 'generic'
export type PlatformVideoProbe = {
  title: string
  platform: VideoPlatform
  description: string
  channel: string
  tags: string[]
  chapters: string[]
  durationSeconds?: number
  caption?: { url: string; extension: 'vtt' | 'srt' }
}
const ytDlpCacheDirectory = resolve(config.media.tempDirectory, 'yt-dlp-cache')

export function videoPlatform(value: string): VideoPlatform | null {
  try {
    const url = publicUrl(value)
    if (url.protocol !== 'https:' || url.username || url.password) return null
    const host = url.hostname
    if (['bilibili.com', 'www.bilibili.com', 'm.bilibili.com'].includes(host))
      return /^\/video\/(?:BV[\da-z]+|av\d+)\/?$/i.test(url.pathname) ? 'bilibili' : null
    if (host === 'youtu.be') return /^\/[\w-]{6,}\/?$/.test(url.pathname) ? 'youtube' : null
    if (['youtube.com', 'www.youtube.com', 'm.youtube.com'].includes(host)) {
      if (url.pathname === '/watch' && (url.searchParams.get('v')?.length ?? 0) >= 6) return 'youtube'
      if (/^\/shorts\/[\w-]{6,}\/?$/.test(url.pathname)) return 'youtube'
    }
    if (['douyin.com', 'www.douyin.com'].includes(host) && /^\/video\/\d+\/?$/.test(url.pathname))
      return 'douyin'
    if (host === 'www.iesdouyin.com' && /^\/share\/video\/\d+\/?$/.test(url.pathname)) return 'douyin'
    if (['v.douyin.com', 'vm.tiktok.com'].includes(host) && url.pathname.length > 1)
      return host === 'v.douyin.com' ? 'douyin' : 'tiktok'
    if (['tiktok.com', 'www.tiktok.com'].includes(host) && /^\/@[^/]+\/video\/\d+\/?$/.test(url.pathname))
      return 'tiktok'
    if (['vimeo.com', 'www.vimeo.com'].includes(host) && /^\/\d+\/?$/.test(url.pathname)) return 'vimeo'
    if (host === 'player.vimeo.com' && /^\/video\/\d+\/?$/.test(url.pathname)) return 'vimeo'
  } catch {}
  return null
}

function terminate(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return
  if (process.platform === 'win32') {
    if (child.pid)
      childProcess.execFile(
        'taskkill.exe',
        ['/PID', String(child.pid), '/T', '/F'],
        { windowsHide: true },
        () => undefined,
      )
  } else if (child.pid) {
    try {
      process.kill(-child.pid, 'SIGTERM')
    } catch {
      child.kill('SIGTERM')
    }
  }
}

async function directoryBytes(directory: string) {
  let total = 0
  for (const name of await readdir(directory)) {
    const info = await stat(join(directory, name)).catch(() => null)
    if (info?.isFile()) total += info.size
  }
  return total
}

export function platformDownloadFormat(platform: VideoPlatform) {
  return platform === 'bilibili'
    ? 'bv*[ext=mp4][height<=1080][vcodec^=avc]+ba[ext=m4a]/bv*[ext=mp4][height<=1080]+ba[ext=m4a]/bv*[height<=1080]+ba/best[ext=mp4][height<=1080]/best[height<=1080]'
    : 'bv*[ext=mp4][height<=1080][vcodec^=avc]+ba[ext=m4a]/best[ext=mp4][height<=1080][vcodec^=avc][acodec!=none]/bv*[ext=mp4][height<=1080]+ba[ext=m4a]/best[ext=mp4][height<=1080][acodec!=none]/best[height<=1080]'
}

export async function downloadPlatformVideo(value: string, directory: string, signal: AbortSignal) {
  const source = publicUrl(value)
  if (source.protocol !== 'https:') throw new ApiError('平台视频仅支持公开 HTTPS 页面')
  const platform = videoPlatform(value)
  if (!platform) throw new ApiError('该网站暂不支持平台解析，请使用直链或支持的视频平台')
  if (!config.platformResolver.enabled) throw new ApiError('平台视频解析尚未启用', 503)
  const cfg = config.platformResolver,
    binary = cfg.ytDlpPath || 'yt-dlp',
    maxBytes = sizeLimit('source.mp4'),
    timeout = AbortSignal.timeout(cfg.timeoutSeconds * 1000),
    combined = AbortSignal.any([signal, timeout])
  const format = platformDownloadFormat(platform)
  const ffmpeg = config.media.ffmpegPath
  const args = [
    '--ignore-config',
    '--no-simulate',
    '--no-playlist',
    '--max-filesize',
    String(maxBytes),
    '--match-filter',
    `!is_live & !was_live & duration <= ${cfg.maxDurationSeconds}`,
    '--socket-timeout',
    '20',
    '--retries',
    '0',
    '--fragment-retries',
    '0',
    '--extractor-retries',
    '0',
    '--extractor-args',
    'youtube:skip=translated_subs',
    '--cache-dir',
    ytDlpCacheDirectory,
    '--concurrent-fragments',
    '4',
    '--no-overwrites',
    '--encoding',
    'utf-8',
    '--js-runtimes',
    `node:${process.execPath}`,
    ...(ffmpeg.includes('/') || ffmpeg.includes('\\') ? ['--ffmpeg-location', ffmpeg] : []),
    '--merge-output-format',
    'mp4',
    '-f',
    format,
    '-o',
    join(directory, 'source.%(ext)s'),
    '--print',
    'after_move:filepath',
    '--print',
    'filepath',
    '--',
    value,
  ]
  return new Promise<{ path: string; fileName: string; platform: VideoPlatform }>(
    (resolvePromise, reject) => {
      let stdout = '',
        stderrBytes = 0,
        settled = false,
        checking = false
      const env: NodeJS.ProcessEnv = {
        NODE_ENV: process.env.NODE_ENV,
        PATH: process.env.PATH ?? '',
      }
      if (process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot
      if (process.env.PATHEXT) env.PATHEXT = process.env.PATHEXT
      const child = childProcess.spawn(binary, args, {
        env,
        shell: false,
        signal: combined,
        detached: process.platform !== 'win32',
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      const abortError = () =>
        signal.aborted
          ? signal.reason instanceof Error
            ? signal.reason
            : new ApiError('任务已取消')
          : new ApiError('平台视频下载超时，请稍后重试', 504)
      const finish = (error?: unknown) => {
        if (settled) return
        settled = true
        clearInterval(watcher)
        if (error) {
          terminate(child)
          reject(error)
        }
      }
      const watcher = setInterval(() => {
        if (checking || settled) return
        checking = true
        void directoryBytes(directory)
          .then((bytes) => {
            if (bytes > maxBytes * 1.5) finish(new ApiError('平台视频临时文件超过安全上限', 413))
          })
          .catch(() => undefined)
          .finally(() => {
            checking = false
          })
      }, 2000)
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk: string) => {
        stdout += chunk
        if (Buffer.byteLength(stdout) > 64 * 1024) finish(new ApiError('平台下载器输出超过安全上限'))
      })
      child.stderr.on('data', (chunk: Buffer) => {
        stderrBytes += chunk.length
        if (stderrBytes > 32 * 1024) finish(new ApiError('平台下载器日志超过安全上限'))
      })
      child.once('error', () => {
        if (combined.aborted) finish(abortError())
        else finish(new ApiError('平台下载器不可用，请检查 YT_DLP_PATH 配置', 503))
      })
      child.once('close', (code) => {
        if (settled) return
        if (combined.aborted) return finish(abortError())
        if (code !== 0) return finish(new ApiError('平台视频解析失败，视频可能不存在、需要登录或暂不支持'))
        void (async () => {
          const lines = stdout
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter(Boolean)
          const output = lines.at(-1)
          if (!output) throw new ApiError('平台下载器未返回视频文件')
          const path = resolve(output)
          if (!path.startsWith(resolve(directory) + sep)) throw new ApiError('平台下载器返回了不安全路径')
          const info = await stat(path)
          if (!info.isFile() || !info.size || info.size > sizeLimit(basename(path)))
            throw new ApiError('平台视频文件为空或超过大小限制', 413)
          settled = true
          clearInterval(watcher)
          resolvePromise({ path, fileName: basename(path), platform })
        })().catch((error) => finish(error))
      })
    },
  )
}

type CaptionPool = Record<string, { url?: unknown; ext?: unknown }[] | undefined>
function preferredCaption(subtitles?: CaptionPool, automatic?: CaptionPool): PlatformVideoProbe['caption'] {
  for (const pool of [subtitles, automatic]) {
    if (!pool) continue
    const languages = Object.keys(pool).sort((a, b) => {
      const rank = (value: string) => (/^zh(?:-|$)/i.test(value) ? 0 : /^en(?:-|$)/i.test(value) ? 1 : 2)
      return rank(a) - rank(b)
    })
    for (const language of languages) {
      for (const track of pool[language] ?? []) {
        const extension = track.ext === 'vtt' || track.ext === 'srt' ? track.ext : null
        if (!extension || typeof track.url !== 'string' || track.url.length > 8192) continue
        try {
          const url = publicUrl(track.url)
          if (url.protocol !== 'https:') continue
          return { url: url.href, extension }
        } catch {}
      }
    }
  }
  return undefined
}

// 已知平台只读取元数据；未知网页不进入通用 yt-dlp 解析，避免绕过统一下载安全边界。
export async function probePlatformVideo(value: string, signal: AbortSignal) {
  const source = publicUrl(value)
  const platform = videoPlatform(value)
  if (source.protocol !== 'https:' || !config.platformResolver.enabled) throw new ApiError('未识别到公开视频')
  if (!platform) throw new ApiError('该网站暂不支持平台解析，请使用直链或支持的视频平台')
  const timeout = AbortSignal.timeout(Math.min(config.platformResolver.timeoutSeconds, 20) * 1000),
    combined = AbortSignal.any([signal, timeout])
  const args = [
    '--ignore-config',
    '--dump-single-json',
    '--skip-download',
    '--no-playlist',
    '--no-warnings',
    '--encoding',
    'utf-8',
    '--socket-timeout',
    '20',
    '--retries',
    '0',
    '--extractor-retries',
    '0',
    '--extractor-args',
    'youtube:skip=translated_subs',
    '--cache-dir',
    ytDlpCacheDirectory,
    '--js-runtimes',
    `node:${process.execPath}`,
    '--',
    value,
  ]
  return new Promise<PlatformVideoProbe>((resolvePromise, reject) => {
    let stdout = '',
      stderrBytes = 0,
      settled = false
    const env: NodeJS.ProcessEnv = { NODE_ENV: process.env.NODE_ENV, PATH: process.env.PATH ?? '' }
    if (process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot
    if (process.env.PATHEXT) env.PATHEXT = process.env.PATHEXT
    const child = childProcess.spawn(config.platformResolver.ytDlpPath || 'yt-dlp', args, {
      env,
      shell: false,
      signal: combined,
      detached: process.platform !== 'win32',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const fail = (error: unknown) => {
      if (settled) return
      settled = true
      terminate(child)
      reject(error)
    }
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk
      if (Buffer.byteLength(stdout) > 4 * 1024 * 1024) fail(new ApiError('平台元数据超过安全上限'))
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderrBytes += chunk.length
      if (stderrBytes > 32 * 1024) fail(new ApiError('平台下载器日志超过安全上限'))
    })
    child.once('error', () => fail(new ApiError('平台下载器不可用，请检查 YT_DLP_PATH 配置', 503)))
    child.once('close', (code) => {
      if (settled) return
      if (combined.aborted) return fail(new ApiError('平台视频识别超时'))
      if (code !== 0) return fail(new ApiError('未识别到公开视频'))
      try {
        const info = JSON.parse(stdout) as {
          _type?: string
          title?: string
          description?: string
          channel?: string
          uploader?: string
          tags?: unknown[]
          chapters?: { title?: unknown }[]
          duration?: number
          is_live?: boolean
          was_live?: boolean
          live_status?: string
          entries?: unknown[]
          vcodec?: string
          formats?: { vcodec?: string }[]
          requested_formats?: { vcodec?: string }[]
          subtitles?: CaptionPool
          automatic_captions?: CaptionPool
        }
        const formats = [...(info.formats ?? []), ...(info.requested_formats ?? [])]
        const durationSeconds =
          Number.isFinite(info.duration) && info.duration! > 0 ? Math.round(info.duration!) : undefined
        if (
          info._type === 'playlist' ||
          info.entries ||
          info.is_live ||
          info.was_live ||
          (info.live_status && info.live_status !== 'not_live') ||
          (durationSeconds && durationSeconds > config.platformResolver.maxDurationSeconds) ||
          (!formats.some((format) => format.vcodec && format.vcodec !== 'none') &&
            !(info.vcodec && info.vcodec !== 'none'))
        )
          throw new ApiError('未识别到可下载的公开视频')
        settled = true
        resolvePromise({
          title: String(info.title ?? '').slice(0, 255),
          platform,
          description: String(info.description ?? '').slice(0, 3000),
          channel: String(info.channel ?? info.uploader ?? '').slice(0, 255),
          tags: (info.tags ?? [])
            .filter((tag): tag is string => typeof tag === 'string')
            .map((tag) => tag.slice(0, 100))
            .slice(0, 20),
          chapters: (info.chapters ?? [])
            .map((chapter) => (typeof chapter.title === 'string' ? chapter.title.slice(0, 255) : ''))
            .filter(Boolean)
            .slice(0, 20),
          ...(durationSeconds ? { durationSeconds } : {}),
          caption: preferredCaption(info.subtitles, info.automatic_captions),
        })
      } catch (error) {
        fail(error instanceof ApiError ? error : new ApiError('平台视频元数据格式异常'))
      }
    })
  })
}
