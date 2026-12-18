import test from 'node:test'
import assert from 'node:assert/strict'
import { toggleEpisode } from '../src/components/episode-input'
import { episodesSchema, hasEpisode } from '../src/lib/material-library/contracts'

test('分集选择排序、移除，与全集互斥', () => {
  assert.deepEqual(toggleEpisode([4], 2), [2, 4])
  assert.deepEqual(toggleEpisode([2, 4], 2), [4])
  assert.deepEqual(toggleEpisode([-1], 3), [3])
  assert.deepEqual(toggleEpisode([2, 4], -1), [-1])
  assert.deepEqual(toggleEpisode([1], 1), [])
})

test('全局素材匹配当前及任意未来集数，普通素材只匹配明确列出的集数', () => {
  const specific = episodesSchema.parse('3,1,3,2')
  assert.equal(specific, '1,2,3')
  for (const episode of [1, 2, 3, 4, 99]) assert.equal(hasEpisode('-1', episode), true)
  assert.equal(hasEpisode(specific, 1), true)
  assert.equal(hasEpisode(specific, 2), true)
  assert.equal(hasEpisode(specific, 3), true)
  assert.equal(hasEpisode(specific, 4), false)
  assert.equal(hasEpisode(null, 4), false)
})
