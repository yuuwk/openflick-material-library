import { OpenAPIRegistry, OpenApiGeneratorV31, extendZodWithOpenApi } from '@asteasolutions/zod-to-openapi'
import { z } from 'zod'
import { operations } from './routes'
import { importSchema } from '../material-library/contracts'
import { ApiError, json, missing } from '../http'

extendZodWithOpenApi(z)
const errors = {
  400: '请检查参数和业务条件',
  401: '未登录或会话失效',
  403: '缺少项目、管理员、客户端绑定权限或来源错误',
  404: '记录不存在',
  409: '状态冲突，请重新核对',
  413: '请求过大',
  415: '不支持的媒体类型',
  502: '上游服务异常',
  503: '服务暂不可用',
}
const problem = z
  .object({
    error: z.string().describe('错误原因和处理提示'),
    detail: z.unknown().optional().describe('补充信息，例如关联冲突的受影响资产列表'),
  })
  .openapi('ApiError')
const optionsMeta = {
  description: 'ImportOptions 的 JSON 字符串。客户端工具直接把对象传给 body。',
  example: '{"target":"entities","type":"scene","tags":["街景"]}',
  contentMediaType: 'application/json',
  contentSchema: { $ref: '#/components/schemas/ImportOptions' },
}
const upload = z.object({
  file: z.string().openapi({
    format: 'binary',
    description: '单个文件。资产支持图片、视频。物料另支持 PDF、DOCX、TXT、Markdown 和 ZIP。',
  }),
  options: z.string().openapi(optionsMeta),
})
const index = operations.map(({ operationId, method, path, tag, summary }) => ({
  operationId,
  method: method.toUpperCase(),
  path,
  tag,
  summary,
}))

const pathValues: Record<string, string> = {
  dramaId: '125942981793550336',
  materialId: '125942981793550337',
  entityId: '125942981793550339',
  historyId: '125942981793550340',
  jobId: '125942981793550341',
}
const pathLabels: Record<string, string> = {
  dramaId: '授权项目',
  materialId: '项目内物料',
  entityId: '项目内资产',
  historyId: '本人的搜索记录',
  jobId: '入库或处理任务',
}
const redirectResponse = {
  description: '跳转至原件',
  headers: { Location: { description: '短期签名地址', schema: { type: 'string' as const, format: 'uri' } } },
}
const binary = { schema: { type: 'string' as const, format: 'binary' } }
export function toolExamples(op: (typeof operations)[number]) {
  const method = op.method.toUpperCase()
  const path = op.path.replace(/\{(\w+)\}/g, (_, name: string) => pathValues[name])
  const examples: Record<string, unknown>[] = [
    {
      method,
      path,
      ...(op.queryExample ? { query: op.queryExample } : {}),
      ...(op.example ? { body: op.example } : {}),
      ...(op.status === 302 ? { downloadPath: 'shared/01-search/上海街景.jpg' } : {}),
    },
  ]
  if (op.multipart)
    examples.push({
      method,
      path,
      uploadPath: 'shared/01-search/上海街景.jpg',
      body: JSON.parse(optionsMeta.example),
    })
  if (op.operationId === 'listProjectJobs') examples.push({ method, path, query: { watch: '1' } })
  if (op.operationId === 'downloadSearch')
    examples.push({
      method,
      path,
      query: { kind: 'image', url: 'https://example.org/scene.jpg', name: '上海街景' },
    })
  return examples
}

export function generateDocument(operationId?: string) {
  const selected = operationId ? operations.filter((op) => op.operationId === operationId) : operations
  if (!selected.length) return missing()
  const registry = new OpenAPIRegistry()
  registry.registerComponent('securitySchemes', 'webSession', {
    type: 'apiKey',
    in: 'cookie',
    name: 'auth-token',
    description: '由浏览器自动携带主站登录 Cookie，无需手动输入。',
  })
  registry.registerComponent('securitySchemes', 'desktop', {
    type: 'http',
    scheme: 'bearer',
    description: '由 OpenFlick 客户端自动附加。',
  })
  if (selected.some((op) => op.multipart)) registry.register('ImportOptions', importSchema)
  const failures = Object.fromEntries(
    Object.entries(errors).map(([code, description]) => [
      code,
      { description, content: { 'application/json': { schema: problem } } },
    ]),
  )
  for (const op of selected) {
    const status = op.status ?? 200
    const mediaDownload = op.operationId === 'downloadSearch'
    const samples = toolExamples(op)
      .map((value) => '\n\n```json\n' + JSON.stringify(value, null, 2) + '\n```')
      .join('')
    const pathParams = Object.keys(op.params.shape).map((name) => [
      name,
      op.params.shape[name].describe(pathLabels[name] + ' ID，按十进制字符串传入').openapi({
        example: pathValues[name],
      }),
    ])
    const query = op.query
    const queryParams =
      query &&
      Object.entries(query.shape as z.ZodRawShape).map(([name, field]) => [
        name,
        op.queryExample?.[name] !== undefined ? field.openapi({ example: op.queryExample[name] }) : field,
      ])
    registry.registerPath({
      method: op.method,
      path: op.path,
      operationId: op.operationId,
      tags: [op.tag],
      summary: op.summary,
      description:
        op.description +
        (mediaDownload
          ? '\n\n**浏览器 HTTP 请求示例**（请替换示例参数）'
          : '\n\n**客户端工具调用示例**（请替换示例 ID 和文件名）') +
        samples,
      request: {
        params: z.object(Object.fromEntries(pathParams)),
        query: queryParams ? z.object(Object.fromEntries(queryParams)) : undefined,
        body: op.body
          ? {
              required: true,
              content: {
                'application/json': { schema: op.body, example: op.example },
                ...(op.multipart ? { 'multipart/form-data': { schema: upload } } : {}),
              },
            }
          : undefined,
      },
      responses: {
        [status]:
          status === 302
            ? redirectResponse
            : mediaDownload
              ? {
                  description: '直链下载的图片或视频文件流',
                  content: { 'image/*': binary, 'video/*': binary, 'application/octet-stream': binary },
                }
              : {
                  description: status === 202 ? '已排队，尚未完成' : status === 201 ? '已创建' : '成功',
                  content: { 'application/json': { schema: op.output } },
                },
        ...(mediaDownload ? { 302: redirectResponse } : {}),
        ...failures,
      },
    })
  }
  return new OpenApiGeneratorV31(registry.definitions).generateDocument({
    openapi: '3.1.0',
    info: {
      title: 'OpenFlick 物料库 API',
      version: '1.0.0',
      description:
        '浏览器复用主站登录。客户端自动鉴权，工具 path 相对于下方服务地址。除身份查询外，需要项目访问权限。雪花 ID 始终按字符串传输。在线调试会操作当前环境的真实数据。',
    },
    servers: [{ url: '/material-library/api' }],
    security: [{ webSession: [] }, { desktop: [] }],
  })
}
let full: ReturnType<typeof generateDocument> | undefined
export function openapi(request: Request) {
  const q = new URL(request.url).searchParams
  const operationId = q.get('operationId')
  if (q.has('view')) {
    if (q.get('view') !== 'index' || operationId !== null)
      throw new ApiError('请选择 view=index 或 operationId')
    return json({ operations: index })
  }
  if (operationId !== null) {
    if (!operationId) throw new ApiError('缺少 operationId')
    return json(generateDocument(operationId))
  }
  return json((full ??= generateDocument()))
}
