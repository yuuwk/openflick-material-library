import type { Item } from './library'

export type DirectDownloadItem = Pick<Item, 'id' | 'fileUrl' | 'fileName'>
export type BatchDownloadOptions = {
  intervalMs?: number
  signal?: AbortSignal
  onProgress?: (completed: number, total: number) => void
}

function waitForNext(intervalMs: number, signal?: AbortSignal) {
  if (signal?.aborted) return Promise.resolve(false)
  if (!intervalMs) return Promise.resolve(true)
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(true), intervalMs)
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        resolve(false)
      },
      { once: true },
    )
  })
}

export async function runBatchDownload<T extends DirectDownloadItem>(
  items: T[],
  url: (item: T) => string,
  trigger: (url: string, fileName: string, item: T) => void,
  options: BatchDownloadOptions = {},
) {
  const files = items.filter((item) => !!item.fileUrl)
  let started = 0,
    failed = 0,
    completed = 0,
    cancelled = false
  for (const [index, item] of files.entries()) {
    if (options.signal?.aborted) {
      cancelled = true
      break
    }
    try {
      trigger(url(item), item.fileName, item)
      started++
    } catch {
      failed++
    }
    completed++
    options.onProgress?.(completed, files.length)
    if (index < files.length - 1 && !(await waitForNext(options.intervalMs ?? 250, options.signal))) {
      cancelled = true
      break
    }
  }
  return { started, failed, skipped: items.length - files.length, cancelled }
}
