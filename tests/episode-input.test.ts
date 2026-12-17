import test from 'node:test'
import assert from 'node:assert/strict'
import { sanitizeEpisodesInput } from '../src/components/episode-input'
import { episodesSchema, hasEpisode } from '../src/lib/material-library/contracts'

test('适用集数输入只保留数字、英文逗号和现有全局标记', () => {
  assert.equal(sanitizeEpisodesInput('1，2, 3'), '1,2,3')
  assert.equal(sanitizeEpisodesInput('1,a,2;;3'), '1,23')
  assert.equal(sanitizeEpisodesInput(',,1,,2,'), '1,2,')
  assert.equal(sanitizeEpisodesInput('-1'), '-1')
  assert.equal(sanitizeEpisodesInput('-'), '-')
  assert.equal(sanitizeEpisodesInput('-2'), '-2')
  assert.equal(episodesSchema.safeParse('-2').success, false)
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
