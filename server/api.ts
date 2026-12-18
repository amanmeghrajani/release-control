import { randomBytes } from 'node:crypto'
import express, { type ErrorRequestHandler, type Request } from 'express'
import { z } from 'zod'
import type { Environment } from '@release-control/client'
import { people, type Person } from '../shared.ts'
import { Problem, Store } from './store.ts'

const env = z.enum(['production', 'staging'])
const identity = z.object({ person: z.enum(['maya', 'teo', 'noa']) }).strict()
const key = z.string().regex(/^[a-z][a-z0-9-]{1,47}$/)
const flag = z
  .object({
    key,
    name: z.string().trim().min(2).max(52),
    description: z.string().trim().min(3).max(140),
  })
  .strict()
const version = z.number().int().positive()
const change = z.union([
  z
    .object({
      expectedRevision: version,
      percent: z.number().int().min(0).max(100),
      reason: z.string().trim().min(3).max(120),
    })
    .strict(),
  z.object({ expectedRevision: version, toRevision: version }).strict(),
])

function parse<T>(schema: z.ZodType<T>, raw: unknown) {
  const result = schema.safeParse(raw)
  if (!result.success) throw new Problem(400, 'Check the request fields and values.')
  return result.data
}
function canEdit(person: Person, environment: Environment) {
  const role = people[person].role
  return role === 'Admin' || (role === 'Developer' && environment === 'staging')
}

export function api(path: string) {
  const app = express(),
    store = new Store(path)
  const token = () => randomBytes(32).toString('base64url')
  const keys = { production: token(), staging: token() }
  const sessions = new Map<string, Person>()
  // Fixed demo identities receive process-local tokens, separate from scoped read credentials.
  const userTokens = { maya: token(), teo: token(), noa: token() }
  for (const [person, value] of Object.entries(userTokens))
    sessions.set('Bearer ' + value, person as Person)
  function authorize(req: Request, environment: Environment, edit = false) {
    const actor = sessions.get(req.get('authorization') ?? '')
    if (!actor) throw new Problem(401, 'Select a demo identity to continue.')
    if (edit && !canEdit(actor, environment))
      throw new Problem(403, 'Your role cannot change this environment.')
    return actor
  }
  app.disable('x-powered-by')
  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Cache-Control': 'no-store',
      'Content-Security-Policy':
        "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
    })
    if (req.method === 'POST' && !req.is('application/json')) throw new Problem(415, 'Send JSON.')
    if (req.get('sec-fetch-site') === 'cross-site') throw new Problem(403, 'Use the local app.')
    next()
  })
  app.use(express.json({ limit: '8kb' }))
  app.post('/api/sessions', (req, res) => {
    const { person } = parse(identity, req.body)
    res.json({ person, token: userTokens[person] })
  })
  app.get('/api/:environment', (req, res) => {
    const environment = parse(env, req.params.environment)
    const actor = authorize(req, environment)
    res.json({
      ...store.workspace(environment),
      canEdit: canEdit(actor, environment),
      readKey: keys[environment],
    })
  })
  app.post('/api/:environment/flags', (req, res) => {
    const environment = parse(env, req.params.environment)
    const actor = authorize(req, environment, true)
    res.status(201).json(store.create(environment, actor, parse(flag, req.body)))
  })
  app.post('/api/:environment/flags/:key', (req, res) => {
    const environment = parse(env, req.params.environment)
    const actor = authorize(req, environment, true)
    res
      .status(201)
      .json(store.change(environment, actor, parse(key, req.params.key), parse(change, req.body)))
  })
  app.get('/sdk/:environment', (req, res) => {
    const environment = parse(env, req.params.environment)
    if (req.get('authorization') !== 'Bearer ' + keys[environment])
      throw new Problem(403, 'Wrong read key.')
    // Fault injection affects this SDK request only. Other clients keep refreshing.
    if (req.get('x-demo-outage') === '1') throw new Problem(503, 'Snapshot service unavailable.')
    const snapshot = store.snapshot(environment)
    // Omit one rule but leave the journal count intact. Never mutate the store.
    if (req.get('x-demo-partial') === '1') delete snapshot.flags['express-checkout']
    if (req.get('x-demo-stall') === '1') {
      // Successful headers and a partial JSON object, then silence past the SDK deadline.
      const json = JSON.stringify(snapshot)
      res.type('json').write(json.slice(0, 1))
      const resume = setTimeout(() => res.end(json.slice(1)), 4000)
      res.once('close', () => clearTimeout(resume))
      return
    }
    res.json(snapshot)
  })
  app.use(express.static('dist'))
  const error: ErrorRequestHandler = (err, _req, res, _next) => {
    if (err instanceof Problem) res.status(err.code).json({ error: err.message })
    else if (err?.type === 'entity.parse.failed' || err?.type === 'entity.too.large')
      res.status(400).json({ error: 'Invalid request body.' })
    else res.status(500).json({ error: 'Unexpected server error.' })
  }
  app.use(error)
  return { app, close: () => store.close() }
}
