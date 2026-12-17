import test from 'node:test'
import assert from 'node:assert/strict'
import { runBatchDownload } from '../src/components/batch-download'

const rows = [
  { id: '1', fileUrl: 'https://signed/1', fileName: '一.mp4' },
  { id: '2', fileUrl: null, fileName: '链接资料' },
  { id: '3', fileUrl: 'https://signed/3', fileName: '三.pdf' },
  { id: '4', fileUrl: 'https://signed/4', fileName: '四.jpg' },
]

test('批量下载按顺序逐个触发，跳过无文件素材并在单项失败后继续', async () => {
  const calls: [string, string][] = []
  const result = await runBatchDownload(
    rows,
    (item) => '/download/' + item.id,
    (url, fileName, item) => {
      if (item.id === '4') throw new Error('浏览器拒绝')
      calls.push([url, fileName])
    },
    { intervalMs: 0 },
  )
  assert.deepEqual(calls, [
    ['/download/1', '一.mp4'],
    ['/download/3', '三.pdf'],
  ])
  assert.deepEqual(result, { started: 2, failed: 1, skipped: 1, cancelled: false })
})

test('选中项都没有文件时不触发下载', async () => {
  const result = await runBatchDownload(
    [{ id: '2', fileUrl: null, fileName: '链接资料' }],
    () => {
      throw new Error('不应生成下载地址')
    },
    () => {
      throw new Error('不应触发下载')
    },
    { intervalMs: 0 },
  )
  assert.deepEqual(result, { started: 0, failed: 0, skipped: 1, cancelled: false })
})

test('取消批量下载后不再触发后续文件', async () => {
  const controller = new AbortController()
  const calls: string[] = []
  const result = await runBatchDownload(
    rows,
    (item) => '/download/' + item.id,
    (url) => calls.push(url),
    {
      intervalMs: 0,
      signal: controller.signal,
      onProgress: () => controller.abort(),
    },
  )
  assert.deepEqual(calls, ['/download/1'])
  assert.equal(result.cancelled, true)
})
