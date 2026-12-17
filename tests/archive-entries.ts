import assert from 'node:assert/strict'
import JSZip from 'jszip'
import { fixture, api, file, sample, waitFor } from './fixture'

fixture(async (db, startWorker) => {
  const project = await api('/dramas', 'POST', { name: 'ZIP 逐项配置' }, 201)
  const root = '/dramas/' + project.id
  const worker = startWorker()
  async function wait(jobId: string, expected = 'completed') {
    const job = await waitFor(async () => {
      if (worker.exitCode !== null) throw new Error('Worker 退出')
      const row = (await db.query('SELECT status, error FROM material_job WHERE id=$1', [jobId])).rows[0]
      return row && !['queued', 'running'].includes(row.status) && row
    }, '等待 ZIP 入库')
    assert.equal(job.status, expected, JSON.stringify(job))
  }

  const documents = new JSZip()
  documents.file('目录/第一份.txt', '第一份正文')
  documents.file('第二份.txt', '第二份正文')
  const materialEntries = [
    {
      path: '目录/第一份.txt',
      name: '人工名称一',
      referenceUse: 1,
      applicableEpisodes: '2,1',
      tags: ['人工一'],
      remark: '第一份备注',
    },
    {
      path: '第二份.txt',
      name: '人工名称二',
      referenceUse: 2,
      applicableEpisodes: '-1',
      tags: ['人工二'],
      remark: '第二份备注',
    },
  ]
  const materialJob = await api(
    root + '/import',
    'POST',
    file('物料.zip', await documents.generateAsync({ type: 'nodebuffer' }), {
      archiveEntries: materialEntries,
    }),
    202,
  )
  await wait(materialJob.jobId)
  for (const entry of materialEntries) {
    const result = await api(root + '/materials?keyword=' + encodeURIComponent(entry.name))
    assert.equal(result.total, 1)
    const row = result.items[0]
    assert.equal(row.name, entry.name)
    assert.equal(row.referenceUse, entry.referenceUse)
    assert.equal(row.applicableEpisodes, entry.applicableEpisodes === '-1' ? '-1' : '1,2')
    assert.equal(row.remark, entry.remark)
    assert.ok(row.tags.includes(entry.tags[0]))
    assert.ok(row.tags.includes('建筑'), 'AI 标签应合并而非覆盖')
  }

  const assets = new JSZip()
  assets.file('角色/正面.png', sample('角色.png'))
  assets.file('场景/街道.png', sample('场景.png', '0x628b75'))
  assets.file('说明.txt', '不应成为资产')
  const materialId = (await api(root + '/materials')).items[0].id
  const assetJob = await api(
    root + '/import',
    'POST',
    file('资产.zip', await assets.generateAsync({ type: 'nodebuffer' }), {
      target: 'entities',
      materialIds: materialId,
      archiveEntries: [
        {
          path: '角色/正面.png',
          name: '主角色',
          type: 'character',
          applicableEpisodes: '1',
          tags: ['角色标签'],
        },
        {
          path: '场景/街道.png',
          name: '主场景',
          type: 'scene',
          applicableEpisodes: '-1',
          tags: ['场景标签'],
        },
      ],
    }),
    202,
  )
  await wait(assetJob.jobId)
  assert.equal(
    (await db.query("SELECT 1 FROM material_job_item WHERE job_id=$1 AND status='skipped'", [assetJob.jobId]))
      .rowCount,
    1,
  )
  const assetList = await api(root + '/entities')
  assert.equal(assetList.total, 2)
  const character = assetList.items.find((item: { name: string }) => item.name === '主角色')
  const scene = assetList.items.find((item: { name: string }) => item.name === '主场景')
  assert.equal(character.type, 'character')
  assert.equal(character.applicableEpisodes, '1')
  assert.deepEqual(character.tags, ['角色标签'])
  assert.equal(character.materialIds, materialId)
  assert.equal(scene.type, 'scene')
  assert.equal(scene.applicableEpisodes, '-1')
  assert.deepEqual(scene.tags, ['场景标签'])

  await api(
    root + '/import',
    'POST',
    file('普通.txt', Buffer.from('普通文件'), { archiveEntries: materialEntries }),
    400,
  )
  const mismatched = await api(
    root + '/import',
    'POST',
    file('物料.zip', await documents.generateAsync({ type: 'nodebuffer' }), {
      archiveEntries: [{ ...materialEntries[0], path: '不存在.png' }],
    }),
    202,
  )
  await wait(mismatched.jobId, 'failed')
  assert.match(
    (await db.query('SELECT error FROM material_job WHERE id=$1', [mismatched.jobId])).rows[0].error,
    /清单与逐项配置不一致/,
  )
  console.log('通过：物料/资产 ZIP 逐项参数、人工与 AI 标签合并、路径防篡改和非 ZIP 校验')
}).catch((error) => {
  console.error(error)
  process.exitCode = 1
})
