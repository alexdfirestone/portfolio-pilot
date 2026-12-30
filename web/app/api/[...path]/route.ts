import { auth } from '@clerk/nextjs/server'
import { hosted, hostedRequest } from '../../../../src/hosted'
import { dashboardAccess } from '../../../../src/dashboard-access'
export const maxDuration = 300
// Forward only this dashboard's API surface. Credentials stay on the server.
const routes: Record<string, RegExp> = {
  GET: /^(health|portfolio|summary|runs(\/[\da-f-]{36})?)$/,
  POST: /^(preview|deposits|runs\/[\da-f-]{36}\/reconcile)$/,
  PUT: /^portfolio$/,
}
async function proxy(request: Request) {
  if (hosted()) return hostedRequest(request, undefined, async () => (await auth()).userId)
  const url = new URL(request.url)
  const path = url.pathname.slice('/api/'.length)
  if (!dashboardAccess(request))
    return Response.json({ error: 'Dashboard access denied' }, { status: 403 })
  if (!routes[request.method].test(path)) return new Response(null, { status: 404 })
  const headers = new Headers()
  const key = request.headers.get('idempotency-key')
  if (key) headers.set('idempotency-key', key)
  if (request.method !== 'GET') headers.set('content-type', 'application/json')
  try {
    const response = await fetch(
      'http://127.0.0.1:' + Number(process.env.PILOT_API_PORT || 3000) + '/' + path + url.search,
      {
        method: request.method,
        headers,
        body: request.method === 'GET' ? undefined : await request.text(),
        cache: 'no-store',
        redirect: 'error',
      },
    )
    return new Response(response.body, {
      status: response.status,
      headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    })
  } catch {
    return Response.json(
      { error: 'Portfolio API unavailable. Start the backend and retry.' },
      { status: 503 },
    )
  }
}
export { proxy as GET, proxy as POST, proxy as PUT }
