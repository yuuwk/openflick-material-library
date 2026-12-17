import assert from 'node:assert/strict'
import JSZip from 'jszip'
import { fixture, api, calls, file, objects, waitFor } from './fixture'

fixture(async (db, startWorker) => {
  const project = await api('/dramas', 'POST', { name: '上传恢复与清理' }, 201)
  const root = '/dramas/' + project.id
  const staleDownloadId = (BigInt(project.id) - 1n).toString()
  const staleDownloadKey = 'material-center/downloads/' + staleDownloadId + '.mp4'
  await db.query(
    `INSERT INTO material_job
      (id, drama_id, user_id, client_id, type, title, queue, status, context, oss_key, created_at, updated_at, finished_at)
     VALUES ($1, $2, 'admin-id', 'client-admin-id', 'download', '旧失败下载', 'test:material-library',
             'failed', '{}', $3, NOW(), NOW(), NOW()-interval '2 days')`,
    [staleDownloadId, project.id, staleDownloadKey],
  )
  objects.set('/' + staleDownloadKey, Buffer.from('失败临时文件，等待清理'))
  const retainedIds = Array.from({ length: 65 }, (_, index) =>
    (BigInt(project.id) - BigInt(index + 2)).toString(),
  )
  await db.query(
    `INSERT INTO material_job
      (id, drama_id, user_id, client_id, type, title, queue, status, context, oss_key, created_at, updated_at, finished_at)
     SELECT id, $1, 'admin-id', 'client-admin-id', 'upload', '待重试.zip', 'test:material-library', 'failed',
            '{"input":{"target":"materials","tags":[],"materialIds":""}}'::jsonb,
            'material-center/uploads/' || id || '.zip', NOW(), NOW(), NOW()
     FROM unnest($2::bigint[]) AS id`,
    [project.id, retainedIds],
  )
  for (const id of retainedIds)
    objects.set('/material-center/uploads/' + id + '.zip', Buffer.from('保留供重试'))
  const worker = startWorker()

  async function wait(jobId: string, expected = 'completed') {
    return await waitFor(async () => {
      if (worker.exitCode !== null) throw new Error('Worker 退出')
      const job = (
        await db.query('SELECT status, error, oss_key, attempts FROM material_job WHERE id=$1', [jobId])
      ).rows[0]
      return job && !['queued', 'running'].includes(job.status) && job
    }, '等待任务 ' + jobId).then((job) => {
      assert.equal(job.status, expected, JSON.stringify(job))
      return job
    })
  }
  const stagingKey = (jobId: string, extension = '.txt') => '/material-center/uploads/' + jobId + extension
  const modelCalls = (jobId: string) =>
    db.query(
      "SELECT operation_key, status FROM material_model_call WHERE job_id=$1 AND model='gemini-embedding-001' ORDER BY id",
      [jobId],
    )

  calls.rejectVector = true
  const rejected = await api(root + '/import', 'POST', file('明确失败.txt', Buffer.from('明确失败')), 202)
  const rejectedFailure = await wait(rejected.jobId, 'failed')
  assert.match(rejectedFailure.error, /模型服务返回 429/)
  assert.ok(objects.has(stagingKey(rejected.jobId)))
  calls.rejectVector = false
  await api('/jobs/' + rejected.jobId + '/retry', 'POST', undefined, 202)
  await wait(rejected.jobId)
  await waitFor(async () => !objects.has(stagingKey(rejected.jobId)), '清理手动重试的暂存文件')
  assert.equal(
    (await db.query('SELECT oss_key FROM material_job WHERE id=$1', [rejected.jobId])).rows[0].oss_key,
    null,
  )

  calls.unknownVector = true
  const unknown = await api(root + '/import', 'POST', file('结果未知.txt', Buffer.from('结果未知')), 202)
  await wait(unknown.jobId, 'failed')
  calls.unknownVector = false
  assert.equal((await modelCalls(unknown.jobId)).rows[0].status, 'unknown')
  assert.ok(objects.has(stagingKey(unknown.jobId)))

  // Automatic recovery must retain the operation key and refuse an unconfirmed paid replay.
  const embeddingBeforeRecovery = calls.embedding
  await db.query(
    `UPDATE material_job
     SET status='running', worker_id='stale-worker', heartbeat_at=NOW()-interval '1 hour', attempts=1
     WHERE id=$1`,
    [unknown.jobId],
  )
  await db.query("UPDATE material_job_item SET status='running' WHERE job_id=$1", [unknown.jobId])
  await db.query(
    `UPDATE library_material SET processing_status='pending'
     WHERE id=(SELECT material_id FROM material_job_item WHERE job_id=$1)`,
    [unknown.jobId],
  )
  await wait(unknown.jobId, 'failed')
  assert.equal(calls.embedding, embeddingBeforeRecovery)
  assert.equal((await modelCalls(unknown.jobId)).rows.length, 1)

  // An explicit user retry gets a fresh operation key and can complete without deleting history.
  await api('/jobs/' + unknown.jobId + '/retry', 'POST', undefined, 202)
  await wait(unknown.jobId)
  const recoveredCalls = (await modelCalls(unknown.jobId)).rows
  assert.equal(recoveredCalls.length, 2)
  assert.notEqual(recoveredCalls[0].operation_key, recoveredCalls[1].operation_key)
  assert.deepEqual(recoveredCalls.map((row) => row.status).sort(), ['completed', 'unknown'])
  await waitFor(async () => !objects.has(stagingKey(unknown.jobId)), '清理未知结果重试的暂存文件')

  // Detail-page retry uses another job. It must clean the original upload only after completion.
  calls.unknownVector = true
  const separate = await api(root + '/import', 'POST', file('独立重试.txt', Buffer.from('独立重试')), 202)
  await wait(separate.jobId, 'failed')
  calls.unknownVector = false
  const sourceItem = (
    await db.query('SELECT material_id FROM material_job_item WHERE job_id=$1', [separate.jobId])
  ).rows[0]
  calls.rejectUploadCleanup = true
  const retry = await api(
    root + '/materials/' + sourceItem.material_id + '/process',
    'POST',
    { operation: 'retry' },
    202,
  )
  assert.notEqual(retry.jobId, separate.jobId)
  await wait(retry.jobId)
  assert.ok(objects.has(stagingKey(separate.jobId)), 'OSS 删除失败时应保留暂存对象以便补偿')

  calls.rejectUploadCleanup = false
  const malformedKey = stagingKey(rejected.jobId) + '/not-an-object'
  await db.query('UPDATE material_job SET oss_key=$1 WHERE id=$2', [malformedKey.slice(1), rejected.jobId])
  objects.set(malformedKey, Buffer.from('非法路径不得删除'))
  await waitFor(
    async () => {
      const source = (await db.query('SELECT oss_key FROM material_job WHERE id=$1', [separate.jobId]))
        .rows[0]
      return !objects.has(stagingKey(separate.jobId)) && source.oss_key === null
    },
    '补偿清理原上传文件',
    70000,
  )
  assert.ok(objects.has(malformedKey), '包含额外路径部分的非法暂存键不得删除')
  assert.equal(
    (await db.query('SELECT oss_key FROM material_job WHERE id=$1', [rejected.jobId])).rows[0].oss_key,
    malformedKey.slice(1),
  )
  const material = await api(root + '/materials/' + sourceItem.material_id)
  assert.equal(material.processingStatus, 'completed')
  await api(root + '/materials/' + sourceItem.material_id + '/download', 'GET', undefined, 302)
  assert.ok(objects.has('/' + material.ossKey))

  // Extraction failures have no job items, so the original archive must remain retryable.
  const invalid = await api(root + '/import', 'POST', file('损坏.zip', Buffer.from('不是 ZIP')), 202)
  await wait(invalid.jobId, 'failed')
  assert.equal(
    (await db.query('SELECT 1 FROM material_job_item WHERE job_id=$1', [invalid.jobId])).rowCount,
    0,
  )

  // A partially recovered archive must remain until every failed item has completed.
  const zip = new JSZip()
  zip.file('第一份.txt', '第一份')
  zip.file('第二份.txt', '第二份')
  calls.rejectVector = true
  const archive = await api(
    root + '/import',
    'POST',
    file('多文件.zip', await zip.generateAsync({ type: 'nodebuffer' })),
    202,
  )
  await wait(archive.jobId, 'failed')
  calls.rejectVector = false
  const archiveItems = (
    await db.query('SELECT material_id FROM material_job_item WHERE job_id=$1 ORDER BY id', [archive.jobId])
  ).rows
  assert.equal(archiveItems.length, 2)
  const archiveRetry = await api(
    root + '/materials/' + archiveItems[0].material_id + '/process',
    'POST',
    { operation: 'retry' },
    202,
  )
  await wait(archiveRetry.jobId)
  assert.ok(objects.has(stagingKey(archive.jobId, '.zip')), '其他失败项仍需原 ZIP 时不得删除')
  const finalArchiveRetry = await api(
    root + '/materials/' + archiveItems[1].material_id + '/process',
    'POST',
    { operation: 'retry' },
    202,
  )
  await wait(finalArchiveRetry.jobId)
  await waitFor(async () => !objects.has(stagingKey(archive.jobId, '.zip')), '全部失败项完成后清理 ZIP')
  assert.ok(objects.has(stagingKey(invalid.jobId, '.zip')), '无明细的解压失败任务仍须保留原文件')
  assert.ok(
    retainedIds.every((id) => objects.has(stagingKey(id, '.zip'))),
    '永久保留项不能被分页误删',
  )
  await waitFor(async () => !objects.has('/' + staleDownloadKey), '失败或取消的临时下载由后台清理')
  assert.equal(
    (await db.query('SELECT oss_key FROM material_job WHERE id=$1', [staleDownloadId])).rows[0].oss_key,
    null,
  )

  console.log('通过：真实错误展示、显式重试、未知结果防重放、独立重试与暂存补偿清理')
}).catch((error) => {
  console.error(error)
  process.exitCode = 1
})
