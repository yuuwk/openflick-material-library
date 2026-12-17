import OSS from 'ali-oss'
import { stat, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { createWriteStream } from 'node:fs'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { join, extname } from 'node:path'
import busboy from 'busboy'
import { config, profile } from '../config'
import { ApiError } from '../http'
import { mediaContentType, mediaKind } from './media'
import { DOCUMENT_EXTENSIONS, importSchema } from './contracts'

let client: OSS | undefined
function oss() {
  const { region, endpoint, bucket, accessKeyId, accessKeySecret } = config.oss
  if (!bucket || !accessKeyId || !accessKeySecret || !region || !endpoint)
    throw new ApiError('请配置 OSS 存储', 503)
  const test = profile === 'test' && endpoint.startsWith('http://localhost:')
  return (client ??= new OSS({
    region,
    endpoint,
    bucket,
    accessKeyId,
    accessKeySecret,
    cname: test,
    secure: !test,
    timeout: 180000,
  }))
}
function allowedKey(key: string) {
  if (!key.startsWith(config.oss.prefix) || key.includes('..') || key.includes('\\'))
    throw new ApiError('无效的存储路径')
  return key
}
export async function putFile(key: string, file: string) {
  const options = { headers: { 'Content-Type': mediaContentType(file) } }
  if ((await stat(file)).size > 100 * 1024 * 1024)
    await oss().multipartUpload(allowedKey(key), file, { ...options, partSize: 8 * 1024 * 1024, parallel: 3 })
  else await oss().put(allowedKey(key), file, options)
}
export async function getFile(key: string, file: string) {
  await oss().get(allowedKey(key), file)
}
export async function frameData(key: string) {
  const result = await oss().get(allowedKey(key))
  return 'data:image/jpeg;base64,' + Buffer.from(result.content).toString('base64')
}
export async function removeFiles(keys: string[]) {
  for (const key of keys) await oss().delete(allowedKey(key))
}
export function signed(key: string, fileName: string, download = false) {
  const name = encodeURIComponent(fileName).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16))
  return oss().signatureUrl(allowedKey(key), {
    expires: config.oss.signedUrlExpireSeconds,
    response: {
      'content-disposition': (download ? 'attachment' : 'inline') + "; filename*=UTF-8''" + name,
    },
  })
}
export function presentFile<
  T extends { ossKey: string | null; fileName: string; keyframes?: unknown; kind: string },
>(row: T) {
  const keys = Array.isArray(row.keyframes)
    ? row.keyframes.filter((v): v is string => typeof v === 'string')
    : []
  return {
    ...row,
    fileUrl: row.ossKey ? signed(row.ossKey, row.fileName, row.kind === 'document') : null,
    keyframes: keys.map((k) => signed(k, 'frame.jpg')),
  }
}
export async function tempDir<T>(fn: (dir: string) => Promise<T>) {
  const root = config.media.tempDirectory
  await mkdir(root, { recursive: true })
  const dir = await mkdtemp(join(root, 'material-'))
  try {
    return await fn(dir)
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 })
  }
}
export function sizeLimit(fileName: string) {
  const ext = extname(fileName).toLowerCase(),
    cfg = config.upload,
    kind = mediaKind(fileName)
  const mb =
    kind === 'image'
      ? cfg.maxImageSizeMB
      : kind === 'video'
        ? cfg.maxVideoSizeMB
        : ext === '.zip'
          ? cfg.maxZipSizeMB
          : DOCUMENT_EXTENSIONS.has(ext)
            ? cfg.maxDocumentSizeMB
            : 0
  if (!mb) throw new ApiError('请选择图片、视频、PDF、DOCX、TXT、Markdown 或 ZIP 文件', 415)
  return mb * 1024 * 1024
}

export async function readUpload(request: Request, dir: string) {
  if (!request.body || !request.headers.get('content-type')?.startsWith('multipart/form-data'))
    throw new ApiError('需要上传文件')
  const maxSize = Math.max(...Object.values(config.upload)) * 1024 * 1024
  let parser: ReturnType<typeof busboy>
  try {
    parser = busboy({
      headers: Object.fromEntries(request.headers),
      defParamCharset: 'utf8',
      limits: { files: 1, fields: 1, fileSize: maxSize + 1, fieldSize: 100_000 },
    })
  } catch {
    throw new ApiError('上传格式无效')
  }
  let fileName = '',
    options = '',
    path = '',
    error: unknown
  let written: Promise<void> | undefined
  parser.on('field', (key, value, info) => {
    if (key === 'options' && !info.valueTruncated) options = value
  })
  parser.on('filesLimit', () => {
    error = new ApiError('每次请求请上传一个文件')
  })
  parser.on('file', (key, input, info) => {
    try {
      if (
        key !== 'file' ||
        !info.filename ||
        info.filename.length > 255 ||
        /[\x00-\x1f/\\:]/.test(info.filename)
      )
        throw new ApiError('文件名无效')
      fileName = info.filename
      const limit = sizeLimit(fileName)
      path = join(dir, 'source' + extname(fileName).toLowerCase())
      let received = 0
      input.on('data', (chunk: Buffer) => {
        received += chunk.length
        if (received > limit) input.destroy(new ApiError('文件超出大小限制', 413))
      })
      written = pipeline(input, createWriteStream(path, { flags: 'wx' })).catch((e) => {
        error = e
        parser.destroy(e)
      })
    } catch (e) {
      error = e
      input.resume()
    }
  })
  try {
    await pipeline(Readable.fromWeb(request.body as import('node:stream/web').ReadableStream), parser)
  } catch (e) {
    error ??= e
  }
  await written
  if (error) throw error instanceof ApiError ? error : new ApiError('文件上传中断')
  if (!path || !(await stat(path)).size) throw new ApiError('文件为空')
  let fields: unknown
  try {
    fields = JSON.parse(options)
  } catch {
    throw new ApiError('缺少入库选项')
  }
  const input = importSchema.parse(fields)
  if (input.archiveEntries && extname(fileName).toLowerCase() !== '.zip')
    throw new ApiError('只有 ZIP 上传支持逐项配置')
  if (input.target === 'entities' && !mediaKind(fileName) && extname(fileName).toLowerCase() !== '.zip')
    throw new ApiError('资产只支持图片、视频或包含这些文件的 ZIP')
  return { input, fileName, path }
}
