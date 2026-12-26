import test from 'node:test'
import assert from 'node:assert/strict'
import { dashboardAccess } from '../src/dashboard-access.ts'

const host = 'pilot.example.com'
const preview = 'https://' + host

function access(host: string, method = 'GET', origin?: string, configured = preview, marker = '1') {
  const headers = new Headers({ host, 'x-pilot': marker, 'content-type': 'application/json' })
  if (origin) headers.set('origin', origin)
  return dashboardAccess(
    new Request('http://127.0.0.1/api/scenarios', { method, headers }),
    configured,
  )
}

test('dashboard accepts loopback or an explicitly configured preview', () => {
  assert.ok(access('127.0.0.1:3001'))
  assert.ok(access('localhost:3001', 'PUT', 'http://localhost:3001'))
  assert.ok(access(host))
  assert.ok(access(host, 'DELETE', preview))
  assert.ok(!access(host, 'GET', undefined, ''))
  assert.ok(!access(host, 'GET', undefined, preview, ''))
  assert.ok(!access(host + '.example.org'))
})
test('preview mutations require an exact HTTPS origin', () => {
  assert.ok(!access(host, 'POST'))
  assert.ok(!access(host, 'PUT', 'http://' + host))
  assert.ok(!access(host, 'DELETE', 'https://other.example.com'))
  assert.ok(!access('127.0.0.1:3001', 'POST', preview))
})
