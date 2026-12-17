import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { parse } from 'yaml'
import { z } from 'zod'

const positive = z.coerce.number().int().positive()
const text = z.string().trim()
const provider = z.object({ baseUrl: text.url(), apiKey: text, timeout: positive })
const rate = z.number().nonnegative()
const schema = z.object({
  database: z.object({
    host: text,
    port: positive,
    username: text,
    password: z.string(),
    database: text,
    schema: z.literal('public'),
    ssl: z.boolean(),
    poolSize: positive,
  }),
  snowflake: z.object({
    datacenterId: z.coerce.number().int().min(0).max(31),
    workerId: z.union([z.literal(''), z.coerce.number().int().min(0).max(31)]),
    epoch: positive,
  }),
  openflick: z.object({
    baseUrl: text,
    additionalOrigins: z
      .array(
        text.url().refine((v) => /^https?:\/\//.test(v) && new URL(v).origin === v, '请填写完整站点 origin'),
      )
      .default([]),
    internalBaseUrl: text,
    authPath: text,
    serviceSecret: text,
    timeout: positive,
  }),
  oss: z.object({
    region: text,
    endpoint: text,
    bucket: text,
    accessKeyId: text,
    accessKeySecret: text,
    prefix: text.regex(/^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*\/$/),
    signedUrlExpireSeconds: positive,
  }),
  tavily: provider.extend({ searchDepth: z.enum(['basic', 'advanced']), maxResults: positive.max(20) }),
  vision: provider.extend({ model: text.min(1), maxOutputTokens: positive }),
  embedding: provider.extend({ model: text.min(1), dimensions: z.literal(768) }),
  pricing: z.object({
    tavilyPerCall: rate,
    visionInputPerMillion: rate,
    visionOutputPerMillion: rate,
    embeddingInputPerMillion: rate,
  }),
  worker: z
    .object({
      enabled: z.boolean(),
      concurrency: positive.max(4),
      pollIntervalMs: positive,
      heartbeatSeconds: positive,
      leaseTimeoutSeconds: positive,
      maxAttempts: positive,
    })
    .refine((v) => v.heartbeatSeconds * 2 < v.leaseTimeoutSeconds),
  media: z.object({ ffmpegPath: text, ffprobePath: text, tempDirectory: text }),
  platformResolver: z.object({
    enabled: z.boolean(),
    ytDlpPath: z.string().trim().max(4096),
    timeoutSeconds: positive.max(3600),
    maxDurationSeconds: positive.max(21600),
  }),
  upload: z.object({
    maxImageSizeMB: positive,
    maxVideoSizeMB: positive,
    maxDocumentSizeMB: positive,
    maxZipSizeMB: positive,
  }),
})
export const profile = z
  .enum(['dev', 'test', 'prod'])
  .parse(process.env.APP_PROFILE || (process.env.NODE_ENV === 'production' ? 'prod' : 'dev'))
function readConfig() {
  const values: Record<string, Record<string, unknown>> = {}
  for (const name of ['application', 'application-' + profile, 'application-' + profile + '.local']) {
    const file = resolve(process.cwd(), 'configs', name + '.yaml')
    if (name.endsWith('.local') && !existsSync(file)) continue
    const fields = parse(readFileSync(file, 'utf8')) as Record<string, Record<string, unknown>>
    for (const [group, options] of Object.entries(fields ?? {})) {
      values[group] ??= {}
      for (const [key, value] of Object.entries(options)) {
        const match = typeof value === 'string' && /^\$\{([A-Z0-9_]+)\}$/.exec(value)
        values[group][key] = match ? (process.env[match[1]] ?? '') : value
      }
    }
  }
  return schema.parse(values)
}
export const config = readConfig()
export function databaseUrl() {
  const db = config.database
  const url = new URL(
    process.env.DATABASE_URL ||
      'postgresql://' +
        encodeURIComponent(db.username) +
        ':' +
        encodeURIComponent(db.password) +
        '@' +
        db.host +
        ':' +
        db.port +
        '/' +
        db.database,
  )
  if (db.ssl && !url.searchParams.has('sslmode')) url.searchParams.set('sslmode', 'verify-full')
  url.searchParams.set('schema', db.schema)
  return url.toString()
}
