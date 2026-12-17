import type { SearchResult } from './search'
import { entityFocusedPlan, type SearchCandidate, type VideoSearchPlan } from './search-strategy'
import { probeMedia, publicUrl, readPublicHtml, readPublicText } from './material-library/download'
import { probePlatformVideo, videoPlatform, type PlatformVideoProbe } from './material-library/video-page'

const entities: Record<string, string> = { amp: '&', apos: "'", gt: '>', lt: '<', quot: '"' }
function decode(value: string) {
  return value.replace(/&(#x[\da-f]+|#\d+|amp|apos|gt|lt|quot);/gi, (match, name: string) => {
    if (name[0] !== '#') return entities[name.toLowerCase()] ?? match
    const radix = name[1]?.toLowerCase() === 'x' ? 16 : 10
    const code = Number.parseInt(name.slice(radix === 16 ? 2 : 1), radix)
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match
  })
}
function attributes(tag: string) {
  const result: Record<string, string> = {}
  const pattern = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g
  for (let match = pattern.exec(tag); match; match = pattern.exec(tag)) {
    const [, name, double, single, bare] = match
    result[name.toLowerCase()] = decode(double ?? single ?? bare ?? '')
  }
  return result
}
function jsonVideoUrls(value: unknown, output: string[], depth = 0) {
  if (depth > 8 || output.length >= 10 || !value || typeof value !== 'object') return
  if (Array.isArray(value)) {
    for (const item of value.slice(0, 20)) jsonVideoUrls(item, output, depth + 1)
    return
  }
  const row = value as Record<string, unknown>
  const type = Array.isArray(row['@type']) ? row['@type'] : [row['@type']]
  if (type.includes('VideoObject') && typeof row.contentUrl === 'string') output.push(row.contentUrl)
  for (const item of Object.values(row).slice(0, 30)) jsonVideoUrls(item, output, depth + 1)
}
export function videoUrlsFromHtml(html: string, baseUrl: string) {
  const candidates: string[] = []
  for (const match of html.matchAll(/<meta\b[^>]*>/gi)) {
    const attrs = attributes(match[0])
    const property = (attrs.property || attrs.name || '').toLowerCase()
    if (['og:video', 'og:video:url', 'og:video:secure_url', 'twitter:player:stream'].includes(property))
      if (attrs.content) candidates.push(attrs.content)
  }
  for (const match of html.matchAll(/<(?:video|source)\b[^>]*>/gi)) {
    const attrs = attributes(match[0])
    if (attrs.src && (match[0].startsWith('<video') || !attrs.type || attrs.type.startsWith('video/')))
      candidates.push(attrs.src)
  }
  for (const match of html.matchAll(
    /<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi,
  )) {
    if (match[1].length > 300_000) continue
    try {
      jsonVideoUrls(JSON.parse(match[1]), candidates)
    } catch {}
  }
  const output: string[] = [],
    seen = new Set<string>()
  for (const candidate of candidates) {
    try {
      const url = new URL(candidate, baseUrl).href
      if (!seen.has(url)) {
        seen.add(url)
        output.push(url)
      }
      if (output.length >= 3) break
    } catch {}
  }
  return output
}
export function videoCandidateKey(value: string) {
  try {
    const url = new URL(value)
    url.hash = ''
    for (const key of [...url.searchParams.keys()])
      if (/^(utm_|fbclid$|gclid$)/i.test(key)) url.searchParams.delete(key)
    return url.href
  } catch {
    return value
  }
}
export function mergeVideoResults(...groups: SearchCandidate[][]) {
  const output: SearchCandidate[] = [],
    indexes = new Map<string, number>()
  for (const candidate of groups.flat()) {
    const key = videoCandidateKey(candidate.url)
    const existing = indexes.get(key)
    if (existing === undefined) {
      indexes.set(key, output.length)
      output.push(candidate)
    }
  }
  return output
}
function sourceGroup(item: SearchResult) {
  if (item.acquisition === 'platform') return videoPlatform(item.sourcePageUrl ?? item.url) ?? 'generic'
  try {
    return new URL(item.sourcePageUrl ?? item.url).hostname.replace(/^www\./, '')
  } catch {
    return 'other'
  }
}
export function diversifyVideoResults(results: SearchCandidate[]) {
  const first: SearchCandidate[] = [],
    deferred: SearchCandidate[] = [],
    counts = new Map<string, number>()
  for (const item of results) {
    const group = sourceGroup(item),
      count = counts.get(group) ?? 0
    if (count < 2) first.push(item)
    else deferred.push(item)
    counts.set(group, count + 1)
  }
  return [...first, ...deferred]
}
function queryTerms(query: string) {
  const normalized = query.toLowerCase(),
    terms = new Set<string>(normalized.match(/[a-z0-9]{2,}/g) ?? [])
  for (const sequence of normalized.match(/[一-鿿]{2,}/g) ?? []) {
    if (!['视频', '素材', '实拍', '高清', '片段'].includes(sequence)) terms.add(sequence)
    for (let index = 0; index < sequence.length - 1; index++) {
      const term = sequence.slice(index, index + 2)
      if (!['视频', '素材', '实拍', '高清', '片段'].includes(term)) terms.add(term)
    }
  }
  return terms
}
export function rankVideoResults(results: SearchCandidate[], query: string, plan?: VideoSearchPlan) {
  const terms = queryTerms(query),
    full = query.trim().toLowerCase(),
    positive = plan ? [plan.entity, ...plan.aliases, ...plan.relatedWorks, ...plan.positiveTerms] : [],
    authority = plan?.authorityHints ?? [],
    negative = plan?.negativeTerms ?? []
  return results
    .map((item, index) => {
      const text = [
        item.title,
        item.description,
        item.channel,
        ...(item.tags ?? []),
        ...(item.chapters ?? []),
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
      let score = full && text.includes(full) ? 100 : 0
      for (const term of terms) if (text.includes(term)) score += term.length > 2 ? 8 : 2
      for (const term of positive) {
        const value = term.toLowerCase()
        if (value && text.includes(value)) score += term === plan?.entity ? 60 : 18
      }
      for (const term of authority) if (term && text.includes(term.toLowerCase())) score += 4
      for (const term of negative) if (term && text.includes(term.toLowerCase())) score -= 120
      score += (item.searchScore ?? 0) * 20 + (item.relevanceScore ?? 0) * 200
      return { item, index, score }
    })
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map(({ item }) => item)
}
function mergedDescription(metadata: string, snippet: string) {
  const parts = [...new Set([metadata.trim(), snippet.trim()].filter(Boolean))]
  return parts.join('\n').slice(0, 3000)
}
function platformResult(
  candidate: SearchCandidate,
  metadata: PlatformVideoProbe,
  changes: Partial<SearchCandidate>,
): SearchCandidate {
  const description = mergedDescription(metadata.description, candidate.description)
  const evidenceLevel =
    metadata.description || metadata.channel || metadata.tags.length || metadata.chapters.length
      ? 'metadata'
      : description
        ? 'snippet'
        : 'title'
  return {
    ...candidate,
    ...changes,
    title: metadata.title || candidate.title,
    description,
    ...(metadata.channel ? { channel: metadata.channel } : {}),
    ...(metadata.tags.length ? { tags: metadata.tags } : {}),
    ...(metadata.chapters.length ? { chapters: metadata.chapters } : {}),
    ...(metadata.durationSeconds ? { durationSeconds: metadata.durationSeconds } : {}),
    evidenceLevel,
  }
}
function needsTranscript(metadata: PlatformVideoProbe, plan?: VideoSearchPlan) {
  if (!metadata.caption || !plan || !entityFocusedPlan(plan)) return false
  const content = [metadata.description, metadata.channel, ...metadata.tags, ...metadata.chapters]
    .join(' ')
    .toLowerCase()
  const terms = [plan.entity, ...plan.aliases, ...plan.relatedWorks, ...plan.positiveTerms]
  return !terms.some((term) => term && content.includes(term.toLowerCase()))
}
function transcriptText(value: string) {
  const lines = value
    .replace(/<[^>]+>/g, ' ')
    .split(/\r?\n/)
    .map((line) => decode(line.replace(/\s+/g, ' ').trim()))
    .filter(
      (line) =>
        line &&
        line !== 'WEBVTT' &&
        !/^\d+$/.test(line) &&
        !line.includes('-->') &&
        !/^(NOTE|STYLE|REGION)\b/.test(line),
    )
  const unique = lines.filter((line, index) => line !== lines[index - 1])
  return unique.join('\n').slice(0, 12000)
}
async function verifyOne(
  candidate: SearchCandidate,
  requestSignal: AbortSignal,
  stopSignal: AbortSignal,
  plan: VideoSearchPlan | undefined,
  timeoutMs: number,
): Promise<SearchCandidate | null> {
  if (candidate.provider === 'commons') return null
  const timeout = AbortSignal.timeout(timeoutMs),
    combined = AbortSignal.any([requestSignal, stopSignal, timeout])
  try {
    if (candidate.acquisition === 'commons') return null
    if (candidate.acquisition === 'platform') {
      const metadata = await probePlatformVideo(candidate.url, combined)
      let evidenceText = ''
      if (needsTranscript(metadata, plan) && metadata.caption)
        evidenceText = await readPublicText(metadata.caption.url, combined)
          .then(transcriptText)
          .catch(() => '')
      const result = platformResult(candidate, metadata, {
        kind: 'video',
        verification: 'verified',
        provider: candidate.provider ?? 'tavily',
      })
      return evidenceText ? { ...result, evidenceLevel: 'transcript', evidenceText } : result
    }
    if (candidate.acquisition === 'direct') {
      try {
        await probeMedia(candidate.url, 'video', combined)
        return {
          ...candidate,
          kind: 'video',
          verification: 'verified',
          provider: candidate.provider ?? 'tavily',
          evidenceLevel: candidate.description ? 'snippet' : 'title',
        }
      } catch {}
    } else {
      const page = await readPublicHtml(candidate.url, combined)
      for (const media of videoUrlsFromHtml(page.html, page.url)) {
        try {
          publicUrl(media)
          await probeMedia(media, 'video', combined)
          return {
            ...candidate,
            url: media,
            kind: 'video',
            acquisition: 'direct',
            verification: 'verified',
            provider: candidate.provider ?? 'tavily',
            sourcePageUrl: page.url,
            evidenceLevel: candidate.description ? 'snippet' : 'title',
          }
        } catch {}
      }
    }
    const metadata = await probePlatformVideo(candidate.url, combined)
    let evidenceText = ''
    if (needsTranscript(metadata, plan) && metadata.caption)
      evidenceText = await readPublicText(metadata.caption.url, combined)
        .then(transcriptText)
        .catch(() => '')
    const result = platformResult(candidate, metadata, {
      kind: 'video',
      acquisition: 'platform',
      verification: 'verified',
      provider: candidate.provider ?? 'tavily',
      sourcePageUrl: candidate.sourcePageUrl ?? candidate.url,
    })
    return evidenceText ? { ...result, evidenceLevel: 'transcript', evidenceText } : result
  } catch (error) {
    if (requestSignal.aborted || stopSignal.aborted) throw error
    return null
  }
}
type VerificationCacheEntry = { expires: number; result: SearchCandidate | null }
const verificationCache = new Map<string, VerificationCacheEntry>()
export function resetVideoVerificationCache() {
  verificationCache.clear()
}
async function verifyCached(
  candidate: SearchCandidate,
  requestSignal: AbortSignal,
  stopSignal: AbortSignal,
  plan: VideoSearchPlan | undefined,
  timeoutMs: number,
) {
  const context = plan
    ? [plan.entity, ...plan.aliases, ...plan.relatedWorks, ...plan.positiveTerms].join('|').toLowerCase()
    : ''
  const key = JSON.stringify(['v2', videoCandidateKey(candidate.url), candidate.acquisition, context])
  const cached = verificationCache.get(key)
  if (cached && cached.expires > Date.now())
    return cached.result ? { ...cached.result, searchScore: candidate.searchScore } : null
  if (cached) verificationCache.delete(key)
  const result = await verifyOne(candidate, requestSignal, stopSignal, plan, timeoutMs)
  if (verificationCache.size >= 500) verificationCache.delete(verificationCache.keys().next().value!)
  verificationCache.set(key, { result, expires: Date.now() + (result ? 300_000 : 30_000) })
  return result
}
export async function verifyVideos(
  results: SearchCandidate[],
  signal = new AbortController().signal,
  options: { target?: number; plan?: VideoSearchPlan; candidateTimeoutMs?: number } = {},
) {
  const target = Math.min(options.target ?? Number.POSITIVE_INFINITY, results.length)
  if (target <= 0) return []
  const output = new Map<number, SearchCandidate>()
  const stop = new AbortController()
  let cursor = 0,
    inFlight = 0
  async function worker() {
    while (cursor < results.length && output.size + inFlight < target) {
      const index = cursor++
      inFlight++
      try {
        const result = await verifyCached(
          results[index],
          signal,
          stop.signal,
          options.plan,
          options.candidateTimeoutMs ?? 20000,
        )
        if (result) {
          output.set(index, result)
          if (output.size >= target) stop.abort()
        }
      } catch (error) {
        if (signal.aborted) throw error
        if (stop.signal.aborted) return
        throw error
      } finally {
        inFlight--
      }
    }
  }
  await Promise.all(Array.from({ length: 4 }, worker))
  return [...output.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, result]) => result)
    .slice(0, target)
}
