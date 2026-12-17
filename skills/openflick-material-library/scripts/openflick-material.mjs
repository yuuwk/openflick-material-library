#!/usr/bin/env node
// One local HTTP request per command. No MCP handshake, cloud tokens or npm dependencies.
import { readFile, realpath } from 'node:fs/promises'
import { request } from 'node:http'
import { join } from 'node:path'
import { parseArgs } from 'node:util'

const usage = [
  'node openflick-material.mjs --workspace <已打开的项目目录> GET /dramas',
  'node openflick-material.mjs --workspace <目录> METHOD /path [--query JSON] [--body JSON] [--upload 文件] [--download 文件]',
  'node openflick-material.mjs --workspace <目录> --stdin   从标准输入读取一条完整工具请求 JSON',
  '需要 Node.js 20+ 和已登录的 OpenFlick 视频客户端。文件路径相对于指定工作区。'
].join('\n')

async function run() {
  const { values: opts, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      workspace: { type: 'string' },
      query: { type: 'string' },
      body: { type: 'string' },
      upload: { type: 'string' },
      download: { type: 'string' },
      stdin: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' }
    }
  })
  if (opts.help) {
    console.log(usage)
    return
  }
  if (!opts.workspace) throw new Error()
  let input
  if (opts.stdin) {
    if (positionals.length || Object.keys(opts).some((key) => !['workspace', 'stdin'].includes(key)))
      throw new Error()
    let raw = ''
    process.stdin.setEncoding('utf8')
    for await (const chunk of process.stdin) raw += chunk
    input = JSON.parse(raw.replace(/^\uFEFF/, ''))
  } else {
    if (positionals.length !== 2) throw new Error()
    input = {
      method: positionals[0].toUpperCase(),
      path: positionals[1],
      query: opts.query === undefined ? undefined : JSON.parse(opts.query),
      body: opts.body === undefined ? undefined : JSON.parse(opts.body),
      uploadPath: opts.upload,
      downloadPath: opts.download
    }
  }
  const root = await realpath(opts.workspace)
  const descriptor = JSON.parse(await readFile(join(root, '.video-agent', 'canvas-mcp.json'), 'utf8'))
  const key = (path) => (process.platform === 'win32' ? path.toLowerCase() : path)
  const url = new URL(descriptor.url)
  if (
    descriptor.version !== 1 ||
    key(await realpath(descriptor.workspaceRoot)) !== key(root) ||
    url.protocol !== 'http:' ||
    url.hostname !== '127.0.0.1' ||
    !url.port ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== '/mcp' ||
    !/^[a-f0-9]{64}$/.test(descriptor.token)
  )
    throw new Error()
  url.pathname = '/tools/openflick_material_request'
  await new Promise((resolve, reject) => {
    const req = request(
      url,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + descriptor.token }
      },
      (res) => {
        if (![200, 422].includes(res.statusCode)) {
          res.resume()
          reject(new Error())
          return
        }
        const chunks = []
        res.on('error', reject)
        res.on('data', (data) => chunks.push(data))
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          if (text.includes(descriptor.token)) {
            reject(new Error())
            return
          }
          if (res.statusCode !== 200) process.exitCode = 1
          process.stdout.write(text + '\n')
          resolve()
        })
      }
    )
    req.on('error', reject)
    req.end(JSON.stringify(input))
  })
}

run().catch(() => {
  console.error(
    JSON.stringify({
      error: '调用未完成。请检查参数、客户端版本及目标工作区。写操作请先核对结果。用 --help 查看用法。'
    })
  )
  process.exitCode = 1
})
