import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { DatabaseSync } from 'node:sqlite'
import { api } from '../server/api.ts'
import { Store } from '../server/store.ts'
import type { Person, Session, Workspace } from '../shared.ts'
import { ReleaseClient } from '@release-control/client'
const path = '/api/production/flags/express-checkout'
const stage = '/api/staging/flags/express-checkout'
const change = { expectedRevision: 3, percent: 70, reason: 'Test a larger cohort' }
const rollback = { expectedRevision: 3, toRevision: 2 }

async function setup(t: TestContext) {
  const service = api(':memory:')
  const server = service.app.listen(0, '127.0.0.1')
  t.after(() => {
    server.close()
    service.close()
  })
  await once(server, 'listening')
  const address = server.address()
  assert(address && typeof address === 'object')
  const origin = 'http://127.0.0.1:' + address.port
  async function call(path: string, token = '', input?: unknown) {
    return fetch(origin + path, {
      method: input === undefined ? 'GET' : 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    })
  }
  const login = async (person: Person) =>
    ((await (await call('/api/sessions', '', { person })).json()) as Session).token
  const workspace = async (token: string, env = 'production') =>
    (await (await call('/api/' + env, token)).json()) as Workspace
  return { origin, call, login, workspace }
}
test('server enforces roles on write, create and rollback independent of UI permissions', async (t) => {
  const { login, call, workspace } = await setup(t)
  const viewer = await login('noa'),
    dev = await login('teo')
  assert.equal((await call(path, '', change)).status, 401)
  assert.equal((await call('/api/sessions', '', { person: 'noa', role: 'Admin' })).status, 400)
  for (const token of [dev, viewer]) {
    assert.equal((await workspace(token)).canEdit, false)
    assert.equal((await call(path, token, change)).status, 403)
    assert.equal((await call(path, token, rollback)).status, 403)
    assert.equal((await call('/api/production/flags', token, {})).status, 403)
  }
  assert.equal((await call(stage, viewer, { ...change, expectedRevision: 2 })).status, 403)
  assert.equal((await call(stage, dev, { ...change, expectedRevision: 2 })).status, 201)
  assert.equal((await workspace(dev, 'staging')).flags[0].history[0].actor, 'teo')
  assert.equal((await workspace(viewer)).flags[0].history[0].percent, 35)
})
test('read credentials cannot cross environments or submit changes', async (t) => {
  const { login, call, workspace } = await setup(t)
  const token = await login('maya')
  const { readKey } = await workspace(token)
  assert.equal((await call('/sdk/staging', readKey)).status, 403)
  assert.equal((await call('/sdk/production', token)).status, 403)
  assert.equal((await call('/api/production', readKey)).status, 401)
  assert.equal((await call(path, readKey, change)).status, 401)
  const data = await (await call('/sdk/production', readKey)).json()
  assert.deepEqual(data.flags['express-checkout'], { percent: 35, revision: 3 })
  assert.equal(data.environment, 'production')
})
test('only one concurrent change can win against a given revision', async (t) => {
  const { call, login, workspace } = await setup(t)
  const token = await login('maya')
  const responses = await Promise.all([call(path, token, change), call(path, token, rollback)])
  assert.deepEqual(responses.map((x) => x.status).sort(), [201, 409])
  const current = await workspace(token)
  assert.equal(current.flags[0].history.length, 4)
  assert.equal(current.flags[0].history[0].revision, 4)
})
test('instant rollback appends a revision and online SDK sees it on refresh', async (t) => {
  const { call, login, origin, workspace } = await setup(t)
  const token = await login('maya')
  const before = await workspace(token)
  const sdk = new ReleaseClient({ environment: 'production', origin, readKey: before.readKey })
  assert(await sdk.refresh())
  assert(sdk.evaluate('express-checkout', 'customer-42').enabled)
  const restored = await call(path, token, rollback)
  assert.equal(restored.status, 201)
  assert(await sdk.refresh())
  const decision = sdk.evaluate('express-checkout', 'customer-42')
  assert.equal(decision.revision, 4)
  assert.equal(decision.enabled, false)
  const after = await workspace(token)
  assert.equal(after.generation, before.generation + 1)
  const [entry, ...history] = after.flags[0].history
  assert.deepEqual(history, before.flags[0].history)
  assert.equal(entry.restoredFrom, 2)
  assert.equal(entry.percent, 10)
  assert.equal((await call(path, token, rollback)).status, 409)
})
test('a partial HTTP 200 after rollback affects only the requesting SDK', async (t) => {
  const { call, login, origin, workspace } = await setup(t)
  const token = await login('maya')
  const { readKey } = await workspace(token)
  let partial = false
  const client = new ReleaseClient({
    origin,
    readKey,
    environment: 'production',
    fetcher: async (url, init) => {
      const headers = new Headers(init?.headers)
      if (partial) headers.set('X-Demo-Partial', '1')
      return fetch(url, { ...init, headers })
    },
  })
  assert(await client.refresh())
  assert.equal((await call(path, token, rollback)).status, 201)
  partial = true
  assert.equal(await client.refresh(), false)
  assert.deepEqual(client.lastFailure, { kind: 'invalid-snapshot', status: 200 })
  const cached = client.evaluate('express-checkout', 'customer-42')
  assert.equal(cached.source, 'cache')
  assert.equal(cached.revision, 3)
  const other = new ReleaseClient({ origin, readKey, environment: 'production' })
  assert(await other.refresh())
  assert.equal(other.evaluate('express-checkout', 'customer-42').revision, 4)
  partial = false
  assert(await client.refresh())
  assert.equal(client.lastFailure, undefined)
  assert.deepEqual(
    client.evaluate('express-checkout', 'customer-42'),
    other.evaluate('express-checkout', 'customer-42'),
  )
})
test('bad inputs and no-op changes leave no audit row', async (t) => {
  const { login, call, workspace } = await setup(t)
  const token = await login('maya')
  const before = await workspace(token)
  for (const input of [
    { ...change, percent: -2 },
    { ...change, percent: 3.5 },
    { ...change, reason: '  ' },
    { ...change, percent: 35 },
    { ...change, actor: 'teo' },
    { ...rollback, toRevision: 4 },
    { ...change, toRevision: 1 },
  ]) {
    assert.equal((await call(path, token, input)).status, 400)
  }
  assert.equal((await call('/api/missing', token)).status, 400)
  assert.equal((await call('/api/production/flags/missing', token, change)).status, 404)
  assert.deepEqual(await workspace(token), before)
})
test('new flags start at zero with unique keys per environment', async (t) => {
  const { login, call, workspace } = await setup(t)
  const token = await login('maya')
  const flag = {
    key: 'saved-addresses',
    name: 'Saved addresses',
    description: 'Offer saved destinations.',
  }
  const target = '/api/production/flags'
  const staging = await workspace(token, 'staging')
  assert.equal((await call(target, token, flag)).status, 201)
  assert.equal((await call(target, token, flag)).status, 409)
  assert.equal((await call(target, token, { ...flag, key: 'too many spaces' })).status, 400)
  assert.equal((await workspace(token)).flags.at(-1)?.history[0].percent, 0)
  assert.deepEqual(await workspace(token, 'staging'), staging)
  assert.equal((await call('/api/staging/flags', token, flag)).status, 201)
})
test('history survives a process restart and cannot be rewritten in place', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'release-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'app.db')
  const first = new Store(file)
  first.change('production', 'maya', 'express-checkout', rollback)
  const expected = first.workspace('production')
  first.close()
  const database = new DatabaseSync(file)
  assert.throws(() => database.exec('UPDATE revisions SET percent=37'), /Immutable revision/)
  assert.throws(() => database.exec('DELETE FROM revisions'), /Immutable revision/)
  database.close()
  const next = new Store(file)
  assert.deepEqual(next.workspace('production'), expected)
  assert.equal(next.snapshot('production').flags['express-checkout'].percent, 10)
  next.close()
})
