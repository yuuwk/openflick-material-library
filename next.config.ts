import type { NextConfig } from 'next'
const config: NextConfig = {
  basePath: '/material-library',
  poweredByHeader: false,
  devIndicators: false,
  serverExternalPackages: ['ali-oss', 'pg', '@prisma/adapter-pg', 'undici', 'yauzl', 'yaml'],
  experimental: { cpus: 3 },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'no-referrer' },
          { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
        ],
      },
    ]
  },
}
export default config
