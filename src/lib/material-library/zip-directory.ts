import { isSafeArchiveEntryName, isUploadableFile } from './upload-rules'

export type ZipDirectoryEntry = { path: string; sizeBytes: number }

const EOCD_SIGNATURE = 0x06054b50
const ZIP64_EOCD_SIGNATURE = 0x06064b50
const ZIP64_LOCATOR_SIGNATURE = 0x07064b50
const CENTRAL_HEADER_SIGNATURE = 0x02014b50
const EOCD_SIZE = 22
const ZIP64_EOCD_SIZE = 56
const ZIP64_LOCATOR_SIZE = 20
const CENTRAL_HEADER_SIZE = 46
const MAX_ENTRIES = 500
const MAX_TOTAL_SIZE = 2 * 1024 ** 3
const MAX_ENTRY_SIZE = 500 * 1024 ** 2
const MAX_FILE_NAME_LENGTH = 500
const MAX_CENTRAL_DIRECTORY_SIZE = 4 * 1024 ** 2
const MAX_EOCD_SEARCH_SIZE = EOCD_SIZE + 0xffff

function malformed(): never {
  throw new Error('压缩包格式不正确或文件已损坏')
}

function checkRange(fileSize: number, offset: number, size: number): void {
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(size) || offset < 0 || size < 0) malformed()
  if (offset > fileSize || size > fileSize - offset) malformed()
}

function uint64(view: DataView, offset: number): number {
  const value = view.getBigUint64(offset, true)
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) malformed()
  return Number(value)
}

async function readView(file: Blob, offset: number, size: number): Promise<DataView> {
  checkRange(file.size, offset, size)
  const buffer = await file.slice(offset, offset + size).arrayBuffer()
  if (buffer.byteLength !== size) malformed()
  return new DataView(buffer)
}

function findEndOfCentralDirectory(tail: DataView): number {
  for (let offset = tail.byteLength - EOCD_SIZE; offset >= 0; offset--) {
    if (tail.getUint32(offset, true) !== EOCD_SIGNATURE) continue
    const commentLength = tail.getUint16(offset + 20, true)
    if (offset + EOCD_SIZE + commentLength === tail.byteLength) return offset
  }
  malformed()
}

function zip64UncompressedSize(view: DataView, start: number, end: number, fallback: number): number {
  if (fallback !== 0xffffffff) return fallback
  let offset = start
  while (offset + 4 <= end) {
    const type = view.getUint16(offset, true)
    const size = view.getUint16(offset + 2, true)
    const dataStart = offset + 4
    const dataEnd = dataStart + size
    if (dataEnd > end) malformed()
    if (type === 0x0001) {
      if (size < 8) malformed()
      return uint64(view, dataStart)
    }
    offset = dataEnd
  }
  malformed()
}

export async function readZipDirectory(file: Blob): Promise<ZipDirectoryEntry[]> {
  if (file.size < EOCD_SIZE) malformed()

  const tailOffset = Math.max(0, file.size - MAX_EOCD_SEARCH_SIZE)
  const tail = await readView(file, tailOffset, file.size - tailOffset)
  const eocdInTail = findEndOfCentralDirectory(tail)
  const eocdOffset = tailOffset + eocdInTail

  const diskNumber = tail.getUint16(eocdInTail + 4, true)
  const centralDirectoryDisk = tail.getUint16(eocdInTail + 6, true)
  const entriesOnDisk16 = tail.getUint16(eocdInTail + 8, true)
  const totalEntries16 = tail.getUint16(eocdInTail + 10, true)
  const centralSize32 = tail.getUint32(eocdInTail + 12, true)
  const centralOffset32 = tail.getUint32(eocdInTail + 16, true)
  if (diskNumber !== 0 || centralDirectoryDisk !== 0) throw new Error('暂不支持分卷压缩包')

  const needsZip64 =
    entriesOnDisk16 === 0xffff ||
    totalEntries16 === 0xffff ||
    centralSize32 === 0xffffffff ||
    centralOffset32 === 0xffffffff

  let totalEntries = totalEntries16
  let entriesOnDisk = entriesOnDisk16
  let centralSize = centralSize32
  let centralOffset = centralOffset32
  let metadataOffset = eocdOffset

  if (needsZip64) {
    const locatorOffset = eocdOffset - ZIP64_LOCATOR_SIZE
    if (locatorOffset < 0) malformed()
    const locator = await readView(file, locatorOffset, ZIP64_LOCATOR_SIZE)
    if (locator.getUint32(0, true) !== ZIP64_LOCATOR_SIGNATURE) malformed()
    if (locator.getUint32(4, true) !== 0 || locator.getUint32(16, true) !== 1) {
      throw new Error('暂不支持分卷压缩包')
    }

    const zip64Offset = uint64(locator, 8)
    checkRange(file.size, zip64Offset, ZIP64_EOCD_SIZE)
    if (zip64Offset + ZIP64_EOCD_SIZE > locatorOffset) malformed()
    const zip64 = await readView(file, zip64Offset, ZIP64_EOCD_SIZE)
    if (zip64.getUint32(0, true) !== ZIP64_EOCD_SIGNATURE) malformed()
    const recordSize = uint64(zip64, 4)
    if (recordSize < 44 || zip64Offset > file.size - 12 || recordSize > file.size - zip64Offset - 12) {
      malformed()
    }
    if (zip64Offset + 12 + recordSize > locatorOffset) malformed()
    if (zip64.getUint32(16, true) !== 0 || zip64.getUint32(20, true) !== 0) {
      throw new Error('暂不支持分卷压缩包')
    }

    const zip64EntriesOnDisk = uint64(zip64, 24)
    const zip64TotalEntries = uint64(zip64, 32)
    const zip64CentralSize = uint64(zip64, 40)
    const zip64CentralOffset = uint64(zip64, 48)
    if (entriesOnDisk16 === 0xffff) entriesOnDisk = zip64EntriesOnDisk
    if (totalEntries16 === 0xffff) totalEntries = zip64TotalEntries
    if (centralSize32 === 0xffffffff) centralSize = zip64CentralSize
    if (centralOffset32 === 0xffffffff) centralOffset = zip64CentralOffset
    metadataOffset = zip64Offset
  }

  if (entriesOnDisk !== totalEntries) throw new Error('暂不支持分卷压缩包')
  if (totalEntries > MAX_ENTRIES) throw new Error('压缩包文件数量不能超过 500 个')
  if (centralSize > MAX_CENTRAL_DIRECTORY_SIZE) throw new Error('压缩包目录过大或文件已损坏')
  checkRange(file.size, centralOffset, centralSize)
  if (centralOffset + centralSize > metadataOffset) malformed()
  if (totalEntries === 0) return []

  const central = await readView(file, centralOffset, centralSize)
  const bytes = new Uint8Array(central.buffer)
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const entries: ZipDirectoryEntry[] = []
  const seen = new Set<string>()
  let offset = 0
  let totalSize = 0

  for (let index = 0; index < totalEntries; index++) {
    if (offset > central.byteLength - CENTRAL_HEADER_SIZE) malformed()
    if (central.getUint32(offset, true) !== CENTRAL_HEADER_SIGNATURE) malformed()

    const flags = central.getUint16(offset + 8, true)
    const uncompressedSize32 = central.getUint32(offset + 24, true)
    const fileNameLength = central.getUint16(offset + 28, true)
    const extraLength = central.getUint16(offset + 30, true)
    const commentLength = central.getUint16(offset + 32, true)
    const externalAttributes = central.getUint32(offset + 38, true)
    const nameStart = offset + CENTRAL_HEADER_SIZE
    const extraStart = nameStart + fileNameLength
    const nextOffset = extraStart + extraLength + commentLength
    if (nextOffset > central.byteLength) malformed()

    let fileName: string
    try {
      fileName = decoder.decode(bytes.subarray(nameStart, extraStart))
    } catch {
      throw new Error('压缩包包含无法识别的文件名编码')
    }
    const sizeBytes = zip64UncompressedSize(central, extraStart, extraStart + extraLength, uncompressedSize32)
    const unixFileType = (externalAttributes >>> 16) & 0o170000
    const isDirectory = fileName.endsWith('/') || unixFileType === 0o040000
    const encrypted = (flags & 0x0041) !== 0
    const symlink = unixFileType === 0o120000
    if (!isSafeArchiveEntryName(fileName)) throw new Error('压缩包包含不安全路径')
    if (encrypted || symlink) throw new Error('压缩包不支持加密文件或符号链接')

    if (!isDirectory) {
      if (fileName.length > MAX_FILE_NAME_LENGTH) throw new Error('压缩包内文件路径不能超过 500 个字符')
      if (sizeBytes > MAX_ENTRY_SIZE) throw new Error('压缩包内单个文件不能超过 500 MB')
      totalSize += sizeBytes
      if (totalSize > MAX_TOTAL_SIZE) throw new Error('压缩包解压后的总大小不能超过 2 GB')

      const identity = fileName.toLowerCase()
      if (seen.has(identity)) throw new Error('压缩包包含重名文件（不区分大小写）')
      seen.add(identity)

      if (isUploadableFile(fileName)) entries.push({ path: fileName, sizeBytes })
    }

    offset = nextOffset
  }

  if (offset !== central.byteLength) malformed()
  return entries
}
