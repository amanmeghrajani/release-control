import { useState, type CSSProperties } from 'react'
import type { Decision } from '@release-control/client'
import {
  Check,
  Cloud,
  CloudOff,
  CloudDownload,
  FileWarning,
  Code2,
  History,
  RotateCcw,
  UserRound,
  RefreshCcw,
  ArrowRight,
  LockKeyhole,
  ChartNoAxesColumn,
  Minus,
} from 'lucide-react'
import { type Flag, type Revision, type Workspace, people } from '../shared'
import { useClient } from './data'
import { Avatar } from './Sidebar'

type RolloutProps = {
  current: Revision
  canEdit: boolean
  bucket: number | null
  percent: number
  setPercent: (n: number) => void
  review: () => void
  busy: boolean
}
export function Rollout({
  current,
  canEdit,
  bucket,
  percent,
  setPercent,
  review,
  busy,
}: RolloutProps) {
  const changed = percent !== current.percent
  return (
    <section className="panel rollout" aria-labelledby="rollout">
      <div className="panel-head">
        <h2 id="rollout">
          <ChartNoAxesColumn />
          Percentage rollout
        </h2>
        <span className={changed ? 'tag draft' : 'tag'}>
          {changed ? 'Preview' : 'v' + current.revision}
        </span>
      </div>
      <div className="metric">
        <strong>
          {percent}
          <span>%</span>
        </strong>
        <div>{(percent * 100).toLocaleString('en-US')} of 10,000 buckets</div>
      </div>
      <div
        className="buckets"
        role="img"
        aria-label={
          percent +
          ' percent enabled. Each cell represents one percent.' +
          (bucket !== null ? ' Selected bucket ' + bucket + '.' : '')
        }
      >
        {Array.from({ length: 100 }, (_, i) => (
          <i
            key={i}
            className={
              (i < percent ? 'on ' : '') +
              (bucket !== null && Math.floor(bucket / 100) === i ? 'pin' : '')
            }
          />
        ))}
      </div>
      <div className="legend">
        <span>
          <i />
          Enabled
        </span>
        <span>
          <i />
          Excluded
        </span>
        <span>
          <i />
          Selected user
        </span>
      </div>
      <div className="scale">
        <input
          type="range"
          min={0}
          max={100}
          step={1}
          aria-label="Rollout percentage"
          aria-valuetext={percent + ' percent'}
          value={percent}
          disabled={!canEdit || busy}
          style={{ '--progress': percent + '%' } as CSSProperties}
          onChange={(e) => setPercent(e.target.valueAsNumber)}
        />
        <div>
          {[0, 25, 50, 75, 100].map((value) => (
            <button key={value} disabled={!canEdit || busy} onClick={() => setPercent(value)}>
              {value}%
            </button>
          ))}
        </div>
      </div>
      <div className="card-bottom">
        {!canEdit ? (
          <div className="read-only">
            <LockKeyhole size={16} /> Read-only in this environment
          </div>
        ) : (
          <>
            {changed ? (
              <button className="quiet" onClick={() => setPercent(current.percent)}>
                Discard
              </button>
            ) : (
              <span className="muted">No pending changes</span>
            )}
            <button className="primary" disabled={!changed || busy} onClick={review}>
              Review change
              <ArrowRight size={16} />
            </button>
          </>
        )}
      </div>
    </section>
  )
}

function explainDecision(decision: Decision, published: number) {
  const { reason, revision } = decision
  const behind =
    revision !== null && revision < published
      ? `SDK v${revision} is behind the published v${published}.`
      : null
  switch (reason) {
    case 'missing-subject':
      return 'Enter a user ID to evaluate this flag.'
    case 'expired':
      return 'The last snapshot expired. Using the default.'
    case 'unknown-flag':
      return 'This flag is absent from the snapshot.'
    case 'no-snapshot':
      return 'No snapshot available. Using the default.'
    case 'invalid-snapshot':
      return 'Rejected inconsistent rules. ' + (behind ?? 'Using the last good snapshot.')
    case 'unavailable':
      return behind ?? 'Using the last good snapshot for up to 60s.'
    case 'current':
      return behind ?? 'Evaluating locally from the latest snapshot.'
  }
}

export function Inspector({
  data,
  flag,
  user,
  setUser,
}: {
  data: Workspace
  flag: Flag
  user: string
  setUser: (s: string) => void
}) {
  const {
    decision: d,
    simulation,
    failure,
    toggle,
    coldStart,
    state,
  } = useClient(data, flag.key, user)
  const outage = simulation === 'outage'
  const partial = simulation === 'partial'
  const source = { snapshot: 'Fresh', cache: 'Cached', default: 'Default' }[d.source]
  const current = flag.history[0]
  const pending = state === 'connecting'
  const connection = !failure
    ? 'HTTP 200'
    : failure.kind === 'network'
      ? 'No response'
      : 'HTTP ' + failure.status + (failure.kind === 'invalid-snapshot' ? ' · Rejected' : '')
  return (
    <section
      className={'panel inspector ' + (state === 'failed' ? 'failed' : '')}
      aria-labelledby="inspector"
    >
      <div className="panel-head">
        <h2 id="inspector">
          <Code2 />
          SDK inspector
        </h2>
        <span data-testid="source" className={'tag ' + d.source}>
          <i />
          {pending ? 'Loading' : source}
        </span>
      </div>
      <label className="actor-label" htmlFor="subject">
        User ID
      </label>
      <div className="input-id">
        <UserRound size={17} />
        <input
          id="subject"
          value={user}
          maxLength={80}
          onChange={(e) => setUser(e.target.value)}
          autoComplete="off"
          spellCheck={false}
        />
      </div>
      <div className="decision" data-testid="decision" role="status" aria-live="polite">
        <div className="result">
          <strong className={d.enabled ? 'yes' : 'no'}>
            {d.enabled ? <Check size={17} /> : <Minus size={17} />}
            {d.enabled ? 'Enabled' : 'Disabled'}
          </strong>
          <code>
            {d.revision === null ? 'fallback' : 'v' + d.revision + ' · ' + d.percent + '%'}
          </code>
        </div>
        <div className="formula">
          {d.percent === null ? (
            <code>defaultValue = false</code>
          ) : (
            <>
              <span>
                Bucket <b>{d.bucket}</b>
              </span>
              <b>{d.enabled ? '<' : '≥'}</b>
              <span>
                Cutoff <b>{d.percent * 100}</b>
              </span>
            </>
          )}
        </div>
        <p>{explainDecision(d, current.revision)}</p>
      </div>
      <button
        role="switch"
        aria-checked={outage}
        disabled={partial}
        aria-label="Simulate outage"
        className="outage"
        onClick={() => toggle('outage')}
      >
        {outage ? <CloudOff size={19} /> : <Cloud size={19} />}
        <strong>Simulate outage</strong>
        <span className="switch">
          <i />
        </span>
      </button>
      <button
        role="switch"
        aria-checked={partial}
        disabled={outage}
        aria-label="Simulate partial snapshot"
        className="outage"
        onClick={() => toggle('partial')}
      >
        <FileWarning size={19} />
        <strong>Simulate partial snapshot</strong>
        <span className="switch">
          <i />
        </span>
      </button>
      <div className="card-bottom">
        <span className="status">
          <CloudDownload size={16} />
          {pending ? 'Refreshing…' : connection}
        </span>
        <button className="quiet" onClick={coldStart}>
          <RefreshCcw size={14} />
          Cold start
        </button>
      </div>
    </section>
  )
}

export function Audit({
  flag,
  canEdit,
  restore,
  disabled,
}: {
  flag: Flag
  canEdit: boolean
  restore: (revision: Revision) => void
  disabled: boolean
}) {
  const [expanded, expand] = useState(false)
  const [current] = flag.history
  const show = expanded ? flag.history : flag.history.slice(0, 4)
  return (
    <section className="panel history" aria-labelledby="audit">
      <div className="panel-head">
        <h2 id="audit">
          <History />
          Audit history
        </h2>
        <span className="muted">
          {flag.history.length} {flag.history.length === 1 ? 'revision' : 'revisions'}
        </span>
      </div>
      <ul>
        {show.map((row) => (
          <li key={row.revision}>
            <div className="version">v{row.revision}</div>
            <div className="desc">
              <strong>{row.reason}</strong>
              <time dateTime={row.createdAt}>
                {new Date(row.createdAt).toLocaleString('en-US', {
                  month: 'short',
                  day: 'numeric',
                  year: 'numeric',
                  hour: 'numeric',
                  minute: '2-digit',
                })}
              </time>
            </div>
            <div className="author">
              <Avatar person={row.actor} />
              {people[row.actor].name}
            </div>
            <div className="rollout-value">{row.percent}%</div>
            <div className="restore">
              {row === current ? (
                <span className="tag live">Current</span>
              ) : canEdit && row.percent !== current.percent ? (
                <button
                  className="quiet"
                  aria-label={'Restore v' + row.revision + ' at ' + row.percent + '%'}
                  disabled={disabled}
                  onClick={() => restore(row)}
                >
                  <RotateCcw size={14} />
                  Restore
                </button>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
      {flag.history.length > 4 && (
        <button className="quiet expand" onClick={() => expand(!expanded)}>
          {expanded ? 'Show latest four' : 'Show all ' + flag.history.length + ' revisions'}
        </button>
      )}
    </section>
  )
}
