import { z } from 'zod'
import { scenarios, scenarioId, revision } from '../../../../src/scenario-store'
import { Problem } from '../../../../src/portfolio'

export const dynamic = 'force-dynamic'
async function route(req: Request) {
  const host = req.headers.get('host')
  const origin = req.headers.get('origin')
  if (
    !host ||
    !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host) ||
    (origin && origin !== 'http://' + host) ||
    req.headers.get('x-pilot') !== '1'
  )
    return new Response(null, { status: 403 })
  const body = req.method === 'GET' ? null : await req.json()
  const db = scenarios()
  try {
    let result
    switch (req.method) {
      case 'GET': {
        const id = new URL(req.url).searchParams.get('id')
        result = id ? db.get(scenarioId.parse(id)) : db.list()
        break
      }
      case 'POST':
        result = db.create(body)
        break
      case 'PUT':
        result = db.update(body)
        break
      case 'DELETE':
        result = db.delete(scenarioId.parse(body.id), revision.parse(body.revision))
        break
    }
    return Response.json(result, { headers: { 'Cache-Control': 'no-store' } })
  } catch (e) {
    const error =
      e instanceof z.ZodError
        ? e.issues[0].message
        : e instanceof Error
          ? e.message
          : 'Invalid input'
    return Response.json({ error }, { status: e instanceof Problem ? e.status : 400 })
  } finally {
    db.close()
  }
}
export { route as GET, route as PUT, route as POST, route as DELETE }
