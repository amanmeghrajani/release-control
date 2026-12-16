export type Environment = 'production' | 'staging'
export type Rule = { percent: number; revision: number }
export type Snapshot = { environment: Environment; generation: number; flags: Record<string, Rule> }
export type ClientOptions = {
  origin: string
  environment: Environment
  readKey: string
  maxAgeMs?: number
  timeoutMs?: number
  fetcher?: typeof fetch
  now?: () => number
}
export type Decision = {
  enabled: boolean
  bucket: number
  revision: number | null
  percent: number | null
  source: 'snapshot' | 'cache' | 'default'
  reason: 'current' | 'unavailable' | 'no-snapshot' | 'expired' | 'unknown-flag' | 'missing-subject'
}

/** Version 1: UTF-8 JSON tuple, FNV-1a, then a 32-bit avalanche. Never hash the rollout percentage. */
export function bucketFor(environment: Environment, key: string, subject: string): number {
  const bytes = new TextEncoder().encode(JSON.stringify([environment, key, subject]))
  let h = 0x811c9dc5
  for (const byte of bytes) h = Math.imul(h ^ byte, 0x01000193)
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b)
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35)
  return ((h ^ (h >>> 16)) >>> 0) % 10_000
}

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}
function positive(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}
function validSnapshot(value: unknown, environment: Environment): value is Snapshot {
  if (
    !object(value) ||
    value.environment !== environment ||
    !positive(value.generation) ||
    !object(value.flags)
  )
    return false
  return Object.entries(value.flags).every(
    ([key, rule]) =>
      /^[a-z][a-z0-9-]{1,47}$/.test(key) &&
      object(rule) &&
      positive(rule.revision) &&
      typeof rule.percent === 'number' &&
      Number.isInteger(rule.percent) &&
      rule.percent >= 0 &&
      rule.percent <= 100,
  )
}
function sameRules(a: Snapshot, b: Snapshot) {
  if (Object.keys(a.flags).length !== Object.keys(b.flags).length) return false
  return Object.entries(a.flags).every(
    ([key, rule]) =>
      b.flags[key]?.percent === rule.percent && b.flags[key].revision === rule.revision,
  )
}

/** One instance per environment. Refresh performs I/O, evaluate is synchronous and local. */
export class ReleaseClient {
  private readonly config: Required<ClientOptions>
  private last?: { snapshot: Snapshot; at: number }
  private failed = false
  private pending?: Promise<boolean>
  constructor(options: ClientOptions) {
    const {
      origin,
      environment,
      readKey,
      maxAgeMs = 60_000,
      timeoutMs = 2000,
      fetcher = fetch,
      now = Date.now,
    } = options
    if (
      !['production', 'staging'].includes(environment) ||
      !readKey ||
      !positive(maxAgeMs) ||
      !positive(timeoutMs)
    )
      throw Error('Invalid SDK configuration')
    this.config = {
      environment,
      readKey,
      maxAgeMs,
      timeoutMs,
      fetcher,
      now,
      origin: new URL(origin).origin,
    }
  }
  refresh(): Promise<boolean> {
    if (!this.pending)
      this.pending = this.load().finally(() => {
        this.pending = undefined
      })
    return this.pending
  }
  private async load() {
    const { origin, environment, readKey, timeoutMs, fetcher, now } = this.config
    const abort = new AbortController()
    const timer = setTimeout(() => abort.abort(), timeoutMs)
    try {
      const response = await fetcher(origin + '/sdk/' + environment, {
        headers: { Authorization: 'Bearer ' + readKey },
        redirect: 'error',
        credentials: 'omit',
        cache: 'no-store',
        signal: abort.signal,
      })
      if (!response.ok) throw Error('Snapshot unavailable')
      const next: unknown = await response.json()
      if (!validSnapshot(next, environment)) throw Error('Invalid snapshot')
      const prior = this.last?.snapshot
      if (
        prior &&
        (next.generation < prior.generation ||
          (next.generation === prior.generation && !sameRules(next, prior)))
      )
        throw Error('Inconsistent snapshot')
      this.last = { snapshot: next, at: now() }
      this.failed = false
      return true
    } catch {
      // Failed refreshes must never extend the life of the last good snapshot.
      this.failed = true
      return false
    } finally {
      clearTimeout(timer)
    }
  }
  evaluate(key: string, subject: string, fallback = false): Decision {
    const { environment, maxAgeMs, now } = this.config
    const bucket = bucketFor(environment, key, subject)
    const useDefault = (reason: Decision['reason']): Decision => ({
      enabled: fallback,
      source: 'default',
      bucket,
      reason,
      percent: null,
      revision: null,
    })
    if (!subject.trim()) return useDefault('missing-subject')
    if (!this.last) return useDefault('no-snapshot')
    const age = now() - this.last.at
    if (age >= maxAgeMs || age < 0) return useDefault('expired')
    const { flags } = this.last.snapshot
    if (!Object.hasOwn(flags, key)) return useDefault('unknown-flag')
    const { revision, percent } = flags[key]
    return {
      bucket,
      enabled: bucket < percent * 100,
      revision,
      percent,
      source: this.failed ? 'cache' : 'snapshot',
      reason: this.failed ? 'unavailable' : 'current',
    }
  }
}
