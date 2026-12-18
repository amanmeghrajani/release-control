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

test('a partial response cannot seed a cold cache or renew a warm one', async () => {
  const { client, at, set } = fixture()
  const partial = { ...snapshot(10, 4), generation: 6 }
  set(partial)
  assert.equal(await client.refresh(), false)
  assert.equal(client.evaluate(key, id).reason, 'no-snapshot')
  set(snapshot())
  assert(await client.refresh())
  at(95)
  set(partial)
  assert.equal(await client.refresh(), false)
  assert.equal(client.evaluate(key, id).revision, 3)
  assert.equal(client.evaluate(key, id).reason, 'invalid-snapshot')
  at(110)
  assert.equal(client.evaluate(key, id).reason, 'expired')
  assert.equal(client.evaluate(key, id).enabled, false)
  set(snapshot(10, 4))
  assert(await client.refresh())
  assert.equal(client.evaluate(key, id).revision, 4)
})

test('a higher generation cannot hide rewritten, regressed or removed flags', async () => {
  const { client, set } = fixture()
  const pair = (revision: number, percent: number, other: number) => ({
    environment: 'production',
    generation: revision + other,
    flags: {
      [key]: { revision, percent },
      'saved-baskets': { revision: other, percent: 100 },
    },
  })
  set(pair(3, 35, 2))
  assert(await client.refresh())
  for (const bad of [pair(3, 0, 3), pair(2, 10, 4), snapshot(0, 6)]) {
    set(bad)
    assert.equal(await client.refresh(), false)
    assert.equal(client.evaluate(key, id).enabled, true)
    assert.equal(client.evaluate('saved-baskets', id).revision, 2)
  }
  // A real rollback advances the revision even when it reduces the exposure.
  set(pair(4, 10, 5))
  assert(await client.refresh())
  assert.equal(client.evaluate(key, id).enabled, false)
  assert.equal(client.evaluate('saved-baskets', id).revision, 5)
})

test('valid snapshots may add a flag and skip intermediate generations', async () => {
  const { client, set } = fixture()
  assert(await client.refresh())
  set({
    ...snapshot(),
    generation: 8,
    flags: { 'new-key': { revision: 5, percent: 70 }, ...snapshot().flags },
  })
  assert(await client.refresh())
  assert.equal(client.evaluate('new-key', id).percent, 70)
  assert.equal(client.evaluate(key, id).revision, 3)
  assert(await client.refresh())
})
test('a cooperative fetch gets an abort signal and a timeout diagnostic', async () => {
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
  assert.deepEqual(client.lastFailure, { kind: 'timeout', timeoutMs: 15 })
  stalled = false
  assert(await client.refresh())
  assert.equal(client.evaluate(key, id).source, 'snapshot')
})

for (const step of ['headers', 'body'] as const) {
  test('late ' + step + ' cannot block a retry or replace the recovered snapshot', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    let release!: () => void
    let signal!: AbortSignal
    let calls = 0
    let time = 0
    const client = new ReleaseClient({
      environment: 'production',
      origin: 'http://localhost',
      readKey: 'sample',
      timeoutMs: 20,
      maxAgeMs: 100,
      now: () => time,
      fetcher: async (_, options) => {
        calls++
        if (calls === 1) return Response.json(snapshot())
        if (calls > 2) return Response.json(snapshot(10, 4))
        signal = options!.signal!
        // Deliberately ignore cancellation. The late rules pass generation checks.
        const late = snapshot(100, 5)
        if (step === 'headers')
          return new Promise<Response>((resolve) => {
            release = () => resolve(Response.json(late))
          })
        const bytes = new TextEncoder().encode(JSON.stringify(late))
        return new Response(
          new ReadableStream({
            start(stream) {
              stream.enqueue(bytes.slice(0, 1))
              release = () => {
                stream.enqueue(bytes.slice(1))
                stream.close()
              }
            },
          }),
        )
      },
    })
    assert(await client.refresh())
    time = 99
    const inflight = client.refresh()
    assert.equal(client.refresh(), inflight)
    let settled: boolean | undefined
    void inflight.then((result) => {
      settled = result
    })
    await new Promise<void>((resolve) => setImmediate(resolve))
    t.mock.timers.tick(19)
    assert.equal(signal.aborted, false)
    assert.equal(settled, undefined)
    t.mock.timers.tick(1)
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert(signal.aborted)
    assert.equal(settled, false)
    assert.deepEqual(client.lastFailure, { kind: 'timeout', timeoutMs: 20 })
    assert.equal(client.evaluate(key, id).source, 'cache')
    assert.equal(client.cacheRemainingMs, 1)
    time = 100
    assert.equal(client.evaluate(key, id).reason, 'expired')
    assert(await client.refresh())
    assert.equal(calls, 3)
    time = 125
    release()
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.equal(client.lastFailure, undefined)
    assert.equal(client.evaluate(key, id).revision, 4)
    assert.equal(client.evaluate(key, id).enabled, false)
    assert.equal(client.cacheRemainingMs, 75)
  })
}

test('clock changes cannot revive expired rules or erase the revision floor', async () => {
  const { client, at, set } = fixture()
  assert(await client.refresh())
  for (const invalid of [110, Number.NaN, 7]) {
    at(invalid)
    assert.equal(client.evaluate(key, id).reason, 'expired')
    at(10)
    assert.equal(client.evaluate(key, id).reason, 'expired')
    set(snapshot(0, 2))
    assert.equal(await client.refresh(), false)
    assert.equal(client.cacheRemainingMs, 0)
    set(snapshot())
    assert(await client.refresh())
    assert.equal(client.cacheRemainingMs, 100)
  }
})

test('a rejected request before the deadline remains a network failure', async () => {
  const client = new ReleaseClient({
    environment: 'production',
    origin: 'http://localhost',
    readKey: 'sample',
    fetcher: async () => {
      throw Error('offline')
    },
  })
  assert.equal(await client.refresh(), false)
  assert.deepEqual(client.lastFailure, { kind: 'network' })
  assert.equal(client.evaluate(key, id).reason, 'no-snapshot')
})

test('an invalid clock cannot stamp a new snapshot or extend a previous one', async () => {
  const { client, at, set } = fixture()
  assert(await client.refresh())
  at(Number.NaN)
  set(snapshot(10, 4))
  assert.equal(await client.refresh(), false)
  assert.deepEqual(client.lastFailure, { kind: 'clock' })
  at(11)
  assert.equal(client.evaluate(key, id).reason, 'expired')
  assert(await client.refresh())
  assert.equal(client.evaluate(key, id).revision, 4)
})

test('reject timeout values beyond the platform timer range', () => {
  for (const timeoutMs of [-1, 0, 2.5, 2_147_483_648])
    assert.throws(
      () =>
        new ReleaseClient({
          origin: 'http://localhost',
          readKey: 'sample',
          environment: 'staging',
          timeoutMs,
        }),
      /Invalid SDK configuration/,
    )
})

test('invalid JSON and an HTTP failure expose distinct diagnostics and keep the same cache', async () => {
  let response = Response.json(snapshot())
  const client = new ReleaseClient({
    environment: 'production',
    origin: 'http://localhost',
    readKey: 'sample',
    fetcher: async () => response,
  })
  assert(await client.refresh())
  response = new Response('{')
  assert.equal(await client.refresh(), false)
  assert.deepEqual(client.lastFailure, { kind: 'invalid-snapshot', status: 200 })
  assert.equal(client.evaluate(key, id).reason, 'invalid-snapshot')
  response = new Response(null, { status: 503 })
  assert.equal(await client.refresh(), false)
  assert.deepEqual(client.lastFailure, { kind: 'http', status: 503 })
  assert.equal(client.evaluate(key, id).reason, 'unavailable')
  assert.equal(client.evaluate(key, id).revision, 3)
})
