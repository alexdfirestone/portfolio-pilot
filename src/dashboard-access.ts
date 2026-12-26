// An authenticated reverse proxy must protect the preview. Host and Origin
// checks restrict browser requests but do not authenticate the caller.
export function dashboardAccess(request: Request, previewOrigin = process.env.PILOT_WEB_ORIGIN) {
  const { headers, method } = request
  const host = headers.get('host')
  if (!host || headers.get('x-pilot') !== '1') return false

  const local = /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host)
  const expected = (local ? 'http://' : 'https://') + host
  if (!local && expected !== previewOrigin) return false

  const origin = headers.get('origin')
  if (origin !== null && origin !== expected) return false
  if (method === 'GET') return true
  return (
    (local || origin === expected) &&
    headers.get('content-type')?.split(';')[0] === 'application/json'
  )
}
