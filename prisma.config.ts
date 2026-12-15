import 'dotenv/config'
import { defineConfig } from 'prisma/config'
import { databaseUrl } from './src/lib/config'
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: databaseUrl() },
})
