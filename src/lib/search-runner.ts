import type { SearchCandidate, VideoSearchPlan } from './search-strategy'
import {
  diversifyVideoResults,
  mergeVideoResults,
  rankVideoResults,
  videoCandidateKey,
} from './video-discovery'

export async function collectVideoSearchResults<Round>(options: {
  rounds: Round[]
  keyword: string
  plan: VideoSearchPlan
  retrieve: (round: Round, index: number) => Promise<SearchCandidate[]>
  verify: (candidates: SearchCandidate[], target: number) => Promise<SearchCandidate[]>
  judge: (candidates: SearchCandidate[]) => Promise<SearchCandidate[]>
}) {
  const { rounds, keyword, plan, retrieve, verify, judge } = options
  const attempted = new Set<string>()
  let results: SearchCandidate[] = []
  for (let index = 0; index < rounds.length && results.length < 10; index++) {
    const found = await retrieve(rounds[index], index)
    const fresh = mergeVideoResults(found).filter((item) => {
      const key = videoCandidateKey(item.url)
      if (attempted.has(key)) return false
      attempted.add(key)
      return true
    })
    if (!fresh.length) continue
    const ranked = rankVideoResults(fresh, keyword, plan)
    const verified = await verify(ranked, Math.min(14, 10 - results.length + 4))
    if (!verified.length) continue
    const judged = await judge(rankVideoResults(verified, keyword, plan))
    results = mergeVideoResults(results, judged)
  }
  return diversifyVideoResults(rankVideoResults(results, keyword, plan)).slice(0, 10)
}
