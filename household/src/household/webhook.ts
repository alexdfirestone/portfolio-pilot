import { createHash, timingSafeEqual } from 'node:crypto'
import { decodeProtectedHeader, errors, importJWK, jwtVerify } from 'jose'
import { z } from 'zod'
import { plaid, PlaidError, type Settings } from './plaid.ts'
import { Problem } from '../money.ts'

const event = z.object({
  environment: z.string().optional(),
  item_id: z.string().optional(),
  webhook_type: z.string(),
  webhook_code: z.string(),
})
export type PlaidEvent = z.infer<typeof event>

export async function verifyWebhook(request: Request, config: Settings, send = fetch) {
  const denied = new Problem(401, 'Invalid webhook')
  const token = request.headers.get('plaid-verification')
  if (!token || token.length > 4096) throw denied
  const bytes = Buffer.from(await request.arrayBuffer())
  if (bytes.length > 131072) throw new Problem(413, 'Payload too large')
  try {
    const { alg, kid } = decodeProtectedHeader(token)
    if (alg !== 'ES256' || !kid || kid.length > 128) throw denied
    // Only trust keys returned by the configured Plaid API, never a URL from the JWT.
    const { key } = await plaid(config, send).verificationKey(kid)
    if (key.kid !== kid || key.expired_at !== null) throw denied
    const { payload } = await jwtVerify(token, await importJWK(key), {
      algorithms: ['ES256'],
      maxTokenAge: 300,
    })
    const digest = payload.request_body_sha256
    if (typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest)) throw denied
    if (!timingSafeEqual(createHash('sha256').update(bytes).digest(), Buffer.from(digest, 'hex')))
      throw denied
  } catch (error) {
    if (
      error instanceof errors.JOSEError ||
      (error instanceof PlaidError && error.code === 'INVALID_FIELD')
    )
      throw denied
    throw error
  }
  const data = event.parse(JSON.parse(bytes.toString('utf8')))
  if (data.environment && data.environment !== config.environment) throw denied
  return data
}
