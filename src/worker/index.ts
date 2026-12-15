import 'dotenv/config'
process.env.MATERIAL_WORKER = '1'
async function start() {
  const { run } = await import('./loop')
  await run()
}
start().catch((e) => {
  console.error('后台任务启动失败', e instanceof Error ? e.name : '')
  process.exitCode = 1
})
