import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { join, extname } from 'node:path'
import { createWriteStream } from 'node:fs'
import { Agent, request } from 'undici'
import { pipeline } from 'node:stream/promises'
import { Transform } from 'node:stream'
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
  'video/x-matroska': '.mkv',
  'video/x-msvideo': '.avi',
}

// 校验并固定本次连接的地址，重定向后重新检查。
export async function downloadMedia(
  value: string,
  kind: 'image' | 'video',
  directory: string,
  signal: AbortSignal,
) {
  let url = publicUrl(value)
  for (let hop = 0; hop <= 4; hop++) {
    const host = url.hostname.replace(/^\[|\]$/g, '')
    const { address, family } = await lookup(host, { family: 0 })
    assertAddress(address)
    const dispatcher = new Agent({
      connect: { autoSelectFamily: false, lookup: (_name, _options, cb) => cb(null, address, family) },
    })
    try {
      const res = await request(url, {
        dispatcher,
        headers: { 'user-agent': 'OpenFlickMaterialLibrary/1.0 (https://openflick.net/material-library) undici' },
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
      const mime = String(res.headers['content-type']).split(';')[0].toLowerCase()
      const ext =
        extensions[mime] ?? (mime === 'application/octet-stream' ? extname(url.pathname).toLowerCase() : '')
      const fileName = 'resource' + ext
      if (mediaKind(fileName) !== kind) {
        await res.body.dump({ limit: 64 * 1024 }).catch(() => undefined)
        throw new ApiError('来源返回的内容不是所选媒体文件')
      }
      const path = join(directory, fileName),
        limit = sizeLimit(fileName)
      let bytes = 0
      const check = new Transform({
        transform(chunk, _, cb) {
          bytes += chunk.length
          cb(bytes > limit ? new ApiError('来源文件过大') : null, chunk)
        },
      })
      await pipeline(res.body, check, createWriteStream(path, { flags: 'wx' }), { signal })
      if (!bytes) throw new ApiError('来源文件为空')
      return { fileName, path }
    } finally {
      await dispatcher.destroy()
    }
  }
  throw new ApiError('来源重定向次数过多')
}
