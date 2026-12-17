import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { join, extname } from 'node:path'
import { createWriteStream } from 'node:fs'
import { Agent, request } from 'undici'
import { pipeline } from 'node:stream/promises'
import { Readable, Transform } from 'node:stream'
import ipaddr from 'ipaddr.js'
import { ApiError } from '../http'
import { mediaKind } from './media'
import { sizeLimit } from './files'

export function publicUrl(value: string) {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new ApiError('来源链接无效')
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.port || url.username || url.password)
    throw new ApiError('仅支持公开 HTTP(S) 资源')
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (isIP(host)) assertAddress(host)
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local'))
    throw new ApiError('不支持内部地址')
  return url
}
function assertAddress(ip: string) {
  if (ipaddr.process(ip).range() !== 'unicast') throw new ApiError('不支持内部地址')
}
const extensions: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/bmp': '.bmp',
  'image/tiff': '.tiff',
  'video/mp4': '.mp4',
  'video/webm': '.webm',
  'video/quicktime': '.mov',
  'video/ogg': '.ogv',
  'application/ogg': '.ogv',
  'video/x-matroska': '.mkv',
  'video/x-msvideo': '.avi',
}

// 每次重定向都重新校验并固定地址。取得响应后由调用方关闭连接池。
async function openResource(value: string, signal: AbortSignal, accept = '*/*') {
  let url = publicUrl(value)
  for (let hop = 0; hop <= 4; hop++) {
    const host = url.hostname.replace(/^\[|\]$/g, '')
    const { address, family } = await lookup(host, { family: 0 })
    assertAddress(address)
    const dispatcher = new Agent({
      connect: { autoSelectFamily: false, lookup: (_name, _options, cb) => cb(null, address, family) },
    })
    let streaming = false
    try {
      const res = await request(url, {
        dispatcher,
        headers: {
          'user-agent': 'OpenFlickMaterialLibrary/1.0 (https://openflick.net/material-library) undici',
          accept,
        },
        signal: AbortSignal.any([signal, AbortSignal.timeout(180000)]),
      })
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        await res.body.dump({ limit: 64 * 1024 }).catch(() => undefined)
        url = publicUrl(new URL(String(res.headers.location), url).href)
        continue
      }
      if (res.statusCode !== 200) {
        await res.body.dump({ limit: 64 * 1024 }).catch(() => undefined)
        throw new ApiError(`来源站未提供文件（HTTP ${res.statusCode}），请重新选择或本地上传`)
      }
      streaming = true
      return { ...res, url, dispatcher }
    } finally {
      if (!streaming) await dispatcher.destroy()
    }
  }
  throw new ApiError('来源重定向次数过多')
}

async function openMedia(value: string, kind: 'image' | 'video', signal: AbortSignal) {
  const res = await openResource(value, signal)
  let streaming = false
  try {
    const mime = String(res.headers['content-type']).split(';')[0].toLowerCase()
    const ext =
      extensions[mime] ?? (mime === 'application/octet-stream' ? extname(res.url.pathname).toLowerCase() : '')
    const fileName = 'resource' + ext
    if (mediaKind(fileName) !== kind) {
      await res.body.dump({ limit: 64 * 1024 }).catch(() => undefined)
      throw new ApiError('来源返回的内容不是所选媒体文件')
    }
    const limit = sizeLimit(fileName)
    const declared = Number(res.headers['content-length'])
    const contentLength = Number.isFinite(declared) && declared >= 0 ? declared : null
    if (contentLength !== null && contentLength > limit) {
      await res.body.dump({ limit: 64 * 1024 }).catch(() => undefined)
      throw new ApiError('来源文件过大', 413)
    }
    if (contentLength === 0) {
      await res.body.dump({ limit: 64 * 1024 }).catch(() => undefined)
      throw new ApiError('来源文件为空')
    }
    streaming = true
    return { body: res.body, contentType: mime, contentLength, fileName, limit, dispatcher: res.dispatcher }
  } finally {
    if (!streaming) await res.dispatcher.destroy()
  }
}

function limitedStream(limit: number, count: (bytes: number) => void) {
  let bytes = 0
  return new Transform({
    transform(chunk, _, callback) {
      bytes += chunk.length
      count(bytes)
      callback(bytes > limit ? new ApiError('来源文件过大', 413) : null, chunk)
    },
  })
}

export async function downloadMedia(
  value: string,
  kind: 'image' | 'video',
  directory: string,
  signal: AbortSignal,
) {
  const media = await openMedia(value, kind, signal)
  const path = join(directory, media.fileName)
  let bytes = 0
  try {
    await pipeline(
      media.body,
      limitedStream(media.limit, (n) => (bytes = n)),
      createWriteStream(path, { flags: 'wx' }),
      {
        signal,
      },
    )
    if (!bytes) throw new ApiError('来源文件为空')
    return { fileName: media.fileName, path }
  } finally {
    await media.dispatcher.destroy()
  }
}

// 只读取公开静态 HTML，不执行脚本；用于识别页面声明的公开视频文件。
export async function readPublicHtml(value: string, signal: AbortSignal, maxBytes = 1_000_000) {
  const res = await openResource(value, signal, 'text/html,application/xhtml+xml')
  try {
    const mime = String(res.headers['content-type']).split(';')[0].toLowerCase()
    if (!['text/html', 'application/xhtml+xml'].includes(mime)) {
      await res.body.dump({ limit: 64 * 1024 }).catch(() => undefined)
      throw new ApiError('来源不是可解析的网页')
    }
    const chunks: Buffer[] = []
    let bytes = 0
    for await (const chunk of res.body) {
      const data = Buffer.from(chunk)
      bytes += data.length
      if (bytes > maxBytes) throw new ApiError('来源页面超过解析上限', 413)
      chunks.push(data)
    }
    if (!bytes) throw new ApiError('来源页面为空')
    return { html: Buffer.concat(chunks).toString('utf8'), url: res.url.href }
  } finally {
    await res.dispatcher.destroy()
  }
}

// 只读取公开字幕文本，不执行页面脚本，也不保存完整视频。
export async function readPublicText(value: string, signal: AbortSignal, maxBytes = 512_000) {
  const res = await openResource(
    value,
    signal,
    'text/vtt,text/plain,application/x-subrip,application/xml,text/xml',
  )
  try {
    const mime = String(res.headers['content-type']).split(';')[0].toLowerCase()
    if (!['text/vtt', 'text/plain', 'application/x-subrip', 'application/xml', 'text/xml'].includes(mime)) {
      await res.body.dump({ limit: 64 * 1024 }).catch(() => undefined)
      throw new ApiError('来源不是可解析的字幕文本')
    }
    const chunks: Buffer[] = []
    let bytes = 0
    for await (const chunk of res.body) {
      const data = Buffer.from(chunk)
      bytes += data.length
      if (bytes > maxBytes) throw new ApiError('来源字幕超过解析上限', 413)
      chunks.push(data)
    }
    if (!bytes) throw new ApiError('来源字幕为空')
    return Buffer.concat(chunks).toString('utf8')
  } finally {
    await res.dispatcher.destroy()
  }
}

// 仅验证响应头并读取极少量内容，不保存媒体文件。
export async function probeMedia(value: string, kind: 'image' | 'video', signal: AbortSignal) {
  const media = await openMedia(value, kind, signal)
  try {
    await media.body.dump({ limit: 64 * 1024 }).catch(() => undefined)
    return { contentType: media.contentType, contentLength: media.contentLength, fileName: media.fileName }
  } finally {
    await media.dispatcher.destroy()
  }
}

function attachment(name: string, extension: string) {
  const base =
    name
      .trim()
      .replace(/[\\/:*?"<>|\x00-\x1f]/g, '_')
      .replace(/[. ]+$/, '')
      .slice(0, 180) || 'download'
  const fileName = base + extension
  const encoded = encodeURIComponent(fileName).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16))
  return `attachment; filename="download${extension}"; filename*=UTF-8''${encoded}`
}

// 搜索结果的跨域媒体由同源接口流式转发，不写入磁盘，也不把整个文件读入内存。
export async function streamMediaDownload(
  value: string,
  kind: 'image' | 'video',
  name: string,
  signal: AbortSignal,
) {
  const media = await openMedia(value, kind, signal)
  const stream = media.body.pipe(limitedStream(media.limit, () => undefined))
  let closed = false
  const close = () => {
    if (closed) return
    closed = true
    void media.dispatcher.destroy()
  }
  stream.once('end', close)
  stream.once('close', close)
  stream.once('error', close)
  media.body.once('error', close)
  media.body.once('close', close)
  return new Response(Readable.toWeb(stream) as ReadableStream, {
    headers: {
      'Content-Type': media.contentType,
      'Content-Disposition': attachment(name, extname(media.fileName)),
      'Cache-Control': 'private, no-store',
      ...(media.contentLength !== null ? { 'Content-Length': String(media.contentLength) } : {}),
    },
  })
}
