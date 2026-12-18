import assert from 'node:assert/strict'
import test from 'node:test'
import { GET } from '../src/app/api/[...path]/route'
import { GET as docs } from '../src/app/docs/route'
import { GET as asset } from '../src/app/docs/[asset]/route'
import { generateDocument } from '../src/lib/api/openapi'
import { operations } from '../src/lib/api/routes'
import { importSchema } from '../src/lib/material-library/contracts'
import { config } from '../src/lib/config'

const url = 'https://example.test/material-library'
const api = (headers: Record<string, string>, suffix = '') =>
  GET(new Request(url + '/api/openapi' + suffix, { headers }), {
    params: Promise.resolve({ path: ['openapi'] }),
  })

test('OpenAPI 覆盖每条业务路由，单接口文档含完整引用，示例通过业务参数校验', () => {
  const full = generateDocument()
  assert.equal(full.openapi, '3.1.0')
  assert.deepEqual(full.servers, [{ url: '/material-library/api' }])
  assert.ok(operations.length >= 32)
  assert.equal(new Set(operations.map((o) => o.method + o.path)).size, operations.length)
  for (const op of operations) {
    const doc = generateDocument(op.operationId)
    assert.deepEqual(Object.keys(doc.paths!), [op.path])
    const item = doc.paths![op.path]![op.method]!
    assert.equal(item.operationId, op.operationId)
    assert.deepEqual(item, full.paths![op.path]![op.method])
    assert.ok(item.responses?.[op.status ?? 200])
    assert.ok(op.description.trim().length > 0)
    const examples = [...item.description!.matchAll(/```json\n([\s\S]*?)\n```/g)]
    assert.ok(examples.length >= (op.multipart ? 2 : 1), op.operationId)
    for (const [, sample] of examples) {
      const request = JSON.parse(sample)
      assert.equal(request.method, op.method.toUpperCase())
      const parts = request.path.slice(1).split('/')
      assert.equal(parts.length, op.segments.length)
      op.segments.forEach((s, i) => {
        if (s.startsWith('{')) op.params.shape[s.slice(1, -1)].parse(parts[i])
        else assert.equal(parts[i], s)
      })
      if (op.query) op.query.strict().parse(request.query)
      if (request.uploadPath) importSchema.parse(request.body)
      else if (op.body) op.body.parse(request.body)
      if (op.status === 302) assert.ok(request.downloadPath)
    }
    for (const match of JSON.stringify(doc).matchAll(/"\$ref":"#\/components\/schemas\/([^"]+)"/g)) {
      assert.ok(doc.components!.schemas![match[1]], op.operationId + ' missing ' + match[1])
    }
  }
  const paths = JSON.parse(JSON.stringify(full), (key, value) => {
    if (key === 'properties') {
      for (const [field, schema] of Object.entries(value) as [
        string,
        { description?: string; $ref?: string },
      ][]) {
        const ref = schema.$ref?.split('/').pop()
        const target = ref ? full.components?.schemas?.[ref] : schema
        assert.ok(target && 'description' in target && target.description, '字段缺少业务含义 ' + field)
      }
    }
    if (key === 'parameters' && Array.isArray(value))
      for (const param of value) assert.ok(param.description, param.name)
    return value
  }).paths
  const upload = paths['/dramas/{dramaId}/import'].post.requestBody.content
  assert.ok(upload['application/json'])
  assert.equal(upload['multipart/form-data'].schema.properties.file.format, 'binary')
  assert.ok(paths['/dramas/{dramaId}/entities/{entityId}/download'].get.responses['302'].headers.Location)
  assert.ok(paths['/search/latest'].get.responses['200'])
  assert.ok(paths['/search/download'].post.responses['202'])
  assert.ok(paths['/search/download-status'].get.responses['200'])
  assert.ok(paths['/search/download'].get.responses['200'].content['image/*'])
  assert.ok(paths['/search/download'].get.responses['302'].headers.Location)
  const create = paths['/dramas'].post.requestBody.content['application/json'].schema
  assert.equal(create.properties.name.maxLength, 255)
  assert.deepEqual(create.required, ['name'])
  assert.equal(
    paths['/dramas'].get.parameters.find((q: { name: string }) => q.name === 'pageSize').schema.maximum,
    100,
  )
})

test('文档要求主站登录，支持 Cookie 和桌面 Bearer，未授权项目用户只能查看公共接口定义', async (t) => {
  const previous = config.openflick
  const secret = 'test-only-'.repeat(5)
  config.openflick = { ...previous, internalBaseUrl: 'https://private.test', serviceSecret: secret }
  t.after(() => {
    config.openflick = previous
  })
  t.mock.method(globalThis, 'fetch', async (_url: URL, init: RequestInit) => {
    const headers = new Headers(init.headers)
    assert.equal(headers.get('x-material-service-secret'), secret)
    if (headers.get('authorization') === 'Bearer expired') return new Response(null, { status: 401 })
    assert.ok(headers.get('cookie') === 'auth-token=demo' || headers.get('authorization') === 'Bearer demo')
    return Response.json({
      userId: 'test-user-id',
      username: 'test-private-name',
      isAdmin: false,
      boundClientId: null,
    })
  })
  assert.equal((await api({})).status, 401)
  const redirect = await docs(new Request(url + '/docs'))
  assert.equal(redirect.status, 302)
  assert.equal(redirect.headers.get('location'), '/login?returnTo=/material-library')
  const headers = { cookie: 'auth-token=demo' }
  const desktop = { authorization: 'Bearer demo' }
  assert.equal((await api({ ...headers, authorization: 'Bearer expired' })).status, 401)
  const page = await docs(new Request(url + '/docs', { headers }))
  const html = await page.text()
  assert.match(html, /SwaggerUIBundle/)
  assert.match(html, /validatorUrl:null/)
  const file = await asset(new Request(url + '/docs/swagger-ui.css'), {
    params: Promise.resolve({ asset: 'swagger-ui.css' }),
  })
  assert.equal(file.status, 200)
  assert.equal(
    (await asset(new Request(url + '/docs/x'), { params: Promise.resolve({ asset: '.env' }) })).status,
    404,
  )
  const full = await api(headers)
  assert.equal(full.status, 200)
  assert.match(full.headers.get('cache-control')!, /no-store/)
  const text = await full.text()
  for (const privateValue of [
    secret,
    'test-private-name',
    'test-user-id',
    'private.test',
    'auth-token=demo',
    'x-material-service-secret',
  ])
    assert.ok(!text.includes(privateValue))
  const index = await (await api(desktop, '?view=index')).json()
  assert.equal(index.operations.length, operations.length)
  const one = await (await api(desktop, '?operationId=updateAsset')).json()
  assert.deepEqual(Object.keys(one.paths), ['/dramas/{dramaId}/entities/{entityId}'])
  assert.equal((await api(desktop, '?operationId=missing')).status, 404)
  assert.equal((await api(desktop, '?view=index&operationId=access')).status, 400)
})
