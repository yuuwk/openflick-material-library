import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, stat } from 'node:fs/promises'
import { basename, extname, join, resolve, sep, dirname } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { Transform } from 'node:stream'
import { createHash } from 'node:crypto'
import yauzl from 'yauzl'
import { config } from '../config'
import { DOCUMENT_EXTENSIONS, IMAGE_EXTENSIONS, VIDEO_EXTENSIONS } from './contracts'

const exec = promisify(execFile)
export interface Technical {
  durationSec: number
  width: number
  height: number
  fps: number
  container: string
  videoCodec: string
  pixelFormat: string
  hasAudio: boolean
  audioCodec?: string
  sizeBytes: number
  normalization: string
  bitRate?: number
  audioChannels?: number
  audioSampleRate?: number
}
export function archivePath(root: string, name: string): string {
  if (
    !name ||
    name.includes('\\') ||
    /^[a-z]:/i.test(name) ||
    name.startsWith('/') ||
    name
      .split('/')
      .some(
        (p) =>
          p === '..' ||
          p.includes(':') ||
          /[. ]$/.test(p) ||
          /^(?:con|lpt\d|prn|aux|com\d|nul)(\.|$)/i.test(p),
      )
  )
    throw new Error('压缩包包含不安全路径')
  const target = resolve(root, name)
  if (!target.startsWith(`${resolve(root)}${sep}`)) throw new Error('压缩包路径越界')
  return target
}
export function mediaKind(fileName: string): 'image' | 'video' | null {
  const ext = extname(fileName).toLowerCase()
  return IMAGE_EXTENSIONS.has(ext) ? 'image' : VIDEO_EXTENSIONS.has(ext) ? 'video' : null
}
export function mediaContentType(fileName: string): string {
  const ext = extname(fileName).toLowerCase()
  return (
    (
      {
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg',
        '.png': 'image/png',
        '.gif': 'image/gif',
        '.webp': 'image/webp',
        '.bmp': 'image/bmp',
        '.tif': 'image/tiff',
        '.tiff': 'image/tiff',
        '.mov': 'video/quicktime',
        '.mp4': 'video/mp4',
      } as Record<string, string>
    )[ext] ?? 'application/octet-stream'
  )
}
export async function extractZip(
  zipPath: string,
  root: string,
  signal: AbortSignal,
): Promise<Array<{ name: string; path: string; supported: boolean }>> {
  const zip = await new Promise<yauzl.ZipFile>((resolve, reject) =>
    yauzl.open(zipPath, { lazyEntries: true, autoClose: true, decodeStrings: true }, (err, value) =>
      err ? reject(err) : resolve(value!),
    ),
  )
  let expanded = 0,
    files = 0
  const output: Array<{ name: string; path: string; supported: boolean }> = []
  const seen = new Set<string>()
  await new Promise<void>((resolve, reject) => {
    const fail = (e: unknown) => {
      zip.close()
      reject(e)
    }
    zip.on('error', fail)
    zip.on('end', resolve)
    zip.on('entry', (entry: yauzl.Entry) => {
      void (async () => {
        signal.throwIfAborted()
        const path = archivePath(root, entry.fileName)
        if (
          entry.generalPurposeBitFlag & 1 ||
          ((entry.externalFileAttributes >>> 16) & 0o170000) === 0o120000
        )
          throw new Error('不支持加密或含符号链接的压缩包')
        if (entry.fileName.endsWith('/')) {
          zip.readEntry()
          return
        }
        if (
          ++files > 500 ||
          (expanded += entry.uncompressedSize) > 2 * 1024 ** 3 ||
          entry.uncompressedSize > 500 * 1024 ** 2
        )
          throw new Error('压缩包超过 500 个文件、2 GB 总解压大小或 500 MB 单文件限制')
        const identity = path.toLowerCase()
        if (seen.has(identity) || entry.fileName.length > 500) throw new Error('压缩包包含重名或过长路径')
        seen.add(identity)
        const supported =
          Boolean(mediaKind(entry.fileName)) || DOCUMENT_EXTENSIONS.has(extname(entry.fileName).toLowerCase())
        output.push({ name: entry.fileName, path, supported })
        if (supported) {
          await mkdir(dirname(path), { recursive: true })
          const source = await new Promise<NodeJS.ReadableStream>((res, rej) =>
            zip.openReadStream(entry, (err, stream) => (err ? rej(err) : res(stream!))),
          )
          let actual = 0
          const limit = new Transform({
            transform(chunk: Buffer, _encoding, callback) {
              actual += chunk.length
              callback(actual > entry.uncompressedSize ? new Error('压缩包文件大小与声明不符') : null, chunk)
            },
          })
          await pipeline(source, limit, createWriteStream(path, { flags: 'wx' }), { signal })
        }
        zip.readEntry()
      })().catch(fail)
    })
    signal.addEventListener('abort', () => fail(signal.reason), { once: true })
    zip.readEntry()
  })
  return output
}
export async function fileHash(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}
export async function probe(path: string, kind: string, signal: AbortSignal): Promise<Technical> {
  const { stdout } = await exec(
    config.media.ffprobePath,
    [
      '-v',
      'error',
      '-protocol_whitelist',
      'file,pipe',
      '-format_whitelist',
      'mov,matroska,webm,avi,image2,png_pipe,jpeg_pipe,gif,webp_pipe,bmp_pipe,tiff_pipe',
      '-show_format',
      '-show_streams',
      '-print_format',
      'json',
      path,
    ],
    { timeout: 30000, windowsHide: true, signal },
  )
  const data = JSON.parse(stdout) as {
    format?: { duration?: string; format_name?: string; bit_rate?: string }
    streams?: Array<{
      codec_type?: string
      codec_name?: string
      pix_fmt?: string
      width?: number
      height?: number
      avg_frame_rate?: string
      duration?: string
      channels?: number
      sample_rate?: string
    }>
  }
  const video = data.streams?.find((v) => v.codec_type === 'video'),
    audio = data.streams?.find((v) => v.codec_type === 'audio')
  if (
    !video?.width ||
    !video.height ||
    video.width < 1 ||
    video.height < 1 ||
    video.width * video.height > 100_000_000
  )
    throw new Error('图片/视频流无效或尺寸过大')
  const [n, d = '1'] = (video.avg_frame_rate ?? '0').split('/')
  const duration = Number(data.format?.duration ?? video.duration ?? 0)
  const fps = Number(n) / Number(d)
  return {
    durationSec: kind === 'image' ? 0 : Number.isFinite(duration) ? duration : 0,
    fps: kind === 'image' || !Number.isFinite(fps) ? 0 : fps,
    width: video.width,
    height: video.height,
    container: data.format?.format_name ?? '',
    videoCodec: video.codec_name ?? '',
    pixelFormat: video.pix_fmt ?? '',
    hasAudio: kind === 'video' && Boolean(audio),
    ...(kind === 'video' && audio?.codec_name ? { audioCodec: audio.codec_name } : {}),
    ...(Number.isFinite(Number(data.format?.bit_rate)) && Number(data.format?.bit_rate) > 0
      ? { bitRate: Number(data.format?.bit_rate) }
      : {}),
    ...(kind === 'video' && audio?.channels ? { audioChannels: audio.channels } : {}),
    ...(kind === 'video' && audio?.sample_rate && Number(audio.sample_rate) > 0
      ? { audioSampleRate: Number(audio.sample_rate) }
      : {}),
    sizeBytes: (await stat(path)).size,
    normalization: 'passthrough',
  }
}
export async function normalizeAndFrames(
  source: string,
  kind: 'image' | 'video',
  directory: string,
  signal: AbortSignal,
) {
  let technical = await probe(source, kind, signal)
  let file = source
  if (kind === 'video' && extname(source).toLowerCase() !== '.mov') {
    const copy = technical.videoCodec === 'h264' && (!technical.hasAudio || technical.audioCodec === 'aac')
    if (!(extname(source).toLowerCase() === '.mp4' && copy)) {
      file = join(directory, 'normalized.mp4')
      await exec(
        config.media.ffmpegPath,
        [
          '-hide_banner',
          '-loglevel',
          'error',
          '-y',
          '-protocol_whitelist',
          'file,pipe',
          '-i',
          source,
          '-map',
          '0:v:0',
          '-map',
          '0:a:0?',
          ...(copy
            ? ['-c', 'copy']
            : [
                '-c:v',
                'libx264',
                '-preset',
                'fast',
                '-crf',
                '18',
                '-pix_fmt',
                'yuv420p',
                '-c:a',
                'aac',
                '-b:a',
                '192k',
              ]),
          '-movflags',
          '+faststart',
          file,
        ],
        { timeout: 1800000, windowsHide: true, signal },
      )
      technical = { ...(await probe(file, kind, signal)), normalization: copy ? 'remuxed' : 'transcoded' }
    } else technical.normalization = 'copied'
  }
  const times =
    kind === 'image'
      ? [0]
      : [
          ...new Set(
            [0.15, 0.5, 0.85].map((p) =>
              Math.max(0, Math.min(technical.durationSec * p, technical.durationSec - 0.05)),
            ),
          ),
        ]
  const frames: string[] = []
  for (let index = 0; index < times.length; index++) {
    const frame = join(directory, `frame-${index + 1}.jpg`)
    await exec(
      config.media.ffmpegPath,
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-y',
        ...(kind === 'video' ? ['-ss', String(times[index])] : []),
        '-protocol_whitelist',
        'file,pipe',
        '-i',
        file,
        '-frames:v',
        '1',
        '-vf',
        'scale=960:-2:force_original_aspect_ratio=decrease',
        '-q:v',
        '2',
        frame,
      ],
      { timeout: 60000, windowsHide: true, signal },
    )
    frames.push(frame)
  }
  return { file, frames, technical, fileName: `${basename(source, extname(source))}${extname(file)}` }
}
