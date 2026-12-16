import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bucketFor, ReleaseClient, type Environment } from '@release-control/client'
const key = 'express-checkout',
  id = 'customer-42'
const snapshot = (percent = 35, generation = 3, environment: Environment = 'production') => ({
  environment,
  generation,
  flags: { [key]: { revision: generation, percent } },
})
function fixture() {
  let time = 10
  let data: unknown = snapshot()
  let status = 200
  let requests = 0
  const client = new ReleaseClient({
    origin: 'http://localhost',
    environment: 'production',
    readKey: 'sample',
    maxAgeMs: 100,
    now: () => time,
    fetcher: async (url, opts) => {
      requests++
      assert.equal(url, 'http://localhost/sdk/production')
      assert.equal(new Headers(opts?.headers).get('Authorization'), 'Bearer sample')
      return Response.json(data, { status })
    },
  })
  return {
    client,
    requests: () => requests,
    set: (value: unknown) => {
      data = value
    },
    at: (t: number) => {
      time = t
    },
    fail: () => {
      status = 503
    },
  }
}
test('stable UTF-8 test vectors and unambiguous environment scoping', () => {
  assert.equal(bucketFor('production', key, id), 2519)
  assert.equal(bucketFor('staging', key, id), 1600)
  assert.equal(bucketFor('production', key, 'café'), 2051)
  assert.notEqual(bucketFor('production', 'ab', 'c:d'), bucketFor('production', 'ab:c', 'd'))
})
test('a rollout only adds customers, including the two boundary settings', async () => {
  const { client, set } = fixture()
  const members = Array.from({ length: 1000 }, (_, i) => 'acct-' + i)
  let prior = new Set<string>()
  for (const [index, percent] of [0, 10, 35, 100].entries()) {
    set(snapshot(percent, index + 1))
    assert(await client.refresh())
    const next = new Set(members.filter((user) => client.evaluate(key, user).enabled))
    for (const user of prior) assert(next.has(user))
    if (percent === 0) assert.equal(next.size, 0)
    if (percent === 100) assert.equal(next.size, 1000)
    prior = next
  }
})
test('concurrent refreshes coalesce and evaluation never fetches', async () => {
  const { client, requests } = fixture()
  assert((await Promise.all(Array.from({ length: 20 }, () => client.refresh()))).every(Boolean))
  for (let i = 0; i < 2000; i++) client.evaluate(key, 'account-' + i)
  assert.equal(requests(), 1)
})
test('failed refreshes do not renew the cached snapshot, exact expiration uses caller default', async () => {
  const { client, at, fail } = fixture()
  assert.equal(client.evaluate(key, id, true).enabled, true)
  assert.equal(client.evaluate(key, id).source, 'default')
  assert(await client.refresh())
  assert.equal(client.evaluate(key, id).enabled, true)
  at(109)
  fail()
  assert.equal(await client.refresh(), false)
  assert.equal(client.evaluate(key, id).source, 'cache')
  assert.equal(client.evaluate(key, id).enabled, true)
  at(110)
  assert.equal(client.evaluate(key, id).enabled, false)
  assert.equal(client.evaluate(key, id, true).reason, 'expired')
  at(5)
  assert.equal(client.evaluate(key, id).reason, 'expired')
})
test('invalid rules, wrong environments and stale generations leave the entire cached snapshot intact', async () => {
  const { client, set } = fixture()
  assert(await client.refresh())
  for (const bad of [
    snapshot(-1, 4),
    snapshot(100.1, 5),
    snapshot(20, 4, 'staging'),
    snapshot(0, 2),
    snapshot(0, 3),
    { ...snapshot(), flags: [] },
    null,
  ]) {
    set(bad)
    assert.equal(await client.refresh(), false)
    assert.equal(client.evaluate(key, id).percent, 35)
    assert.equal(client.evaluate(key, id).source, 'cache')
  }
  set(snapshot(10, 4))
  assert(await client.refresh())
  assert.equal(client.evaluate(key, id).enabled, false)
  assert.equal(client.evaluate(key, id).source, 'snapshot')
})
test('unknown flags and empty subjects honor the default even when fully enabled', async () => {
  const { client, set } = fixture()
  set(snapshot(100))
  assert(await client.refresh())
  assert.equal(client.evaluate('constructor', id, true).reason, 'unknown-flag')
  assert.equal(client.evaluate('toString', id).enabled, false)
  assert.equal(client.evaluate(key, ' ').reason, 'missing-subject')
  assert.equal(client.evaluate(key, ' ').enabled, false)
})
test('timeout cancels a stalled fetch and a later refresh can succeed', async () => {
  let stalled = true
  const client = new ReleaseClient({
    origin: 'http://localhost',
    environment: 'production',
    readKey: 'sample',
    timeoutMs: 15,
    fetcher: (_, opts) => {
      if (!stalled) return Promise.resolve(Response.json(snapshot()))
      return new Promise<Response>((_, reject) =>
        opts!.signal!.addEventListener('abort', () => reject(Error('aborted'))),
      )
    },
  })
  assert.equal(await client.refresh(), false)
  assert.equal(client.evaluate(key, id).source, 'default')
  stalled = false
  assert(await client.refresh())
  assert.equal(client.evaluate(key, id).source, 'snapshot')
})
