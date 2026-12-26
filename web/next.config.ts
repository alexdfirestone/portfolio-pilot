import path from 'node:path'
import type { NextConfig } from 'next'
const config: NextConfig = {
  devIndicators: false,
  poweredByHeader: false,
  serverExternalPackages: ['fastify', 'pg', '@simplewebauthn/server'],
  turbopack: { root: path.resolve(__dirname, '..') },
  outputFileTracingRoot: path.resolve(__dirname, '..'),
  outputFileTracingExcludes: { '/*': ['../data/**/*', './data/**/*'] },
}
export default config
