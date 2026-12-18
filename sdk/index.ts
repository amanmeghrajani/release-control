export type Environment = 'production' | 'staging'
export type Rule = { percent: number; revision: number }
export type Snapshot = { environment: Environment; generation: number; flags: Record<string, Rule> }
export type RefreshFailure =
  | { kind: 'network' | 'clock' }
  | { kind: 'timeout'; timeoutMs: number }
  | { kind: 'http' | 'invalid-snapshot'; status: number }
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
  reason:
    | 'current'
    | 'unavailable'
    | 'invalid-snapshot'
    | 'no-snapshot'
    | 'expired'
    | 'unknown-flag'
    | 'missing-subject'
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
  // The service appends one row for each revision, starting at 1 for every flag.
  // If a rule went missing in transit, the totals must disagree even on a cold start.
  let revisions = 0
  for (const [key, rule] of Object.entries(value.flags)) {
    if (
      !/^[a-z][a-z0-9-]{1,47}$/.test(key) ||
      !object(rule) ||
      !positive(rule.revision) ||
      typeof rule.percent !== 'number' ||
      !Number.isInteger(rule.percent) ||
      rule.percent < 0 ||
      rule.percent > 100
    )
      return false
    revisions += rule.revision
  }
  return revisions === value.generation
}
function follows(prior: Snapshot, next: Snapshot) {
  if (next.generation < prior.generation) return false
  // No flag deletion or revision rewrites. A rollback itself has a new revision.
  return Object.entries(prior.flags).every(([key, rule]) => {
    if (!Object.hasOwn(next.flags, key)) return false
    const candidate = next.flags[key]
    return (
      candidate.revision > rule.revision ||
      (candidate.revision === rule.revision && candidate.percent === rule.percent)
    )
  })
}

/** One instance per environment. Refresh performs I/O, evaluate is synchronous and local. */
export class ReleaseClient {
  private readonly config: Required<ClientOptions>
  private last?: { snapshot: Snapshot; at: number; observed: number; expired: boolean }
  private failure?: RefreshFailure
  get lastFailure(): Readonly<RefreshFailure> | undefined {
    return this.failure
  }
  /** Milliseconds this snapshot can still be used, including during an outage. */
  get cacheRemainingMs() {
    const last = this.last
    if (!last || last.expired) return 0
    const time = this.config.now()
    const left = this.config.maxAgeMs - (time - last.at)
    // Expire permanently on clock regression. Keep the revision floor for the next refresh.
    if (!Number.isFinite(time) || time < last.observed || left <= 0) {
      last.expired = true
      return 0
    }
    last.observed = time
    return left
  }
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
      !positive(timeoutMs) ||
      timeoutMs > 2_147_483_647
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
  // This step can finish after the deadline. It cannot publish a result or mutate the cache.
  private async read(signal: AbortSignal) {
    const { origin, environment, readKey, fetcher } = this.config
    const response = await fetcher(origin + '/sdk/' + environment, {
      headers: { Authorization: 'Bearer ' + readKey },
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
      signal,
    })
    if (signal.aborted || !response.ok) {
      void response.body?.cancel().catch(() => {})
      return { ok: false, status: response.status, next: null }
    }
    const next: unknown = await response.json().catch((err) => {
      if (err instanceof SyntaxError) return null
      throw err
    })
    return { ok: true, status: response.status, next }
  }
  private async load() {
    const { environment, timeoutMs, now } = this.config
    const abort = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const deadline = new Promise<null>((resolve) => {
      timer = setTimeout(() => {
        // Settle first. The transport may ignore cancellation or reject immediately.
        resolve(null)
        abort.abort()
      }, timeoutMs)
    })
    try {
      const response = await Promise.race([this.read(abort.signal), deadline])
      if (!response) {
        this.failure = { kind: 'timeout', timeoutMs }
        return false
      }
      if (!response.ok) {
        this.failure = { kind: 'http', status: response.status }
        return false
      }
      const { next } = response
      const prior = this.last?.snapshot
      if (!validSnapshot(next, environment) || (prior && !follows(prior, next))) {
        this.failure = { kind: 'invalid-snapshot', status: response.status }
        return false
      }
      const at = now()
      if (!Number.isFinite(at)) {
        if (this.last) this.last.expired = true
        this.failure = { kind: 'clock' }
        return false
      }
      this.last = { snapshot: next, at, observed: at, expired: false }
      this.failure = undefined
      return true
    } catch {
      // Failed refreshes must never extend the life of the last good snapshot.
      this.failure = { kind: 'network' }
      return false
    } finally {
      clearTimeout(timer)
    }
  }
  evaluate(key: string, subject: string, fallback = false): Decision {
    const { environment } = this.config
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
    if (!this.cacheRemainingMs) return useDefault('expired')
    const { flags } = this.last.snapshot
    if (!Object.hasOwn(flags, key)) return useDefault('unknown-flag')
    const { revision, percent } = flags[key]
    return {
      bucket,
      enabled: bucket < percent * 100,
      revision,
      percent,
      source: this.failure ? 'cache' : 'snapshot',
      reason:
        this.failure?.kind === 'invalid-snapshot'
          ? 'invalid-snapshot'
          : this.failure
            ? 'unavailable'
            : 'current',
    }
  }
}
