import test from 'node:test'
import assert from 'node:assert/strict'
import { archiveEntryValues } from '../src/components/archive-entries'
import { archiveEntrySchema } from '../src/lib/material-library/contracts'

test('未展开的 ZIP 资产使用默认角色类型并通过服务端契约', () => {
  const options = archiveEntryValues({ path: '角色/正面.png', sizeBytes: 1 }, undefined, 'entities')
  assert.equal(options.type, 'character')
  assert.equal(options.applicableEpisodes, '-1')
  assert.doesNotThrow(() => archiveEntrySchema.parse(options))
})

test('未展开的 ZIP 物料不附加资产类型', () => {
  const options = archiveEntryValues({ path: '文档/说明.txt', sizeBytes: 1 }, undefined, 'materials')
  assert.equal(options.type, undefined)
  assert.equal(options.applicableEpisodes, null)
  assert.doesNotThrow(() => archiveEntrySchema.parse(options))
})
