import { extname } from 'node:path'
import { readFile, open } from 'node:fs/promises'
import yauzl from 'yauzl'
import { ApiError } from '../http'

async function docxText(file: string) {
  const zip = await new Promise<yauzl.ZipFile>((resolve, reject) =>
    yauzl.open(file, { lazyEntries: true }, (e, z) => (e ? reject(e) : resolve(z!))),
  )
  return new Promise<string>((resolve, reject) => {
    zip.on('error', reject)
    zip.on('end', () => reject(new ApiError('DOCX 缺少正文')))
    zip.on('entry', (entry: yauzl.Entry) => {
      if (entry.fileName !== 'word/document.xml') {
        zip.readEntry()
        return
      }
      if (entry.uncompressedSize > 20 * 1024 * 1024) {
        zip.close()
        reject(new ApiError('DOCX 正文过大'))
        return
      }
      zip.openReadStream(entry, (error, stream) => {
        if (error || !stream) {
          zip.close()
          reject(new ApiError('无法打开 DOCX'))
          return
        }
        const data: Buffer[] = []
        stream.on('data', (c: Buffer) => data.push(c))
        stream.on('error', (e) => {
          zip.close()
          reject(e)
        })
        stream.on('end', () => {
          zip.close()
          resolve(
            Buffer.concat(data)
              .toString('utf8')
              .replace(/<\/w:p>/g, '\n')
              .replace(/<[^>]+>/g, '')
              .replaceAll('&lt;', '<')
              .replaceAll('&gt;', '>')
              .replaceAll('&amp;', '&'),
          )
        })
      })
    })
    zip.readEntry()
  })
}
export async function documentText(path: string) {
  const ext = extname(path).toLowerCase()
  let text: string
  if (ext === '.pdf') {
    const { extractText } = await import('unpdf')
    const result = await extractText(new Uint8Array(await readFile(path)), { mergePages: true })
    text = result.text
  } else if (ext === '.docx') text = await docxText(path)
  else {
    const file = await open(path, 'r')
    try {
      const buf = Buffer.alloc(80000)
      const { bytesRead } = await file.read(buf, 0, buf.length, 0)
      text = buf.toString('utf8', 0, bytesRead)
    } finally {
      await file.close()
    }
  }
  if (!text.trim() || text.includes('\x00')) throw new ApiError('未提取到文档文字，请提供带文本的文件')
  return text.trim().slice(0, 18000)
}
