import { z } from 'zod'
import { extendZodWithOpenApi } from '@asteasolutions/zod-to-openapi'
import { idSchema, rangesSchema, entitySchema } from '../material-library/contracts'
import { resultSchema, optimizationInput } from '../search'
import { jobStatus } from '../material-library/jobs'
import { materialFilters } from '../material-library/list'

extendZodWithOpenApi(z)
const text = z.string()
const count = z.number().int().nonnegative()
const time = text.datetime()
const id = idSchema.openapi('SnowflakeId', { example: '125942981793550336', pattern: '^[1-9][0-9]{0,18}$' })
export const page = (item: z.ZodTypeAny) =>
  z.object({
    items: z.array(item).describe('本页记录，按接口的排序规则返回'),
    page: count.describe('页码，从 1 开始'),
    total: count.describe('匹配记录总数'),
    totalPages: count.describe('总页数，无记录时为 0'),
  })
export const access = z.object({
  username: text.describe('主站用户名'),
  isAdmin: z.boolean().describe('是否为主站管理员，管理员可访问全部项目'),
  bound: z.boolean().describe('已绑定客户端'),
  menuVisible: z.boolean().describe('有可用项目或为管理员'),
})
export const project = z
  .object({
    id,
    name: text.describe('对外显示的名称'),
    episodeCount: z.number().int().min(1).max(500).nullable().describe('项目预设集数'),
    episodeNames: z.record(text).describe('以集号为键的分集名称'),
    remark: text.nullable().describe('备注信息'),
    createdAt: time.describe('创建时间，ISO 8601 格式'),
    updatedAt: time.describe('最后修改时间，ISO 8601 格式'),
  })
  .openapi('Project')
export const projects = page(
  project.extend({
    episodes: z.array(z.object({
      episode: z.number().int().positive().describe('分集编号'),
      count: count.describe('适用的物料与资产总数，包含全集'),
    })).describe('预设分集及已使用的分集'),
    _count: z
      .object({ materials: count.describe('项目内的物料数量'), entities: count.describe('项目内的资产数量') })
      .describe('重新核对删除范围所需的记录数量'),
  }),
)
export const permissions = z.object({ userIds: text.array().describe('已获得项目访问权限的用户 ID 列表') })
export const users = permissions.extend({
  users: z
    .array(
      z.object({ id: text.describe('主站用户 ID，授权时原样传入'), username: text.describe('主站用户名') }),
    )
    .describe('可供管理员选择的主站用户目录'),
})
const file = z.object({
  id,
  dramaId: idSchema.describe('物料库项目 ID，使用十进制字符串'),
  uploadedBy: text.describe('提交入库的主站用户 ID'),
  name: text.describe('对外显示的名称'),
  fileName: text.describe('入库文件名，下载时参考其扩展名'),
  kind: z
    .enum(['image', 'video', 'document', 'link'])
    .describe('媒体类型，image 图片、video 视频、document 文档、link 链接'),
  status: z.number().int().min(0).max(1).describe('启用状态，0 启用、1 停用'),
  tags: text.array().describe('用于筛选和检索的标签列表'),
  remark: text.nullable().describe('备注信息'),
  applicableEpisodes: text.nullable().describe('适用集数，以英文逗号分隔，-1 表示全集'),
  sourceType: text.describe('入库来源，upload 手动上传、tavily 在线搜索'),
  sourceUrl: text.nullable().describe('原始媒体或链接的来源地址'),
  sourcePageUrl: text.nullable().describe('媒体所在的网页地址'),
  searchKeyword: text.nullable().describe('获取本条资料使用的实际搜索词'),
  technical: z
    .object({
      width: count.optional().describe('图像宽度，单位像素'),
      height: count.optional().describe('图像高度，单位像素'),
      durationSec: z.number().optional().describe('视频时长，单位秒，图片为 0'),
      text: text.optional().describe('文档抽取的正文或链接摘要'),

      fps: z.number().optional().describe('视频帧率，单位帧每秒'),
      container: text.optional().describe('媒体封装格式'),
      videoCodec: text.optional().describe('视频或图像编码格式'),
      audioCodec: text.optional().describe('音频编码格式'),
      hasAudio: z.boolean().optional().describe('是否含音轨'),
      sizeBytes: count.optional().describe('文件大小，单位字节'),
      pixelFormat: text.optional().describe('视频像素格式'),
      normalization: text.optional().describe('媒体格式标准化处理方式'),
      explicitName: z.boolean().optional().describe('是否由用户指定名称，盘点时保留该名称'),
    })
    .passthrough()
    .describe('宽高以像素为单位，时长以秒为单位'),
  fileUrl: text.nullable().describe('临时签名链接，客户端工具省略'),
  ossKey: text.nullable().describe('对象键，客户端工具省略'),
  createdAt: time.describe('创建时间，ISO 8601 格式'),
  updatedAt: time.describe('最后修改时间，ISO 8601 格式'),
})
export const material = file
  .extend({
    clientId: text.describe('入库账号绑定的客户端 ID'),
    referenceUse: z.number().nullable().describe('参考用途，1 角色、2 场景、3 道具、4 生成视频参考'),
    summary: text.nullable().describe('物料内容摘要，供检索和选材使用'),
    expressiveMeaning: text.nullable().describe('画面传达的含义、情绪或叙事作用'),
    sha256: text.nullable().describe('项目内文件去重使用的 SHA-256 摘要'),
    contentHash: text.nullable().describe('生成检索向量时使用的文本摘要值'),
    keyframes: text.array().describe('用于盘点的关键帧对象列表，客户端工具仅返回帧数'),
    subjects: text.array().describe('画面中的人物、物体等主体名称'),
    locations: text.array().describe('涉及的地点或场景'),
    qualityIssues: text.array().describe('模糊、水印等影响使用的问题'),
    usableRanges: rangesSchema.describe('视频可用片段，非视频须为空数组'),
    processingStatus: materialFilters.shape.processingStatus
      .unwrap()
      .describe('处理进度，pending 待处理、vector 向量化、completed 已完成、failed 失败、deleting 删除中'),
  })
  .openapi('Material')
export const entity = file
  .extend({
    type: entitySchema.shape.type.describe('资产类别，character 角色、scene 场景、prop 道具'),
    materialIds: text.describe('按顺序关联的物料 ID，以英文逗号分隔'),
    applicableEpisodes: text.nullable().describe('适用集数，以英文逗号分隔，-1 表示全集'),
  })
  .openapi('Asset')
export const detail = entity.extend({ materials: material.array().describe('按关联顺序返回的物料详情') })
export const updated = z.object({ updated: z.literal(true).describe('是否已成功保存修改') })
export const removed = z.object({
  deletedCount: count.describe('成功删除的条数'),
  failedIds: id.array().describe('删除失败的记录 ID，仅重试这些条目'),
  warning: text.optional().describe('部分操作失败时的处理提示'),
})
export const found = page(
  material.extend({
    score: z.number().describe('本次检索的排序得分，仅在同一检索模式内比较'),
    matchedBy: z.array(z.enum(['keyword', 'vector'])).describe('命中方式，keyword 文字、vector 向量'),
  }),
).extend({
  mode: z.enum(['keyword', 'vector', 'hybrid']).describe('检索方式，keyword 文字、vector 向量、hybrid 混合'),
})
export const history = z
  .object({
    id,
    userId: text.describe('记录所属的主站用户 ID'),
    kind: optimizationInput.shape.kind.describe('在线搜索范围，image 图片、video 视频、web 网页'),
    query: text.describe('检索需求或搜索原词'),
    keyword: text.describe('实际使用的搜索词，未优化时与原词相同'),
    createdAt: time.describe('创建时间，ISO 8601 格式'),
  })
  .openapi('SearchHistory')
export const results = history.extend({
  results: resultSchema.array().describe('按顺序排列的候选结果，入库时使用从 0 起的下标'),
})
export const accepted = z.object({ jobId: idSchema.describe('入库或处理任务 ID，用于查询进度') })
export const jobs = page(
  z
    .object({
      id,
      dramaId: idSchema.describe('物料库项目 ID，使用十进制字符串'),
      drama: z.object({ name: text.describe('对外显示的名称') }).describe('任务所属项目'),
      type: text.describe('任务类型，upload 上传、search 搜索入库、retry 重试、vector 重建向量'),
      title: text.describe('任务标题或原文件名'),
      status: jobStatus
        .exclude(['all'])
        .describe(
          '任务状态，queued 排队、running 运行、completed 完成、partialFailed 部分失败、failed 失败、cancelled 已取消',
        ),
      createdAt: time.describe('创建时间，ISO 8601 格式'),
      error: text.nullable().describe('发生错误时的原因或处理提示'),
      items: z
        .array(
          z.object({
            originalPath: text.describe('原文件名、压缩包内路径或搜索结果名称'),
            error: text.nullable().describe('发生错误时的原因或处理提示'),
            status: text.describe(
              '单项结果，pending 待处理、running 处理中、created 新建、reused 复用、skipped 跳过、failed 失败',
            ),
            stage: text.describe('当前阶段，technical 媒体检查、semantic AI 盘点、vector 向量化、done 完成'),
            materialId: idSchema.nullable().describe('对应的物料 ID'),
            entityId: idSchema.nullable().describe('对应的资产 ID'),
          }),
        )
        .describe('本次任务中每个文件或候选的处理结果'),
    })
    .openapi('Job'),
)
const costCNY = text.describe('人民币金额，十进制字符串')
export const usage = page(
  z.object({
    id,
    model: text.describe('实际调用的模型或搜索服务标识'),
    billingName: text.describe('调用用途或计费项目名称'),
    createdAt: time.describe('创建时间，ISO 8601 格式'),
    inputTokens: count.describe('输入消耗的 Token 数'),
    outputTokens: count.describe('输出消耗的 Token 数'),
    costCNY,
  }),
).extend({
  summary: z
    .object({
      inputTokens: count.nullable().describe('输入消耗的 Token 数'),
      outputTokens: count.nullable().describe('输出消耗的 Token 数'),
      costCNY: costCNY.nullable(),
    })
    .describe('当前账号全部成功调用的用量和费用之和'),
})
