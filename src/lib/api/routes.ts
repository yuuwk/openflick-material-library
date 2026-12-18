import { z } from 'zod'
import { canEnter, checkProject, type User } from '../auth'
import { ApiError, json, missing } from '../http'
import {
  idSchema,
  pageQuery,
  materialPatchSchema,
  bulkPatchSchema,
  searchSchema,
} from '../material-library/contracts'
import {
  projects,
  projectSettings,
  project,
  projectMembers,
  deleteConfirmation,
  renameEpisode,
  episodeRename,
} from '../projects'
import { resources, entityPatch, removeInput, processInput } from '../material-library/service'
import { enqueue, listJobs, controlJob, jobStatus, historyImport } from '../material-library/jobs'
import { tags, queryMaterials, materialFilters, entityFilters } from '../material-library/list'
import { search, optimizationInput, searchInput, candidateDownloadInput, downloadInput } from '../search'
import { usage } from './usage'
import * as out from './responses'

type Handler = (request: Request, user: User, parts: string[]) => Promise<Response>
type Options = {
  body?: z.ZodTypeAny
  query?: z.AnyZodObject
  status?: 201 | 202 | 302
  description: string
  queryExample?: Record<string, unknown>
  example?: Record<string, unknown>
  multipart?: boolean
}
function route(
  method: 'get' | 'post' | 'put' | 'patch' | 'delete',
  path: string,
  tag: string,
  summary: string,
  run: Handler,
  output: z.ZodTypeAny,
  options: Options,
) {
  const segments = path.slice(1).split('/')
  const params = z.object(
    Object.fromEntries(segments.filter((s) => s.startsWith('{')).map((s) => [s.slice(1, -1), idSchema])),
  )
  return { method, path, tag, summary, run, output, segments, params, ...options }
}
const projectRoute: Handler = (r, u, p) => projectSettings(r, u, BigInt(p[1]), p[2])
const resource: Handler = (r, _u, p) => resources(r, BigInt(p[1]), p[2] === 'entities', p.slice(3))
const online: Handler = (r, u, p) => search(r, u, p[1])
const job: Handler = (r, u, p) => controlJob(r, u, BigInt(p[1]), p[2])
const jobQuery = pageQuery.extend({
  status: jobStatus
    .default('all')
    .describe(
      '按任务状态筛选，all 全部、queued 排队、running 运行、completed 完成、partialFailed 部分失败、failed 失败、cancelled 取消',
    ),
})
const projectPath = '/dramas/{dramaId}'
const materials = projectPath + '/materials'
const entities = projectPath + '/entities'
const searchExample = { kind: 'image', query: '三十年代上海街景' }
const exampleId = '125942981793550336'
const downloadJobId = idSchema.describe('本人发起的视频下载任务 ID')

// Routing and the generated OpenAPI operations share these method/path pairs and handlers.
const routes = {
  access: route(
    'get',
    '/access',
    '项目与权限',
    '核对登录、绑定与项目访问权限',
    async (_r, u) =>
      json({
        username: u.username,
        isAdmin: u.isAdmin,
        bound: !!u.boundClientId,
        menuVisible: await canEnter(u),
      }),
    out.access,
    {
      description:
        '首先核对当前登录身份。menuVisible 为 false 时请联系管理员授权项目，bound 为 false 时需先在主站绑定客户端才能入库。',
    },
  ),
  listProjects: route('get', '/dramas', '项目与权限', '查询有权访问的项目', projects, out.projects, {
    query: pageQuery.extend({ keyword: z.string().optional().describe('按项目名称包含的文字筛选') }),
    description:
      '管理员可看全部项目，普通账号只看到已授权项目。按名称查找后使用返回的 id，删除前重新核对 _count。',
    queryExample: { keyword: '上海', page: 1, pageSize: 20 },
  }),
  createProject: route('post', '/dramas', '项目与权限', '管理员创建项目', projects, out.project, {
    body: project,
    status: 201,
    description: '仅管理员可创建。名称去除首尾空白后不能重名，重复返回 409。创建后通过成员接口授权。',
    example: { name: '上海街景', remark: '民国街景参考图' },
  }),
  getProject: route('get', projectPath, '项目与权限', '读取项目', projectRoute, out.project, {
    description: '读取指定项目的名称、备注和时间。需具备该项目的访问权限，查看数量请用项目列表。',
  }),
  updateProject: route('patch', projectPath, '项目与权限', '管理员修改项目', projectRoute, out.project, {
    body: project,
    description: '仅管理员可修改。修改备注也需提交当前名称，改名与现有项目重名时返回 409。',
    example: { name: '上海街景', remark: '补充夜景参考' },
  }),
  renameEpisode: route(
    'patch',
    projectPath + '/episode-name',
    '项目与权限',
    '修改单集名称',
    (r, u, p) => renameEpisode(r, u, BigInt(p[1])),
    out.project,
    {
      body: episodeRename,
      description: '仅管理员可修改预设范围内的单集名称，空字符串移除该集名称。',
      example: { episode: 1, name: '重逢' },
    },
  ),
  deleteProject: route(
    'delete',
    projectPath,
    '项目与权限',
    '管理员删除项目',
    projectRoute,
    z.object({ deletedId: idSchema.describe('已删除的项目 ID') }),
    {
      body: deleteConfirmation,
      description:
        '仅管理员可删除。先从项目列表读取名称和最新数量并二次确认。未结束任务或数量变化会返回 409。成功后项目、物料、资产、任务、授权和文件都将清除，操作不可撤销。',
      example: { confirmName: '上海街景', materials: 2, entities: 1 },
    },
  ),
  listMembers: route(
    'get',
    projectPath + '/users',
    '项目与权限',
    '管理员查看用户及项目授权',
    projectRoute,
    out.users,
    {
      description:
        '仅管理员可查。users 是主站用户目录，userIds 是已授权的用户 ID。管理员默认可访问全部项目。',
    },
  ),
  setMembers: route(
    'put',
    projectPath + '/users',
    '项目与权限',
    '管理员全量替换项目授权',
    projectRoute,
    out.permissions,
    {
      body: projectMembers,
      description:
        '仅管理员可修改。提交需要保留的全部用户 ID，遗漏用户会失去权限。请从成员目录取 ID，不要传用户名。',
      example: { userIds: ['user-demo-01', 'user-demo-02'] },
    },
  ),
  listTags: route(
    'get',
    projectPath + '/tags',
    '项目与权限',
    '列出项目物料与资产的全部标签',
    (_r, _u, p) => tags(BigInt(p[1])),
    z.string().array(),
    { description: '将项目内物料与资产的标签合并、去重并排序，可直接用于列表的 tag 筛选。' },
  ),
  listMaterials: route('get', materials, '物料', '筛选项目物料', resource, out.page(out.material), {
    query: pageQuery.merge(materialFilters),
    description:
      '按名称、内容、标签、集数等筛选。列表也包含处理中的记录，processingStatus 为 completed 后可编辑和检索。',
    queryExample: { keyword: '电车', kind: 'image', page: 1, pageSize: 20 },
  }),
  getMaterial: route('get', materials + '/{materialId}', '物料', '读取物料详情', resource, out.material, {
    description: '查看来源、分辨率、AI 摘要与可用片段。处理失败时从入库任务查看原因，文件地址有时效限制。',
  }),
  downloadMaterial: route(
    'get',
    materials + '/{materialId}/download',
    '物料',
    '下载物料原件',
    resource,
    z.null(),
    {
      status: 302,
      description:
        '下载当前项目中的物料原件，链接资料应打开 sourceUrl。HTTP 返回 302，客户端工具使用 downloadPath 保存至工作区，返回 path 和 size。',
    },
  ),
  updateMaterial: route(
    'patch',
    materials + '/{materialId}',
    '物料',
    '修改已完成的物料',
    resource,
    out.updated,
    {
      body: materialPatchSchema,
      description:
        '只修改已完成的物料，至少提交一项。检索内容变化会触发向量更新。视频片段结束时间须晚于开始且不超过时长。',
      example: { tags: ['电车', '街景'], referenceUse: 2, applicableEpisodes: '1,3' },
    },
  ),
  updateMaterials: route(
    'patch',
    materials + '/batch',
    '物料',
    '批量修改已完成的物料',
    resource,
    z.object({ updatedCount: z.number().int().describe('本批成功更新的物料数') }),
    {
      body: bulkPatchSchema,
      description: '同一批只处理本项目已完成的物料。所有 ID 都必须有效，否则整批回滚。至少提供一个修改字段。',
      example: {
        ids: ['125942981793550337', '125942981793550338'],
        changes: { referenceUse: 2, remark: '外景备选' },
      },
    },
  ),
  processMaterial: route(
    'post',
    materials + '/{materialId}/process',
    '物料',
    '重试物料或重建向量',
    resource,
    out.accepted,
    {
      body: processInput,
      status: 202,
      description:
        'retry 重试处理，rebuildVector 使用已有内容重建向量，可能产生费用。已有任务处理同一物料时返回 409。按 jobId 跟踪。',
      example: { operation: 'rebuildVector' },
    },
  ),
  deleteMaterials: route('post', materials + '/batch-delete', '物料', '批量删除物料', resource, out.removed, {
    body: removeInput,
    description:
      '仅删除选中的物料，需二次确认。存在关联时检查 409 的 detail.references，取得解除关联授权后才传 confirmDetach。失败项见 failedIds。',
    example: { ids: ['125942981793550337'], confirmDetach: false },
  }),
  searchMaterials: route(
    'post',
    '/materials/search',
    '物料',
    '在项目内检索已完成且启用的物料',
    queryMaterials,
    out.found,
    {
      body: searchSchema,
      example: { dramaId: exampleId, query: '上海街景', mode: 'keyword' },
      description:
        '仅匹配本项目启用且已完成的物料。keyword 只查文字，vector 使用向量，hybrid 融合两者。后两种需要绑定客户端且可能计费。',
    },
  ),
  listAssets: route('get', entities, '资产', '筛选角色、场景和道具', resource, out.page(out.entity), {
    query: pageQuery.merge(entityFilters),
    description:
      '按角色、场景、道具等类型筛选。关键词匹配名称、文件名、备注和标签。查看关联物料请读取单条详情。',
    queryExample: { type: 'scene', keyword: '上海', page: 1, pageSize: 20 },
  }),
  getAsset: route('get', entities + '/{entityId}', '资产', '读取资产及关联物料', resource, out.detail, {
    description: '按 materialIds 的顺序返回关联物料详情。未关联物料时 materials 为空数组。',
  }),
  downloadAsset: route('get', entities + '/{entityId}/download', '资产', '下载资产原件', resource, z.null(), {
    status: 302,
    description:
      '获取当前项目资产原图或视频。HTTP 返回 302，签名地址短时有效。客户端工具填写工作区内的新 downloadPath，返回 path 和 size。',
  }),
  updateAsset: route('patch', entities + '/{entityId}', '资产', '修改资产或关联物料', resource, out.updated, {
    body: entityPatch,
    description:
      '只提交变更字段。materialIds 完整替换关联顺序，仅接受同项目的物料 ID，传空字符串解除全部关联。',
    example: { materialIds: '125942981793550337,125942981793550338' },
  }),
  deleteAssets: route('post', entities + '/batch-delete', '资产', '批量删除资产', resource, out.removed, {
    body: removeInput,
    description: '先核实资产 ID 并二次确认。删除资产不会删除关联物料。部分失败时只处理 failedIds 中的条目。',
    example: { ids: ['125942981793550339'] },
  }),
  optimizeSearch: route(
    'post',
    '/search/optimize',
    '在线搜索',
    '预览 AI 优化词，不触发联网搜索',
    online,
    z.object({ keyword: z.string().describe('建议的搜索词，用户可修改后提交') }),
    {
      body: optimizationInput,
      example: searchExample,
      description:
        '调用方舟生成优化词，可能计费。此步骤不联网搜材、不写搜索历史。先展示 keyword 让用户决定使用或修改。',
    },
  ),
  searchOnline: route('post', '/search', '在线搜索', '调用 Tavily 并保存本人搜索历史', online, out.results, {
    body: searchInput,
    description:
      '调用 Tavily 并记录当前用户的历史，可能计费。query 为原始需求，keyword 为确认后的搜索词，省略时使用原词。视频结果可能是来源页。',
    example: { kind: 'image', query: '三十年代上海街景', keyword: '1930年代 上海 南京路 电车 老照片' },
  }),
  listSearches: route('get', '/search', '在线搜索', '列出本人历史摘要', online, out.page(out.history), {
    query: pageQuery,
    description:
      '仅返回本人历史记录的摘要，按时间倒序排列。需要候选列表时使用历史 ID 读取详情，不必再次发起计费搜索。',
    queryExample: { page: 1, pageSize: 10 },
  }),
  latestSearch: route(
    'get',
    '/search/latest',
    '在线搜索',
    '读取某类最近一次搜索',
    online,
    z.object({ row: out.results.nullable().describe('本人最近一次搜索及候选结果，无记录时为 null') }),
    {
      query: optimizationInput.pick({ kind: true }),
      queryExample: { kind: 'video' },
      description: '按搜索类型恢复本人最近一次结果，不会重新调用搜索服务。',
    },
  ),
  startSearchDownload: route(
    'post',
    '/search/download',
    '在线搜索',
    '提交视频下载任务',
    online,
    z.object({ jobId: downloadJobId }),
    {
      status: 202,
      body: candidateDownloadInput,
      example: { dramaId: exampleId, historyId: '125942981793550340', index: 0 },
      description: '从本人搜索结果选择视频，需有项目访问权限。仅临时下载，不入库。用返回的 jobId 查询进度。',
    },
  ),
  searchDownloadStatus: route(
    'get',
    '/search/download-status',
    '在线搜索',
    '查询视频下载进度',
    online,
    z.object({
      status: jobStatus.exclude(['all']).describe('下载任务的当前状态'),
      error: z.string().nullable().describe('下载失败原因，无错误时为 null'),
      ready: z.boolean().describe('任务已完成且临时文件仍可下载'),
    }),
    {
      query: z.object({ jobId: downloadJobId }),
      queryExample: { jobId: '125942981793550341' },
      description: '仅查询本人在可访问项目中创建的任务。ready 为 true 时用同一 jobId 获取下载文件。',
    },
  ),
  downloadSearch: route('get', '/search/download', '在线搜索', '下载搜索结果文件', online, z.null(), {
    query: downloadInput.extend({ jobId: downloadJobId }).partial(),
    queryExample: { jobId: '125942981793550341' },
    description:
      '浏览器可传 jobId 跳转到就绪的临时文件，未就绪时返回 409。直链下载请改传 kind 和 url，可选 name，响应为文件流。',
  }),
  getSearch: route('get', '/search/{historyId}', '在线搜索', '读取本人搜索记录及结果', online, out.results, {
    description: '查看本人指定搜索的原始需求、实际搜索词和候选结果。选择候选入库时保留原始下标，从 0 开始。',
  }),
  importFile: route(
    'post',
    projectPath + '/import',
    '入库与任务',
    '上传单个文件或从搜索历史入库',
    (r, u, p) => enqueue(r, u, BigInt(p[1])),
    out.accepted,
    {
      body: historyImport,
      multipart: true,
      status: 202,
      description:
        '需要绑定客户端。单文件使用 multipart 的 file 和 options，工具用 uploadPath 和 body。搜索结果使用 JSON，indexes 从 0 开始。资产仅支持图片或视频，必填 type。物料不传 type 和 materialIds，AI 盘点及向量处理可能计费。202 仅表示排队，请按 jobId 跟踪。',
      example: {
        historyId: '125942981793550340',
        indexes: [0, 2],
        input: { target: 'materials', tags: ['街景'] },
      },
    },
  ),
  listJobs: route('get', '/jobs', '入库与任务', '查询可见项目的任务', (r, u) => listJobs(r, u), out.jobs, {
    query: jobQuery,
    description:
      '查看当前账号可见的跨项目任务，按状态筛选。定位任务后检查每个明细的处理阶段、错误和新建记录 ID。',
    queryExample: { status: 'failed', page: 1, pageSize: 20 },
  }),
  listProjectJobs: route(
    'get',
    projectPath + '/jobs',
    '入库与任务',
    '查询项目任务或待处理数',
    (r, u, p) => listJobs(r, u, BigInt(p[1])),
    z.union([out.jobs, z.object({ remaining: z.number().int().describe('排队和执行中的任务数') })]),
    {
      query: jobQuery.extend({
        watch: z.literal('1').optional().describe('传 1 时只返回 queued 和 running 的任务总数'),
      }),
      description:
        '默认分页返回任务及明细。watch=1 仅统计排队和运行中的任务，不能用 remaining 判断某次入库是否成功。',
      queryExample: { page: 1, pageSize: 20 },
    },
  ),
  cancelJob: route(
    'post',
    '/jobs/{jobId}/cancel',
    '入库与任务',
    '取消排队或运行中的任务',
    job,
    z.object({ status: z.literal('cancelled').describe('任务已取消') }),
    {
      description:
        '仅限排队或运行中的任务。取消会停止后续处理，已经成功入库的条目仍保留。任务已经结束时返回 409。',
    },
  ),
  retryJob: route(
    'post',
    '/jobs/{jobId}/retry',
    '入库与任务',
    '重试已释放的取消、失败或部分失败任务',
    job,
    z.object({ count: z.number().int().describe('重新排队的任务数') }),
    {
      status: 202,
      description:
        '仅允许重试已释放的取消、失败或部分失败任务。继续查询原任务 ID，跳过已创建、复用和跳过项。先核实未确认的计费请求，避免重复提交。',
    },
  ),
  usage: route('get', '/usage', '个人用量', '查看当前账号的调用与费用', usage, out.usage, {
    query: pageQuery,
    description: '只统计当前登录账号已完成的模型和搜索调用。summary 汇总所有页，管理员也仅查询自己的用量。',
    queryExample: { page: 1, pageSize: 20 },
  }),
}

export const operations = Object.entries(routes)
  .map(([operationId, entry]) => ({ operationId, ...entry }))
  // Prefer exact routes such as /materials/batch over /materials/{materialId}.
  .sort((a, b) => Object.keys(a.params.shape).length - Object.keys(b.params.shape).length)

export async function dispatch(request: Request, user: User, parts: string[]) {
  const op = operations.find(
    (o) =>
      o.method === request.method.toLowerCase() &&
      o.segments.length === parts.length &&
      o.segments.every((s, i) => s.startsWith('{') || s === parts[i]),
  )
  if (op?.operationId !== 'access' && !(await canEnter(user)))
    throw new ApiError('尚未获得项目权限，请联系管理员分配', 403)
  if (!op) return missing()
  const ids = op.params.parse(
    Object.fromEntries(
      Object.keys(op.params.shape).map((name) => [name, parts[op.segments.indexOf('{' + name + '}')]]),
    ),
  )
  if (ids.dramaId) await checkProject(user, BigInt(ids.dramaId))
  return op.run(request, user, parts)
}
