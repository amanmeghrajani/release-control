import { useEffect, useMemo, useRef, useState } from 'react'
import { ReleaseClient, type Environment } from '@release-control/client'
import type { Workspace } from '../shared'

export class ApiFailure extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}
export async function request<T>(
  path: string,
  token?: string,
  input?: object,
  signal?: AbortSignal,
): Promise<T> {
  const res = await fetch('/api/' + path, {
    method: input ? 'POST' : 'GET',
    headers: {
      ...(input ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
    },
    body: input ? JSON.stringify(input) : undefined,
    signal,
  })
  const payload = await res.json()
  if (!res.ok) throw new ApiFailure(res.status, payload.error)
  return payload
}

export function useWorkspace(environment: Environment, token: string) {
  const [data, setData] = useState<Workspace>()
  const [problem, setProblem] = useState('')
  // Connection responses may arrive out of order, including a poll that predates a write.
  async function load(signal?: AbortSignal) {
    try {
      const update = await request<Workspace>(environment, token, undefined, signal)
      if (!signal?.aborted) {
        setData((current) =>
          current && current.generation >= update.generation ? current : update,
        )
        setProblem('')
      }
    } catch (err) {
      if (!signal?.aborted)
        setProblem(err instanceof ApiFailure ? err.message : 'Admin API unavailable. Retrying…')
    }
  }
  useEffect(() => {
    const controller = new AbortController()
    const check = () => void load(controller.signal)
    check()
    const timer = setInterval(check, 5000)
    return () => {
      controller.abort()
      clearInterval(timer)
    }
  }, [environment, token])
  return { data, problem, refresh: load }
}

type Simulation = 'live' | 'outage' | 'partial' | 'stall'
const cacheMs = 60_000

export function useClient(data: Workspace, key: string, subject: string) {
  const [simulation, setSimulation] = useState<Simulation>('live')
  const [restart, setRestart] = useState(0)
  const [state, setState] = useState<'connecting' | 'online' | 'failed'>('connecting')
  const [, tick] = useState(0)
  const mode = useRef<Simulation>('live')
  const sdk = useMemo(
    () =>
      new ReleaseClient({
        origin: window.location.origin,
        environment: data.environment,
        readKey: data.readKey,
        maxAgeMs: cacheMs,
        timeoutMs: 2000,
        fetcher: (url, init) => {
          const headers = new Headers(init?.headers)
          if (mode.current === 'outage') headers.set('X-Demo-Outage', '1')
          if (mode.current === 'partial') headers.set('X-Demo-Partial', '1')
          if (mode.current === 'stall') headers.set('X-Demo-Stall', '1')
          return fetch(url, { ...init, headers })
        },
      }),
    [data.environment, data.readKey, restart],
  )
  const previous = useRef<Promise<boolean> | null>(null)
  useEffect(() => {
    let disposed = false
    mode.current = simulation
    async function refresh() {
      // An outstanding request may have started on the other side of a connectivity change.
      if (previous.current) await previous.current
      if (disposed) return
      const result = (previous.current = sdk.refresh())
      const ok = await result
      if (!disposed) {
        setState(ok ? 'online' : 'failed')
        tick((x) => x + 1)
      }
    }
    void refresh()
    const timer = setInterval(refresh, 5000)
    const age = setInterval(() => tick((x) => x + 1), 1000)
    return () => {
      disposed = true
      clearInterval(timer)
      clearInterval(age)
    }
  }, [sdk, simulation, data.generation])
  return {
    decision: sdk.evaluate(key, subject, false),
    simulation,
    failure: sdk.lastFailure,
    remainingSeconds: Math.ceil(sdk.cacheRemainingMs / 1000),
    cacheSeconds: cacheMs / 1000,
    state,
    toggle: (fault: Exclude<Simulation, 'live'>) => {
      setState('connecting')
      setSimulation((v) => (v === fault ? 'live' : fault))
    },
    coldStart: () => {
      setState('connecting')
      setRestart((n) => n + 1)
    },
  }
}
