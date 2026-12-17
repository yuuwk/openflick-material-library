import { z } from 'zod'
import { config } from './config'
import { db } from './db'
import { ApiError } from './http'

const person = z.object({ id: z.string().min(1).max(64), username: z.string() })
const identity = z.object({
  userId: person.shape.id,
  username: z.string(),
  isAdmin: z.boolean(),
  boundClientId: z.string().min(1).nullable(),
})
export type User = z.infer<typeof identity>
export function admin(user: User) {
  if (!user.isAdmin) throw new ApiError('需要管理员权限', 403)
}
export function bound(user: User) {
  if (!user.boundClientId) throw new ApiError('请先在主站绑定客户端再入库', 403)
  return user.boundClientId
}
async function authRequest(request: Request, directory = false) {
  const cfg = config.openflick
  const authorization = request.headers.get('authorization')
  const headers = new Headers()
  if (authorization !== null) {
    if (!/^Bearer \S{1,8192}$/.test(authorization)) throw new ApiError('客户端登录凭证无效', 401)
    headers.set('authorization', authorization)
  } else {
    const cookie = request.headers.get('cookie')?.match(/(?:^|;\s*)auth-token=([^;]+)/)?.[1]
    if (!cookie) throw new ApiError('请先登录 OpenFlick', 401)
    headers.set('cookie', 'auth-token=' + cookie)
  }
  if (!cfg.internalBaseUrl || cfg.serviceSecret.length < 32) throw new ApiError('主站单点登录尚未配置', 503)
  headers.set('x-material-service-secret', cfg.serviceSecret)
  const url = new URL(cfg.authPath, cfg.internalBaseUrl)
  if (directory) url.searchParams.set('directory', '1')
  const response = await fetch(url, {
    headers,
    signal: AbortSignal.timeout(cfg.timeout),
    cache: 'no-store',
    redirect: 'error',
  })
  if (response.status === 401) throw new ApiError('登录已过期，请重新登录', 401)
  if (response.status === 403) throw new ApiError('账号或服务未获得访问权限', 403)
  if (!response.ok) throw new ApiError('主站身份校验暂不可用', 503)
  return (await response.json()) as unknown
}
export function acceptsOrigin(
  origin: string | null,
  { baseUrl, additionalOrigins }: Pick<typeof config.openflick, 'baseUrl' | 'additionalOrigins'>,
) {
  return !!origin && !!baseUrl && (origin === new URL(baseUrl).origin || additionalOrigins.includes(origin))
}
export async function authenticate(request: Request): Promise<User> {
  // 只有显式桌面凭证走 Bearer 分支。该分支从不转发浏览器 Cookie。
  if (request.method !== 'GET' && !request.headers.has('authorization')) {
    const origin = request.headers.get('origin')
    if (!acceptsOrigin(origin, config.openflick)) throw new ApiError('请求来源与主站不一致', 403)
  }
  return identity.parse(await authRequest(request))
}
export async function directory(request: Request, user: User) {
  admin(user)
  return z.object({ users: z.array(person) }).parse(await authRequest(request, true)).users
}
export function allowed(user: User) {
  return user.isAdmin ? {} : { permissions: { some: { userId: user.userId } } }
}
export async function canEnter(user: User) {
  return (
    user.isAdmin ||
    !!(await db.libraryDramaPermission.findFirst({
      where: { userId: user.userId },
      select: { dramaId: true },
    }))
  )
}
export async function checkProject(user: User, id: bigint) {
  const row = await db.libraryDrama.findFirst({ where: { id, ...allowed(user) }, select: { id: true } })
  if (!row) throw new ApiError('项目不存在或未获得该项目权限', 403)
}
