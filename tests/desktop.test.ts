import test from 'node:test'
import assert from 'node:assert/strict'
import { config } from '../src/lib/config'
import { db } from '../src/lib/db'
import { GET, POST, PATCH, PUT, DELETE } from '../src/app/api/[...path]/route'

const origin = 'https://example.test'
const serviceSecret = 'fixture-'.repeat(5)
const member = { userId: 'member', username: '成员', isAdmin: false, boundClientId: 'client' }
const admin = { ...member, userId: 'admin', isAdmin: true }
const drama = '125942981793550336'

async function call(
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  path: string,
  headers: Record<string, string>,
  data?: object,
) {
  const request = new Request(origin + '/material-library/api/' + path, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(data),
  })
  return { GET, POST, PATCH, PUT, DELETE }[method](request, {
    params: Promise.resolve({ path: path.split('/') }),
  })
}

test('桌面 Token 与网页会话共用现有权限，凭证隔离，越权和失效均拒绝', async (t) => {
  const saved = config.openflick
  config.openflick = { ...saved, baseUrl: origin, internalBaseUrl: origin, serviceSecret }
  t.after(() => {
    config.openflick = saved
  })
  let calls = 0
  let permitted = true
  t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
    calls++
    const h = new Headers(init.headers)
    assert.equal(h.get('x-material-service-secret'), serviceSecret)
    assert.equal(init.redirect, 'error')
    if (h.has('authorization')) {
      assert.equal(h.has('cookie'), false)
      if (h.get('authorization') === 'Bearer expired') return Response.json({}, { status: 401 })
      if (h.get('authorization') === 'Bearer member') return Response.json(member)
      assert.equal(h.get('authorization'), 'Bearer admin')
    } else {
      assert.equal(h.get('cookie'), 'auth-token=web')
    }
    return Response.json(
      url.searchParams.has('directory') ? { users: [{ id: 'member', username: '成员' }] } : admin,
    )
  })
  // Prisma 的模型方法通过 Proxy 动态提供，直接替换并在测试结束后恢复。
  const savedProjects = db.libraryDrama
  const savedPermissions = db.libraryDramaPermission
  const savedTransaction = db.$transaction
  const changes: unknown[] = []
  const tx = {
    $queryRaw: async () => [],
    libraryEntity: { update: async (args: unknown) => changes.push(args) },
    libraryDramaPermission: {
      deleteMany: async () => {
        permitted = false
      },
      createMany: async ({ data }: { data: { userId: string }[] }) => {
        permitted = data.some((row) => row.userId === member.userId)
      },
    },
  }
  t.after(() => {
    Object.assign(db, {
      libraryDrama: savedProjects,
      libraryDramaPermission: savedPermissions,
      $transaction: savedTransaction,
    })
  })
  Object.assign(db, {
    $transaction: async (run: (client: typeof tx) => Promise<unknown>) => run(tx),
    libraryDramaPermission: {
      findFirst: async () => (permitted ? { dramaId: BigInt(drama) } : null),
      findMany: async () => [{ userId: 'member' }],
    },
    libraryDrama: {
      findFirst: async ({ where }: { where: { id: bigint; permissions?: unknown } }) => {
        if (where.permissions) assert.deepEqual(where.permissions, { some: { userId: member.userId } })
        return where.id === BigInt(drama) ? { id: where.id } : null
      },
      findUniqueOrThrow: async () => ({ id: BigInt(drama), name: '测试' }),
    },
  })
  const cookie = { cookie: 'auth-token=web; unrelated=private' }
  const desktop = { authorization: 'Bearer member', ...cookie }
  const project = 'dramas/' + drama
  assert.equal((await call('POST', 'dramas', cookie, {})).status, 403)
  assert.equal((await call('GET', 'access', { ...cookie, authorization: 'Basic wrong' })).status, 401)
  assert.equal(calls, 0)
  assert.equal((await call('GET', 'access', { ...cookie, authorization: 'Bearer expired' })).status, 401)
  assert.equal((await (await call('GET', 'access', desktop)).json()).isAdmin, false)
  assert.equal((await call('POST', 'dramas', desktop, {})).status, 403)
  for (const method of ['PATCH', 'DELETE'] as const)
    assert.equal((await call(method, project, desktop, {})).status, 403)
  assert.equal((await call('PUT', project + '/users', desktop, { userIds: [] })).status, 403)
  assert.equal((await call('GET', 'dramas/3/materials', desktop)).status, 403)
  assert.equal((await call('POST', 'materials/search', desktop, { dramaId: '3', query: '测试' })).status, 403)
  assert.equal((await (await call('GET', project, desktop)).json()).id, drama)
  assert.equal((await call('POST', 'dramas', { ...cookie, origin }, {})).status, 400)
  const staff = { authorization: 'Bearer admin' }
  assert.equal((await call('POST', 'dramas', staff, {})).status, 400)
  assert.deepEqual(await (await call('GET', project + '/users', staff)).json(), {
    users: [{ id: 'member', username: '成员' }],
    userIds: ['member'],
  })
  const asset = project + '/entities/2'
  const edit = { name: '场景参考' }
  assert.equal((await call('PATCH', asset, desktop, edit)).status, 200)
  assert.deepEqual(changes, [{ where: { id: 2n, dramaId: BigInt(drama) }, data: edit }])
  assert.equal((await call('PUT', project + '/users', staff, { userIds: [] })).status, 200)
  assert.equal((await call('PATCH', asset, desktop, edit)).status, 403)
  assert.equal(changes.length, 1)
  assert.equal((await call('GET', project, desktop)).status, 403)
  assert.equal((await call('GET', project, staff)).status, 200)
  assert.equal(
    (await call('PUT', project + '/users', { ...cookie, origin }, { userIds: ['member'] })).status,
    200,
  )
  assert.equal((await call('GET', project, desktop)).status, 200)
})
