import assert from 'node:assert/strict'
import JSZip from 'jszip'
import { fixture, api, calls, file, session, waitFor, sample, base, objects } from './fixture'

fixture(async (db, startWorker) => {
  console.log('测试库时区', (await db.query('SHOW timezone')).rows[0])
  const user = session('u1'),
    other = session('u2'),
    unbound = session('u3')
  await session('invalid')('/access', 'GET', undefined, 401)
  assert.equal((await api('/access')).isAdmin, true)
  assert.equal((await user('/access')).menuVisible, false)
  if (process.env.MATERIAL_TEST_PROXY === '1') {
    const access = await fetch(base + '/api/material-library/access', {
      headers: { cookie: 'auth-token=admin-id' },
    })
    assert.equal((await access.json()).menuVisible, true)
    assert.equal((await fetch(base + '/api/internal/material-center/authenticate')).status, 404)
  }
  const first = await api('/dramas', 'POST', { name: '民国系列' }, 201)
  const second = await api('/dramas', 'POST', { name: '其他项目' }, 201)
  assert.ok(BigInt(first.id) > BigInt(Number.MAX_SAFE_INTEGER))
  const root = '/dramas/' + first.id,
    foreign = '/dramas/' + second.id
  assert.match((await api('/dramas', 'POST', { name: '  民国系列  ' }, 409)).error, /名称已存在/)
  await api(foreign, 'PATCH', { name: first.name }, 409)
  await db.query('UPDATE library_drama SET name=$1 WHERE id=$2', [first.name, second.id])
  assert.equal((await api(root, 'PATCH', { name: first.name, remark: '说明' })).remark, '说明')
  await api(foreign, 'PATCH', { name: second.name })
  const race = await Promise.all(
    ['并发名称', ' 并发名称 '].map((name) =>
      fetch(base + '/material-library/api/dramas', {
        method: 'POST',
        headers: { cookie: 'auth-token=admin-id', origin: base, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name }),
      }),
    ),
  )
  assert.deepEqual(race.map((v) => v.status).sort(), [201, 409])
  console.log('通过：新建和改名查重、历史同名项目编辑、并发查重')
  await api(root + '/users', 'PUT', { userIds: ['u1', 'u3'] })
  await api(root + '/users', 'PUT', { userIds: ['missing'] }, 400)
  assert.equal((await user('/dramas')).total, 1)
  await user(root + '/users', 'GET', undefined, 403)
  await user(foreign + '/materials', 'GET', undefined, 403)
  await other(root + '/jobs', 'GET', undefined, 403)
  assert.equal(
    (
      await fetch(base + '/material-library/api/dramas', {
        method: 'POST',
        headers: { cookie: 'auth-token=admin-id', origin: 'https://example.invalid' },
      })
    ).status,
    403,
  )
  const pic = sample('参考.png')
  await unbound(root + '/import', 'POST', file('参考.png', pic), 403)
  const queued = await api(root + '/import', 'POST', file('取消.png', pic), 202)
  await api('/jobs/' + queued.jobId + '/cancel', 'POST')
  const emptyConfirmation = { confirmName: first.name, materials: 0, entities: 0 }
  await user(root, 'DELETE', emptyConfirmation, 403)
  await api(root, 'DELETE', {}, 400)
  await api(root, 'DELETE', { ...emptyConfirmation, confirmName: '其他项目' }, 409)
  await api('/jobs/' + queued.jobId + '/retry', 'POST', undefined, 202)
  await api(root, 'DELETE', emptyConfirmation, 409)
  await api('/jobs/' + queued.jobId + '/cancel', 'POST')
  const interrupted = await user(
    root + '/import',
    'POST',
    file('恢复.png', pic, {
      tags: ['人工', '上海'],
      name: '南京路',
      referenceUse: 2,
      applicableEpisodes: '3,1,3',
      remark: '保留',
    }),
    202,
  )
  await db.query(
    "UPDATE material_job SET status='running', worker_id='exited-test-worker', heartbeat_at=NOW()-interval '1 hour',attempts=1 WHERE id=$1",
    [interrupted.jobId],
  )
  const worker = startWorker()
  async function wait(job: { jobId: string }, expected = 'completed') {
    const result = await waitFor(async () => {
      if (worker.exitCode !== null) throw new Error('Worker 退出')
      const rec = (await db.query('SELECT status,error FROM material_job WHERE id=$1', [job.jobId])).rows[0]
      return !['queued', 'running'].includes(rec.status) && rec
    }, job.jobId)
    const items = (
      await db.query(
        'SELECT status,original_path,error,material_id,entity_id FROM material_job_item WHERE job_id=$1',
        [job.jobId],
      )
    ).rows
    assert.equal(result.status, expected, JSON.stringify({ result, items }))
    return items
  }
  await wait(interrupted)
  assert.equal(
    (await db.query('SELECT attempts FROM material_job WHERE id=$1', [interrupted.jobId])).rows[0].attempts,
    2,
  )
  const list = await user(root + '/materials?episode=3&referenceUse=2&tag=' + encodeURIComponent('人工'))
  assert.equal(list.total, 1)
  const material = list.items[0]
  assert.equal(material.name, '南京路')
  assert.equal(material.fileName, '恢复.png')
  assert.equal(material.createdBy, '小林')
  assert.equal(material.uploadedBy, 'u1')
  assert.ok(Math.abs(Date.now() - Date.parse(material.createdAt)) < 120000)
  assert.equal(material.applicableEpisodes, '1,3')
  assert.deepEqual(material.tags, ['人工', '上海', '建筑'])
  assert.equal(material.keyframes.length, 1)
  assert.equal((await user(root + '/materials?episode=2')).total, 0)
  assert.equal((await fetch(material.fileUrl)).status, 200)
  await user(root + '/materials/' + material.id + '/download', 'GET', undefined, 302)
  assert.equal(calls.inventory, 1)
  const repeat = await wait(await user(root + '/import', 'POST', file('复制.png', pic), 202))
  assert.equal(repeat[0].status, 'reused')
  assert.equal(calls.inventory, 1)
  console.log('通过：身份、项目隔离、绑定、任务取消、文件处理、人工字段、去重')
  const zip = new JSZip()
  zip.file('参考/视频.mp4', sample('clip.mp4'))
  zip.file('folder/资料.txt', '上海风貌')
  zip.file('bad.png', 'invalid')
  zip.file('skip.bin', 'unsupported')
  const batch = await user(
    root + '/import',
    'POST',
    file('素材.zip', await zip.generateAsync({ type: 'nodebuffer' })),
    202,
  )
  const entries = await wait(batch, 'partialFailed')
  assert.equal(entries.filter((i) => i.status === 'created').length, 2, JSON.stringify(entries))
  const video = (await user(root + '/materials?kind=video')).items[0]
  assert.equal(video.keyframes.length, 3)
  assert.equal(video.technical.width, 320)
  assert.equal(video.technical.height, 200)
  await user(
    root + '/materials/' + video.id,
    'PATCH',
    { usableRanges: [{ startSec: 0, endSec: 99, description: '错误' }] },
    400,
  )
  await user(root + '/materials/' + video.id, 'PATCH', {
    usableRanges: [{ startSec: 0, endSec: 0.5, description: '有效' }],
  })
  const count = calls.inventory
  await api('/jobs/' + batch.jobId + '/retry', 'POST', undefined, 202)
  await wait(batch, 'partialFailed')
  assert.equal(calls.inventory, count)
  for (const mode of ['keyword', 'vector', 'hybrid']) {
    const results = await user('/materials/search', 'POST', {
      dramaId: first.id,
      query: '南京路',
      episode: 3,
      mode,
    })
    assert.equal(results.items[0].id, material.id)
  }
  const before = calls.embedding
  await user(root + '/materials/' + material.id, 'PATCH', { tags: ['新标签'] })
  await waitFor(
    async () =>
      (await db.query('SELECT processing_status FROM library_material WHERE id=$1', [material.id])).rows[0]
        .processing_status === 'completed',
    '重建向量',
  )
  assert.equal(calls.embedding, before + 1)
  console.log('通过：视频三帧、文档、ZIP 部分成功、断点重试、三种检索和向量更新')
  const ids = [material.id, video.id]
  const options = {
    target: 'entities',
    type: 'scene',
    name: '街道主场景',
    materialIds: [...ids, material.id].join(','),
    tags: ['影片'],
  }
  await api(foreign + '/import', 'POST', file('asset.png', pic, options), 400)
  const created = await wait(await user(root + '/import', 'POST', file('asset.png', pic, options), 202))
  const assetId = created[0].entity_id
  assert.equal(calls.inventory, count)
  const detail = await user(root + '/entities/' + assetId)
  assert.equal(detail.createdBy, '小林')
  assert.equal(detail.technical.width, 320)
  assert.equal(detail.technical.height, 200)
  assert.equal(detail.materialIds, ids.join(','))
  assert.equal(detail.materials.length, 2)
  await user(root + '/entities/' + assetId, 'PATCH', { name: '主场景' })
  assert.equal((await user(root + '/entities/' + assetId)).materialIds, ids.join(','))
  await api(foreign + '/entities/' + assetId, 'GET', undefined, 404)
  await user(root + '/entities/' + assetId, 'PATCH', { materialIds: '123' }, 400)
  await user(root + '/materials/batch-delete', 'POST', { ids: [material.id] }, 409)
  calls.rejectCleanup = true
  const cleanup = await user(root + '/materials/batch-delete', 'POST', {
    ids: [material.id],
    confirmDetach: true,
  })
  assert.deepEqual(cleanup.failedIds, [material.id])
  assert.equal((await user(root + '/entities/' + assetId)).materialIds, ids.join(','))
  calls.rejectCleanup = false
  await user(root + '/materials/batch-delete', 'POST', { ids: [material.id], confirmDetach: true })
  assert.equal((await user(root + '/entities/' + assetId)).materialIds, video.id)
  assert.equal(
    (await db.query('SELECT 1 FROM vector_record WHERE material_id=$1', [material.id])).rowCount,
    0,
  )
  console.log('通过：多物料关联、阻止跨项目、删除前确认、解除指定关联、向量清理')
  const source = { query: '上海', kind: 'web' }
  await user('/search/optimize', 'POST', { ...source, query: '  ' }, 400)
  const draft = await user('/search/optimize', 'POST', source)
  assert.equal(draft.keyword, '上海 南京路 历史街景')
  assert.equal(calls.search, 0)
  assert.equal((await user('/search')).total, 0)
  await user('/search', 'POST', { ...source, keyword: '  ' }, 400)
  assert.equal(calls.search, 0)
  const edited = '上海 南京路 老照片'
  const history = await user('/search', 'POST', { ...source, keyword: edited })
  assert.equal(history.query, source.query)
  assert.equal(history.keyword, edited)
  assert.equal(calls.lastQuery, edited)
  console.log('通过：优化不搜索、不写搜索历史，确认时使用编辑后的搜索词')
  assert.equal(history.results.length, 4)
  await api('/search/' + history.id, 'GET', undefined, 404)
  assert.deepEqual((await user('/search/' + history.id)).results, history.results)
  assert.equal(calls.search, 1)
  assert.equal(calls.optimize, 1)
  const request = { historyId: history.id, indexes: [0, 1], input: { target: 'materials', tags: ['网络'] } }
  await user(root + '/import', 'POST', { ...request, input: { target: 'entities', type: 'scene' } }, 400)
  await wait(await user(root + '/import', 'POST', request, 202))
  assert.equal((await user(root + '/materials?kind=link')).total, 2)
  const pictures = await user('/search', 'POST', { query: '制服', kind: 'image' })
  assert.equal((await user('/search/latest?kind=image')).row.id, pictures.id)
  assert.equal((await api('/search/latest?kind=image')).row, null)
  const original = await fetch(
    base +
      '/material-library/api/search/download?kind=image&url=' +
      encodeURIComponent(pictures.results[0].url),
    {
      headers: { cookie: 'auth-token=u1' },
    },
  )
  assert.equal(original.status, 200)
  assert.equal(original.headers.get('content-type'), 'image/png')
  assert.deepEqual(Buffer.from(await original.arrayBuffer()), pic)
  await wait(
    await user(
      root + '/import',
      'POST',
      { historyId: pictures.id, indexes: [0], input: { target: 'materials', tags: ['图片来源'] } },
      202,
    ),
  )
  const remoteImage = (await user(root + '/materials?kind=image')).items[0]
  assert.equal(remoteImage.createdBy, '小林')
  assert.equal(remoteImage.sourceUrl, 'https://example.org/scene.jpg')
  assert.equal(remoteImage.searchKeyword, '制服')
  sample('commons.mp4', '0x366f4a')
  const videos = await user('/search', 'POST', { query: '老上海', kind: 'video' })
  assert.equal(videos.results.length, 10)
  assert.equal(calls.search, 4, '国外不足后自动进行一轮国内检索')
  assert.match(calls.lastQuery, /视频 OR 素材/)
  assert.equal(
    videos.results.filter((v: { verification?: string }) => v.verification === 'verified').length,
    10,
  )
  assert.equal(
    videos.results.some((v: { url: string }) => v.url.includes('Missing')),
    false,
  )
  assert.equal(
    videos.results.some((v: { url: string }) => v.url.includes('/library')),
    false,
  )
  const extracted = videos.results.find(
    (v: { sourcePageUrl?: string }) => v.sourcePageUrl === 'https://example.org/history',
  )
  assert.equal(extracted.url, 'https://example.org/embedded.mp4')
  assert.equal(extracted.verification, 'verified')
  const platformIndex = videos.results.findIndex(
    (v: { acquisition?: string }) => v.acquisition === 'platform',
  )
  assert.ok(platformIndex >= 0)
  const beforePlatformInventory = calls.inventory
  const platformJob = await user(
    root + '/import',
    'POST',
    {
      historyId: videos.id,
      indexes: [platformIndex],
      input: { target: 'materials', name: 'B站街道', tags: ['平台视频'] },
    },
    202,
  )
  const platformItems = await wait(platformJob)
  assert.equal(platformItems[0].status, 'created')
  const platformMaterial = (await user(root + '/materials?keyword=' + encodeURIComponent('B站街道'))).items[0]
  assert.equal(platformMaterial.kind, 'video')
  assert.equal(platformMaterial.fileName, 'source.mp4')
  assert.equal(platformMaterial.sourcePageUrl, 'https://www.bilibili.com/video/BV1ab411c7XY/')
  assert.equal(platformMaterial.sourceType, 'tavily')
  assert.equal(platformMaterial.technical.width, 320)
  assert.equal(calls.inventory, beforePlatformInventory + 1)
  const materialsBeforeDirectDownload = (await user(root + '/materials')).total
  const directDownload = await user(
    '/search/download',
    'POST',
    { dramaId: first.id, historyId: videos.id, index: platformIndex },
    202,
  )
  const directStatus = await waitFor(async () => {
    const status = await user('/search/download-status?jobId=' + directDownload.jobId)
    return status.ready ? status : false
  }, '免入库平台下载')
  assert.equal(directStatus.status, 'completed')
  await user('/search/download?jobId=' + directDownload.jobId, 'GET', undefined, 302)
  await api('/search/download-status?jobId=' + directDownload.jobId, 'GET', undefined, 404)
  assert.ok(objects.has('/material-center/downloads/' + directDownload.jobId + '.mp4'))
  assert.equal((await user(root + '/materials')).total, materialsBeforeDirectDownload)
  assert.equal(calls.inventory, beforePlatformInventory + 1)
  const index = videos.results.indexOf(extracted)
  assert.equal(extracted.title, '上海城市记忆', '搜索结果的标题无需包含文件扩展名')
  await wait(
    await user(
      root + '/import',
      'POST',
      {
        historyId: videos.id,
        indexes: [index],
        input: { target: 'entities', type: 'scene', materialIds: remoteImage.id },
      },
      202,
    ),
  )
  const remoteAsset = (await user(root + '/entities?kind=video')).items[0]
  assert.equal(remoteAsset.sourceType, 'tavily')
  assert.equal(remoteAsset.technical.width, 320)
  assert.equal(remoteAsset.technical.height, 200)
  assert.equal(
    videos.results.some((v: { url: string; sourcePageUrl?: string }) =>
      [v.url, v.sourcePageUrl].some((url) => url?.includes('wikimedia.org')),
    ),
    false,
    'Commons 页面和直链都应在候选阶段被过滤',
  )
  const openIndex = videos.results.findIndex((v: { title: string }) => v.title === '开放街景影像')
  assert.ok(openIndex > 0)
  const beforeOpenInventory = calls.inventory
  const openJob = await user(
    root + '/import',
    'POST',
    {
      historyId: videos.id,
      indexes: [openIndex],
      input: { target: 'materials', name: '开放街景', tags: ['公开素材'] },
    },
    202,
  )
  const openItems = await wait(openJob)
  assert.equal(openItems[0].status, 'created')
  const openMaterial = (await user(root + '/materials?keyword=' + encodeURIComponent('开放街景'))).items[0]
  assert.equal(openMaterial.kind, 'video')
  assert.equal(openMaterial.fileName, 'resource.mp4')
  assert.equal(openMaterial.sourceUrl, 'https://example.org/open-video.mp4')
  assert.equal(openMaterial.sourceType, 'tavily')
  assert.equal(openMaterial.technical.rights, undefined)
  await user(root + '/materials/' + openMaterial.id + '/download', 'GET', undefined, 302)
  assert.equal(calls.inventory, beforeOpenInventory + 1)
  console.log('通过：Commons 候选过滤、普通直链入库及 OSS 下载')
  console.log('通过：搜索图片进入物料库、视频直链进入资产库、OSS 失败后原关联可恢复')
  const usage = await user('/usage')
  assert.ok(Number(usage.summary.costCNY) > 0)
  assert.equal(usage.total, calls.search + calls.optimize + calls.inventory + calls.embedding)
  calls.rejectVector = true
  const failed = await user(root + '/import', 'POST', file('fail.txt', Buffer.from('单独的文档')), 202)
  await wait(failed, 'failed')
  calls.rejectVector = false
  const initial = calls.inventory
  await user('/jobs/' + failed.jobId + '/retry', 'POST', undefined, 202)
  await wait(failed)
  assert.equal(initial, calls.inventory)
  calls.holdInventory = true
  const heldCount = calls.inventory
  const held = await user(
    root + '/import',
    'POST',
    file('中途取消.txt', Buffer.from('取消期间有盘点付费结果')),
    202,
  )
  await waitFor(async () => calls.inventory > heldCount, '等待盘点请求')
  const duringInventory = await user(root + '/materials?keyword=' + encodeURIComponent('中途取消.txt'))
  assert.equal(duringInventory.items[0].processingStatus, 'pending')
  await api('/jobs/' + held.jobId + '/cancel', 'POST')
  await waitFor(
    async () =>
      (await db.query('SELECT worker_id FROM material_job WHERE id=$1', [held.jobId])).rows[0].worker_id ===
      null,
    '释放取消的任务',
  )
  const interruptedRow = await db.query('SELECT processing_status FROM library_material WHERE file_name=$1', [
    '中途取消.txt',
  ])
  assert.equal(interruptedRow.rows[0].processing_status, 'failed')
  const afterFailure = await user(root + '/materials?keyword=' + encodeURIComponent('中途取消.txt'))
  assert.equal(afterFailure.items[0].processingStatus, 'failed')
  calls.holdInventory = false
  await api('/jobs/' + held.jobId + '/retry', 'POST', undefined, 202)
  await wait(held)
  assert.equal(calls.inventory, heldCount + 1)
  console.log('通过：心跳超时恢复、正在盘点时取消及重试、复用已付费结果')
  await api(root + '/users', 'PUT', { userIds: ['u2'] })
  await user(root + '/entities/' + assetId, 'GET', undefined, 403)
  await user(root + '/materials/' + video.id + '/download', 'GET', undefined, 403)
  assert.equal((await other(root + '/entities')).total, 2)
  const remaining = await api(root + '/materials')
  assert.ok(remaining.total > 0)
  await api(root, 'DELETE', emptyConfirmation, 409)
  const confirmation = { confirmName: first.name, materials: remaining.total, entities: 2 }
  await other(root, 'DELETE', confirmation, 403)
  const callsBeforeDelete = (await db.query('SELECT count(*) AS n FROM material_model_call')).rows[0].n
  const own = (key: string) => key.includes('/' + first.id + '/')
  assert.ok([...objects.keys()].some(own))
  const foreignKey = '/material-center/' + second.id + '/assets/test.png'
  objects.set(foreignKey, pic)
  calls.rejectCleanup = true
  await api(root, 'DELETE', confirmation)
  await api(root, 'GET', undefined, 403)
  assert.equal((await api(foreign)).id, second.id)
  assert.equal((await other('/access')).menuVisible, false)
  for (const table of ['library_material', 'library_entity', 'material_job', 'library_drama_permission']) {
    assert.equal((await db.query('SELECT 1 FROM ' + table + ' WHERE drama_id=$1', [first.id])).rowCount, 0)
  }
  assert.equal((await db.query('SELECT 1 FROM vector_record')).rowCount, 0)
  assert.equal((await db.query('SELECT 1 FROM material_job_item')).rowCount, 0)
  assert.equal((await db.query('SELECT count(*) AS n FROM material_model_call')).rows[0].n, callsBeforeDelete)
  await waitFor(
    async () => !!(await db.query('SELECT 1 FROM deleted_project_file WHERE retry_at > now()')).rowCount,
    '失败清理延后重试',
  )
  calls.rejectCleanup = false
  await waitFor(async () => {
    // 失败请求可能与本断言并发，再次延后 retry_at；等待期间持续放行到期清理。
    await db.query('UPDATE deleted_project_file SET retry_at=now()')
    return !(await db.query('SELECT 1 FROM deleted_project_file')).rowCount
  }, '重试文件清理')
  assert.equal([...objects.keys()].some(own), false)
  assert.ok(objects.has(foreignKey))
  console.log('通过：分辨率、管理员删除及确认、任务保护、项目隔离、文件清理重试')
  console.log('通过：搜索与历史隔离、批量入库、用量归属、失败仅续跑向量、撤销授权')
}).catch((e) => {
  console.error(e)
  process.exitCode = 1
})
