import { z } from 'zod'
import { Prisma } from '@/generated/prisma/client'
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status = 400,
    readonly detail?: unknown,
  ) {
    super(message)
  }
}
export function json(body: unknown, status = 200) {
  return new Response(
    JSON.stringify(body, (_, v) => (typeof v === 'bigint' ? v.toString() : v)),
    {
      status,
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'private, no-store' },
    },
  )
}
export async function body(request: Request) {
  if (!request.headers.get('content-type')?.startsWith('application/json')) throw new ApiError('请提交 JSON')
  if (Number(request.headers.get('content-length')) > 1_000_000) throw new ApiError('提交内容过大', 413)
  try {
    return (await request.json()) as unknown
  } catch {
    throw new ApiError('JSON 格式错误')
  }
}
export function errorResponse(error: unknown) {
  if (error instanceof ApiError) return json({ error: error.message, detail: error.detail }, error.status)
  if (error instanceof z.ZodError)
    return json({ error: error.issues.map((i) => i.path.join('.') + ' ' + i.message).join('，') }, 400)
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === 'P2025') return json({ error: '找不到指定记录' }, 404)
    if (error.code === 'P2002') return json({ error: '记录已存在，请刷新后重试' }, 409)
  }
  console.error(
    '物料请求未完成',
    error instanceof Error ? error.name : 'unknown',
    error instanceof Prisma.PrismaClientKnownRequestError ? error.code : '',
  )
  return json({ error: '服务暂不可用，请检查配置和数据库连接' }, 503)
}
export function missing(): never {
  throw new ApiError('该项目下没有这条记录', 404)
}
export function record<T>(value: T | null | undefined): T {
  if (value == null) missing()
  return value
}
export function safeMessage(error: unknown) {
  if (error instanceof ApiError) return error.message
  if (error instanceof z.ZodError) return '内容格式不正确，请检查盘点结果和字段'
  if (error instanceof Error && /^([\u4e00-\u9fff]|ZIP|OSS|FFmpeg)/.test(error.message))
    return error.message.slice(0, 300)
  return '处理失败，请检查文件、存储和模型服务配置'
}
