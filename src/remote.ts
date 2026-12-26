import type { Saved } from './scenario.ts'

export function remotePilot(origin: string, token: string) {
  if (new URL(origin).origin !== origin || !origin.startsWith('https://') || token.length < 32)
    throw Error('Set PILOT_REMOTE_ORIGIN to an HTTPS origin and supply PILOT_AGENT_TOKEN')
  async function call(path: string, method = 'GET', body?: object) {
    const response = await fetch(origin + '/api/' + path, {
      method,
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(60000),
    })
    const data = await response.json()
    if (!response.ok) throw Error(data.error ?? 'Hosted access failed')
    return data
  }
  return {
    call,
    list: () => call('scenarios'),
    get: (id: string): Promise<Saved> => call('scenarios?id=' + id),
    create: (scenario: object) => call('scenarios', 'POST', scenario),
    update: (input: Saved) => call('scenarios', 'PUT', input),
    delete: (id: string, revision: number) => call('scenarios', 'DELETE', { id, revision }),
    close: () => {},
  }
}
