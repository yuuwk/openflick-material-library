import { authenticate } from '@/lib/auth'
import { errorResponse } from '@/lib/http'
import { dispatch } from '@/lib/api/routes'
import { openapi } from '@/lib/api/openapi'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
async function handle(request: Request, context: { params: Promise<{ path: string[] }> }) {
  try {
    const user = await authenticate(request)
    const { path } = await context.params
    if (request.method === 'GET' && path.length === 1 && path[0] === 'openapi') return openapi(request)
    return await dispatch(request, user, path)
  } catch (e) {
    return errorResponse(e)
  }
}
export { handle as GET, handle as POST, handle as PATCH, handle as PUT, handle as DELETE }
