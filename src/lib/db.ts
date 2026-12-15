import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaClient } from '@/generated/prisma/client'
import { config, databaseUrl } from './config'

function connect() {
  const adapter = new PrismaPg(
    {
      connectionString: databaseUrl(),
      options: '-c timezone=UTC',
      max: config.database.poolSize,
      connectionTimeoutMillis: 10000,
    },
    { schema: config.database.schema },
  )
  return new PrismaClient({ adapter })
}
const globalDB = globalThis as typeof globalThis & { materialDb?: PrismaClient }
export const db = (globalDB.materialDb ??= connect())
