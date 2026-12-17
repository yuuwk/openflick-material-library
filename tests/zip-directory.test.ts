import test from 'node:test'
import assert from 'node:assert/strict'
import JSZip from 'jszip'
import { readZipDirectory } from '../src/lib/material-library/zip-directory'
import {
  extensionOf,
  isSafeArchiveEntryName,
  isUploadableFile,
} from '../src/lib/material-library/upload-rules'

function arrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.slice().buffer as ArrayBuffer
}

function blob(...parts: Uint8Array[]): Blob {
  return new Blob(parts.map(arrayBuffer))
}

async function generatedZip(zip: JSZip, comment?: string): Promise<Blob> {
  const bytes = await zip.generateAsync({ type: 'uint8array', ...(comment ? { comment } : {}) })
  return blob(bytes)
}

function endOfCentralDirectory(bytes: Uint8Array): DataView {
  for (let offset = bytes.length - 22; offset >= 0; offset--) {
    const view = new DataView(bytes.buffer, bytes.byteOffset + offset)
    if (view.getUint32(0, true) === 0x06054b50) return view
  }
  throw new Error('测试 ZIP 缺少 EOCD')
}

async function generatedZip64(zip: JSZip): Promise<Blob> {
  const bytes = await zip.generateAsync({ type: 'uint8array' })
  const eocd = endOfCentralDirectory(bytes)
  const eocdOffset = eocd.byteOffset - bytes.byteOffset
  const entries = eocd.getUint16(10, true)
  const centralSize = eocd.getUint32(12, true)
  const centralOffset = eocd.getUint32(16, true)

  const record = new DataView(new ArrayBuffer(56))
  record.setUint32(0, 0x06064b50, true)
  record.setBigUint64(4, 44n, true)
  record.setUint16(12, 45, true)
  record.setUint16(14, 45, true)
  record.setBigUint64(24, BigInt(entries), true)
  record.setBigUint64(32, BigInt(entries), true)
  record.setBigUint64(40, BigInt(centralSize), true)
  record.setBigUint64(48, BigInt(centralOffset), true)

  const locator = new DataView(new ArrayBuffer(20))
  locator.setUint32(0, 0x07064b50, true)
  locator.setBigUint64(8, BigInt(eocdOffset), true)
  locator.setUint32(16, 1, true)

  const patchedEocd = bytes.slice(eocdOffset)
  const patched = new DataView(patchedEocd.buffer)
  patched.setUint16(8, 0xffff, true)
  patched.setUint16(10, 0xffff, true)
  patched.setUint32(12, 0xffffffff, true)
  patched.setUint32(16, 0xffffffff, true)

  return blob(
    bytes.slice(0, eocdOffset),
    new Uint8Array(record.buffer),
    new Uint8Array(locator.buffer),
    patchedEocd,
  )
}

test('读取嵌套相对路径和解压大小，跳过目录与不支持的文件', async () => {
  const zip = new JSZip()
  zip.file('images/poster.JPG', Uint8Array.of(1, 2, 3))
  zip.file('videos/clip.mp4', '12345')
  zip.file('docs/readme.PDF', 'pdf')
  zip.file('ignore.exe', 'not uploadable')
  zip.file('no-extension', 'not uploadable')
  zip.folder('empty-directory')

  assert.deepEqual(await readZipDirectory(await generatedZip(zip)), [
    { path: 'images/poster.JPG', sizeBytes: 3 },
    { path: 'videos/clip.mp4', sizeBytes: 5 },
    { path: 'docs/readme.PDF', sizeBytes: 3 },
  ])
})

test('支持中文文件名、文件注释和压缩包注释', async () => {
  const zip = new JSZip()
  zip.file('场景/海报 图.webp', '图片内容', { comment: '文件备注' })
  zip.file('文档/说明.txt', '你好', { comment: '另一个备注' })

  assert.deepEqual(await readZipDirectory(await generatedZip(zip, '压缩包备注')), [
    { path: '场景/海报 图.webp', sizeBytes: 12 },
    { path: '文档/说明.txt', sizeBytes: 6 },
  ])
})

test('支持 ZIP64 的条目数、目录大小和目录偏移', async () => {
  const zip = new JSZip()
  zip.file('zip64/image.png', Uint8Array.of(1, 2, 3, 4))
  assert.deepEqual(await readZipDirectory(await generatedZip64(zip)), [
    { path: 'zip64/image.png', sizeBytes: 4 },
  ])
})

test('空 ZIP 返回空数组', async () => {
  assert.deepEqual(await readZipDirectory(await generatedZip(new JSZip())), [])
})

test('拒绝非 ZIP 和截断 ZIP', async () => {
  await assert.rejects(readZipDirectory(blob(new TextEncoder().encode('not a zip'))), /压缩包格式不正确/)
  const bytes = await new JSZip().file('image.jpg', 'content').generateAsync({ type: 'uint8array' })
  await assert.rejects(readZipDirectory(blob(bytes.slice(0, -5))), /压缩包格式不正确/)
})

test('提前拒绝不安全路径，与服务端策略一致', async () => {
  const zip = new JSZip()
  zip.file('../escape.jpg', 'unsafe')
  zip.file('safe/ok.jpg', 'safe')
  await assert.rejects(readZipDirectory(await generatedZip(zip)), /不安全路径/)
})

test('拒绝不区分大小写的重名文件', async () => {
  const zip = new JSZip()
  zip.file('Images/Poster.jpg', 'first')
  zip.file('images/poster.JPG', 'second')
  await assert.rejects(readZipDirectory(await generatedZip(zip)), /重名文件/)
})

test('条目数限制检查全部目录项而非仅可上传文件', async () => {
  const zip = new JSZip()
  for (let index = 0; index <= 500; index++) zip.file(`unsupported/${index}.bin`, '')
  await assert.rejects(readZipDirectory(await generatedZip(zip)), /不能超过 500 个/)
})

test('上传扩展名和压缩包路径规则与服务端一致', () => {
  assert.equal(extensionOf('文件夹/海报.JPG'), '.jpg')
  assert.equal(extensionOf('.jpg'), '')
  assert.equal(isUploadableFile('视频/片段.MP4'), true)
  assert.equal(isUploadableFile('脚本.exe'), false)
  for (const name of [
    '',
    '../a.jpg',
    '/a.jpg',
    'C:/a.jpg',
    'a\\b.jpg',
    'a/../b.jpg',
    'a/b: c.jpg',
    'a/b. ',
    'con.jpg',
  ]) {
    assert.equal(isSafeArchiveEntryName(name), false, name)
  }
  assert.equal(isSafeArchiveEntryName('a/正常/b.jpg'), true)
})
