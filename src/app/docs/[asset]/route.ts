import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

export async function GET(_request: Request, context: { params: Promise<{ asset: string }> }) {
  const { asset } = await context.params
  if (asset !== 'swagger-ui.css' && asset !== 'swagger-ui-bundle.js')
    return new Response(null, { status: 404 })
  const file = await readFile(join(process.cwd(), 'node_modules', 'swagger-ui-dist', asset), 'utf8')
  return new Response(file, {
    headers: {
      'Content-Type': asset.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8',
      'Cache-Control': 'public, max-age=3600',
    },
  })
}
