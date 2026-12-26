import { hosted, hostedRequest } from '../../../../src/hosted'
import { dashboardAccess } from '../../../../src/dashboard-access'
import { z } from 'zod'
import { scenarios, scenarioId, revision } from '../../../../src/scenario-store'
import { Problem } from '../../../../src/portfolio'

export const dynamic = 'force-dynamic'
async function route(req: Request) {
  if (hosted()) return hostedRequest(req)
  if (!dashboardAccess(req))
    return Response.json({ error: 'Dashboard access denied' }, { status: 403 })
  const db = scenarios()
  try {
    const body = req.method === 'GET' ? null : await req.json()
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
