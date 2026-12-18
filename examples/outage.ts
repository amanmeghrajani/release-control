import { once } from 'node:events'
import assert from 'node:assert/strict'
import { ReleaseClient, type Decision } from '@release-control/client'
import { api } from '../server/api.ts'

// A real HTTP service, isolated from any local demo state.
const service = api(':memory:')
const server = service.app.listen(0, '127.0.0.1')
await once(server, 'listening')
try {
  const address = server.address()
  assert(address && typeof address === 'object')
  const origin = 'http://127.0.0.1:' + address.port
  const session = await fetch(origin + '/api/sessions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ person: 'maya' }),
  }).then((r) => r.json())
  const headers = { Authorization: 'Bearer ' + session.token, 'content-type': 'application/json' }
  const { readKey } = await fetch(origin + '/api/production', { headers }).then((r) => r.json())
  let offline = false,
    partial = false,
    stalled = false,
    time = 0
  const options = {
    origin,
    environment: 'production' as const,
    readKey,
    now: () => time,
    maxAgeMs: 60_000,
    fetcher: (url: RequestInfo | URL, init?: RequestInit) => {
      const h = new Headers(init?.headers)
      if (offline) h.set('X-Demo-Outage', '1')
      if (partial) h.set('X-Demo-Partial', '1')
      if (stalled) h.set('X-Demo-Stall', '1')
      return fetch(url, { ...init, headers: h })
    },
  }
  const client = new ReleaseClient(options)
  const key = 'express-checkout',
    subject = 'customer-42'
  const results: (Decision & { stage: string })[] = []
  async function sample(stage: string, sdk = client) {
    await sdk.refresh()
    results.push({ stage, ...sdk.evaluate(key, subject) })
  }
  await sample('Before outage')
  offline = true
  const rollback = await fetch(origin + '/api/production/flags/' + key, {
    method: 'POST',
    headers,
    body: JSON.stringify({ expectedRevision: 3, toRevision: 2 }),
  })
  assert.equal(rollback.status, 201)
  await sample('Rollback during 503')
  await sample('Cold start during 503', new ReleaseClient(options))
  offline = false
  partial = true
  time += 59_000
  await sample('Incomplete 200 at 59s')
  assert.deepEqual(client.lastFailure, { kind: 'invalid-snapshot', status: 200 })
  partial = false
  stalled = true
  await sample('Stalled response at 59s')
  assert.deepEqual(client.lastFailure, { kind: 'timeout', timeoutMs: 2000 })
  assert.equal(client.cacheRemainingMs, 1000)
  time += 1_000
  stalled = false
  offline = true
  await sample('60s later (test clock)')
  offline = false
  await sample('Reconnected')
  console.table(results)
  assert.deepEqual(
    results.map((r) => [r.source, r.enabled, r.revision]),
    [
      ['snapshot', true, 3],
      ['cache', true, 3],
      ['default', false, null],
      ['cache', true, 3],
      ['cache', true, 3],
      ['default', false, null],
      ['snapshot', false, 4],
    ],
  )
} finally {
  server.close()
  service.close()
}
