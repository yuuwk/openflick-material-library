import { authenticate } from '@/lib/auth'
import { ApiError, errorResponse } from '@/lib/http'

export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  try {
    await authenticate(request)
  } catch (error) {
    if (error instanceof ApiError && error.status === 401 && !request.headers.has('authorization')) {
      return new Response(null, {
        status: 302,
        headers: { Location: '/login?returnTo=/material-library', 'Cache-Control': 'no-store' },
      })
    }
    return errorResponse(error)
  }
  return new Response(
    `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>接口文档 · OpenFlick 物料库</title>
<link rel="stylesheet" href="/material-library/docs/swagger-ui.css">
<style>
body{margin:0;background:#faf9f6}header{display:flex;align-items:center;gap:24px;flex-wrap:wrap;background:#291c19;color:white;padding:18px max(24px,calc((100% - 1420px)/2));font:15px system-ui}
header strong{margin-right:auto}header a{color:#ffdfca;text-decoration:none}header a:hover{text-decoration:underline}
.swagger-ui .info{margin:28px 0}.swagger-ui .scheme-container{padding:14px 0}.swagger-ui .auth-wrapper{display:none}
</style>
</head>
<body>
<header><strong>OpenFlick　/　物料库接口文档</strong><a href="/material-library">返回物料库</a><a href="/material-library/api/openapi">OpenAPI JSON</a></header>
<div id="swagger-ui"></div>
<script src="/material-library/docs/swagger-ui-bundle.js"></script>
<script>
SwaggerUIBundle({
 dom_id:'#swagger-ui',url:'/material-library/api/openapi',validatorUrl:null,queryConfigEnabled:false,
 deepLinking:true,filter:true,displayOperationId:true,defaultModelsExpandDepth:-1,docExpansion:'list',
 requestInterceptor(req){
   const url=new URL(req.url,location.origin)
   if(url.origin!==location.origin||!url.pathname.startsWith('/material-library/api/'))throw new Error('仅允许本服务的接口')
   if(req.method==='DELETE'||url.pathname.endsWith('/batch-delete')){
     if(!window.confirm('即将删除线上数据，操作无法撤销。请核对 '+url.pathname+' 和请求内容后确认。'))throw new Error('已取消删除')
   }
   return req
 }
})
</script>
</body></html>`,
    {
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'private, no-store',
        'Content-Security-Policy':
          "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self' data:; frame-ancestors 'self'; base-uri 'none'",
      },
    },
  )
}
