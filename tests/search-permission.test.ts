import test from 'node:test'
import assert from 'node:assert/strict'
import { db } from '../src/lib/db'
import { search } from '../src/lib/search'

const owner = {
  userId: 'user-1',
  username: '普通用户',
  isAdmin: false,
  boundClientId: null,
} as Parameters<typeof search>[1]
const request = new Request('https://example.org/material-library/api/search/download-status?jobId=123')
const job = { dramaId: 1n, status: 'completed', error: null, ossKey: 'material-center/downloads/123.mp4' }
function replaceMethod<T extends object>(object: T, key: keyof T, value: unknown) {
  const original = Object.getOwnPropertyDescriptor(object, key)
  Object.defineProperty(object, key, { configurable: true, writable: true, ...original, value })
  return () => {
    if (original) Object.defineProperty(object, key, original)
    else Reflect.deleteProperty(object, key)
  }
}

test('项目权限撤销后不能查询旧下载任务状态', async (t) => {
  const restoreJob = replaceMethod(db.materialJob, 'findFirst', async () => job)
  const restoreDrama = replaceMethod(db.libraryDrama, 'findFirst', async () => null)
  t.after(() => {
    restoreJob()
    restoreDrama()
  })
  await assert.rejects(search(request, owner, 'download-status'), /项目不存在或未获得该项目权限/)
})

test('仍拥有项目权限时可以查询旧下载任务状态', async (t) => {
  const restoreJob = replaceMethod(db.materialJob, 'findFirst', async () => job)
  const restoreDrama = replaceMethod(db.libraryDrama, 'findFirst', async () => ({ id: 1n }))
  t.after(() => {
    restoreJob()
    restoreDrama()
  })
  const response = await search(request, owner, 'download-status')
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { status: 'completed', error: null, ready: true })
})
