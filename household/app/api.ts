export async function request<T>(path: string, body?: unknown): Promise<T> {
  const headers = new Headers({ 'x-household': '1' })
  if (body) headers.set('content-type', 'application/json')
  const res = await fetch('/api/' + path, {
    method: body ? 'POST' : 'GET',
    headers,
    body: JSON.stringify(body),
    cache: 'no-store',
  })
  if (res.status === 401) window.dispatchEvent(new Event('household-expired'))
  const data = await res.json()
  if (!res.ok) throw Error(data.issues?.[0]?.message ?? data.error ?? 'Could not load Household')
  return data
}

export const money = (n: number | string) =>
  Number(n).toLocaleString('en-US', { style: 'currency', currency: 'USD' })
export const percent = (n: number) => Number(n.toFixed(2)) + '%'
export const palette = [
  '#117867',
  '#53b49e',
  '#89b7d6',
  '#a09bd8',
  '#f2b977',
  '#de8e96',
  '#4e80b5',
  '#a4ba69',
]
