import { authenticate, checkProject, canEnter } from '@/lib/auth'
import { ApiError, errorResponse, json, missing } from '@/lib/http'
import { db } from '@/lib/db'
import { idSchema, pageParams } from '@/lib/material-library/contracts'
import { projects, projectSettings } from '@/lib/projects'
import { resources } from '@/lib/material-library/service'
import { enqueue, listJobs, controlJob } from '@/lib/material-library/jobs'
import { tags, queryMaterials } from '@/lib/material-library/list'
import { search } from '@/lib/search'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
async function handle(request: Request, context: { params: Promise<{ path: string[] }> }) {
  try {
    const user = await authenticate(request)
    const { path } = await context.params
    const [root, id, action] = path
    const method = request.method
    if (root === 'access' && method === 'GET')
      return json({
        username: user.username,
        isAdmin: user.isAdmin,
        bound: !!user.boundClientId,
        menuVisible: await canEnter(user),
      })
    if (!(await canEnter(user))) throw new ApiError('尚未获得项目权限，请联系管理员分配', 403)
    if (root === 'search' && path.length <= 2) return await search(request, user, id)
    if (root === 'jobs') {
      if (!id && method === 'GET') return await listJobs(request, user)
      if (path.length === 3) return await controlJob(request, user, BigInt(idSchema.parse(id)), action)
    }
    if (root === 'usage' && method === 'GET') {
      const { page, pageSize, skip } = pageParams(new URL(request.url).searchParams)
      const where = { userId: user.userId, status: 'completed' }
      const [items, summary] = await db.$transaction([
        db.materialModelCall.findMany({
          where,
          select: {
            id: true,
            model: true,
            billingName: true,
            createdAt: true,
            inputTokens: true,
            outputTokens: true,
            costCNY: true,
          },
          orderBy: { id: 'desc' },
          take: pageSize,
          skip,
        }),
        db.materialModelCall.aggregate({
          where,
          _count: true,
          _sum: { inputTokens: true, outputTokens: true, costCNY: true },
        }),
      ])
      return json({
        items,
        page,
        total: summary._count,
        totalPages: Math.ceil(summary._count / pageSize),
        summary: summary._sum,
      })
    }
    if (root === 'materials' && id === 'search' && method === 'POST')
      return await queryMaterials(request, user)
    if (root !== 'dramas') return missing()
    if (!id) return await projects(request, user)
    const dramaId = BigInt(idSchema.parse(id))
    await checkProject(user, dramaId)
    if (path.length <= 3) {
      if (!action || action === 'users') return await projectSettings(request, user, dramaId, action)
      if (action === 'tags' && method === 'GET') return await tags(dramaId)
      if (action === 'jobs' && method === 'GET') return await listJobs(request, user, dramaId)
      if (action === 'import' && method === 'POST') return await enqueue(request, user, dramaId)
    }
    if (action === 'materials' || action === 'entities')
      return await resources(request, dramaId, action === 'entities', path.slice(3))
    return missing()
  } catch (e) {
    return errorResponse(e)
  }
}
export { handle as GET, handle as POST, handle as PATCH, handle as PUT, handle as DELETE }
