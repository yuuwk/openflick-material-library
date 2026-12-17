export const IMAGE_EXTENSIONS = new Set(['.bmp', '.gif', '.jpeg', '.jpg', '.png', '.tif', '.tiff', '.webp'])
export const VIDEO_EXTENSIONS = new Set(['.avi', '.m4v', '.mkv', '.mov', '.mp4', '.ogg', '.ogv', '.webm'])
export const DOCUMENT_EXTENSIONS = new Set(['.pdf', '.txt', '.md', '.docx'])

export function extensionOf(path: string): string {
  const name = path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1)
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot).toLowerCase() : ''
}

export function isMediaFile(path: string): boolean {
  const extension = extensionOf(path)
  return IMAGE_EXTENSIONS.has(extension) || VIDEO_EXTENSIONS.has(extension)
}

export function isUploadableFile(path: string): boolean {
  return isMediaFile(path) || DOCUMENT_EXTENSIONS.has(extensionOf(path))
}

export function isSafeArchiveEntryName(name: string): boolean {
  if (!name || name.includes('\\') || /^[a-z]:/i.test(name) || name.startsWith('/')) return false
  return !name
    .split('/')
    .some(
      (part) =>
        part === '..' ||
        part.includes(':') ||
        /[. ]$/.test(part) ||
        /^(?:con|lpt\d|prn|aux|com\d|nul)(\.|$)/i.test(part),
    )
}
