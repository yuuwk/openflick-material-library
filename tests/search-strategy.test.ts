import test from 'node:test'
import assert from 'node:assert/strict'
import {
  applyVideoRelevance,
  fallbackVideoSearchPlan,
  groundVideoSearchPlan,
  type SearchCandidate,
} from '../src/lib/search-strategy'
import { resultSchema, videoSearchRounds } from '../src/lib/search'
import { collectVideoSearchResults } from '../src/lib/search-runner'

function candidate(url: string, evidenceLevel: SearchCandidate['evidenceLevel']): SearchCandidate {
  return {
    title: '示例角色 精选',
    description: evidenceLevel === 'title' ? '' : '包含角色与作品关系的资料',
    url,
    kind: 'video',
    acquisition: 'platform',
    verification: 'verified',
    evidenceLevel,
  }
}

test('Agent 查询计划保留主题约束和原始查询，不过滤同实体排除词', () => {
  const plan = {
    ...fallbackVideoSearchPlan('示例角色'),
    entityType: 'fictional_character' as const,
    relatedWorks: ['示例作品'],
    negativeTerms: ['示例角色', '广告'],
    queries: ['示例角色 官方片段', '完全无关的漂移查询', '示例作品 深度解读'],
  }
  const grounded = groundVideoSearchPlan(plan)
  assert.deepEqual(grounded.queries, ['示例角色 官方片段', '示例作品 深度解读'])
  assert.deepEqual(grounded.negativeTerms, ['广告'])
  assert.deepEqual(
    videoSearchRounds('示例角色', grounded).map((round) => round.query),
    [...grounded.queries, '示例角色'],
  )
  assert.equal(videoSearchRounds('示例角色', grounded)[0].language, 'zh-cn')
  assert.deepEqual(groundVideoSearchPlan({ ...plan, queries: ['无关内容'] }).queries, [])
})

test('三个定向意图全部保留，不再被原始长句挤占', () => {
  const original = '某人物 影视名场面 戏曲表演选段 历史科普纪录片'
  const queries = ['某人物 影视名场面', '某人物 戏曲表演选段', '某人物 历史科普纪录片']
  const plan = groundVideoSearchPlan({ ...fallbackVideoSearchPlan(original), entity: '某人物', queries })
  assert.deepEqual(plan.queries, queries)
  assert.deepEqual(
    videoSearchRounds(original, plan).map((round) => round.query),
    queries,
  )
})

test('语义筛选不足 10 条时自动检索下一轮并回补', async () => {
  const plan = fallbackVideoSearchPlan('复合意图')
  const sizes = [3, 5, 6]
  const accepted = [2, 3, 10]
  const targets: number[] = []
  let retrievals = 0,
    judgments = 0
  const results = await collectVideoSearchResults({
    rounds: ['film', 'opera', 'history'],
    keyword: '复合意图',
    plan,
    retrieve: async (round, index) => {
      retrievals++
      return Array.from({ length: sizes[index] }, (_, item) =>
        candidate(`https://example.org/${round}/${item}`, 'metadata'),
      )
    },
    verify: async (candidates, target) => {
      targets.push(target)
      return candidates
    },
    judge: async (candidates) => candidates.slice(0, accepted[judgments++]),
  })
  assert.equal(retrievals, 3)
  assert.equal(judgments, 3)
  assert.deepEqual(targets, [14, 12, 9])
  assert.equal(results.length, 10)
})

test('第一轮复核达到 10 条后不再发起后续检索', async () => {
  let retrievals = 0
  const results = await collectVideoSearchResults({
    rounds: ['first', 'unused'],
    keyword: '明确查询',
    plan: fallbackVideoSearchPlan('明确查询'),
    retrieve: async (_round, index) => {
      retrievals++
      return Array.from({ length: 12 }, (_, item) =>
        candidate(`https://example.org/${index}/${item}`, 'metadata'),
      )
    },
    verify: async (candidates) => candidates,
    judge: async (candidates) => candidates,
  })
  assert.equal(results.length, 10)
  assert.equal(retrievals, 1)
})

test('批量复核拒绝标题蹭词和内容不符结果，不臆测标题画面', () => {
  const plan = { ...fallbackVideoSearchPlan('示例角色'), entityType: 'fictional_character' as const }
  const rows = [
    candidate('https://example.org/title-only', 'title'),
    { ...candidate('https://example.org/transcript', 'transcript'), evidenceText: '角色对白与剧情' },
    candidate('https://example.org/unrelated', 'metadata'),
    candidate('https://example.org/related', 'metadata'),
  ]
  const accepted = applyVideoRelevance(rows, plan, [
    { id: 'c0', score: 0.99, entityMatch: true, contentMatch: true, reason: '仅标题', evidence: 'title' },
    {
      id: 'c1',
      score: 0.91,
      entityMatch: true,
      contentMatch: true,
      reason: '字幕证实',
      evidence: 'transcript',
    },
    {
      id: 'c2',
      score: 0.88,
      entityMatch: true,
      contentMatch: false,
      reason: '正文无关',
      evidence: 'metadata',
    },
    {
      id: 'c3',
      score: 0.75,
      entityMatch: true,
      contentMatch: true,
      reason: '资料吻合',
      evidence: 'metadata',
    },
  ])
  assert.deepEqual(
    accepted.map((item) => item.url),
    ['https://example.org/transcript', 'https://example.org/related'],
  )
  const persisted = resultSchema.parse(accepted[0])
  assert.equal(persisted.evidenceLevel, 'transcript')
  assert.equal(persisted.relevanceScore, 0.91)
  assert.equal('evidenceText' in persisted, false)
})
