import { useState, useEffect, useRef, type ReactNode, type FormEvent } from 'react'
import { createRoot } from 'react-dom/client'
import {
  ChevronRight,
  Flag as FlagIcon,
  ArrowRight,
  Menu,
  RotateCcw,
  X,
  CheckCircle2,
  TriangleAlert,
} from 'lucide-react'
import { bucketFor, type Environment } from '@release-control/client'
import type { Change, Flag, NewFlag, Session, Person, Revision } from '../shared'
import { Sidebar, Mark } from './Sidebar'
import { Audit, Rollout, Inspector } from './Panels'
import { request, ApiFailure, useWorkspace } from './data'
import '@fontsource-variable/manrope'
import '@fontsource-variable/jetbrains-mono'
import './style.css'

function Dialog({
  label,
  close,
  children,
  menu = false,
}: {
  label: string
  close: () => void
  children: ReactNode
  menu?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const modal = ref.current!
    modal.showModal()
    return () => modal.close()
  }, [])
  return (
    <dialog
      ref={ref}
      className={menu ? 'drawer' : 'editor'}
      aria-label={label}
      onCancel={(event) => {
        event.preventDefault()
        close()
      }}
    >
      {!menu && (
        <div className="panel-head">
          <h2>{label}</h2>
          <button type="button" className="icon" aria-label="Close dialog" onClick={close}>
            <X size={18} />
          </button>
        </div>
      )}
      {children}
    </dialog>
  )
}

type Draft = { key: string; percent: number; revision: number }
type Controls = {
  person: Person
  changePerson: (p: Person) => void
  environment: Environment
  changeEnvironment: (e: Environment) => void
}
function Console({
  session,
  controls,
  selected,
  select,
}: {
  session: Session
  controls: Controls
  selected: string
  select: (key: string) => void
}) {
  const { environment } = controls
  const { data, problem, refresh } = useWorkspace(environment, session.token)
  const [draft, setDraft] = useState<Draft>()
  const [modal, open] = useState<'new' | 'review' | 'menu'>()
  const [busy, working] = useState(false)
  const [notice, announce] = useState<{ error: boolean; text: string }>()
  const [user, setUser] = useState('customer-42')
  const [formError, report] = useState('')
  const [reason, setReason] = useState('')
  useEffect(() => {
    if (!notice || notice.error) return
    const t = setTimeout(() => announce(undefined), 4700)
    return () => clearTimeout(t)
  }, [notice])
  if (!data)
    return (
      <main className="loading">
        {problem || 'Opening release workspace…'}
        {problem && (
          <button className="secondary" onClick={() => window.location.reload()}>
            Reconnect
          </button>
        )}
      </main>
    )
  const flag = data.flags.find((f) => f.key === selected) ?? data.flags[0]
  const current = flag.history[0]
  const percent = draft?.key === flag.key ? draft.percent : current.percent
  const stale = !!draft && draft.revision !== current.revision
  const target = flag.history.find((row) => row.percent !== current.percent)
  const readOnly = !data.canEdit
  function dismiss() {
    if (busy) return
    open(undefined)
    report('')
    setReason('')
  }
  function navigate(key: string) {
    dismiss()
    select(key)
    setDraft(undefined)
    announce(undefined)
  }
  function adjust(percent: number) {
    setDraft(
      percent === current.percent
        ? undefined
        : { key: flag.key, percent, revision: draft?.revision ?? current.revision },
    )
  }
  async function commit(input: Change | NewFlag) {
    if (busy) return
    working(true)
    report('')
    announce(undefined)
    const adding = 'key' in input
    try {
      const row = await request<Revision>(
        environment + '/flags' + (adding ? '' : '/' + flag.key),
        session.token,
        input,
      )
      await refresh()
      if (adding) select(row.key)
      open(undefined)
      setDraft(undefined)
      setReason('')
      const text = adding
        ? 'Flag created at 0%.'
        : row.restoredFrom
          ? 'Restored v' + row.restoredFrom + ' as v' + row.revision + ' at ' + row.percent + '%.'
          : 'Published v' + row.revision + ' at ' + row.percent + '%.'
      announce({ error: false, text })
    } catch (err) {
      const message =
        err instanceof ApiFailure
          ? err.message
          : 'Could not confirm the change. Check history before retrying.'
      if (!adding && err instanceof ApiFailure && err.status === 409) {
        open(undefined)
        setDraft(undefined)
        setReason('')
        await refresh()
        announce({ error: true, text: message })
      } else if (modal) report(message)
      else announce({ error: true, text: message })
    } finally {
      working(false)
    }
  }
  function onCreate(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const fields = new FormData(e.currentTarget)
    void commit({
      name: String(fields.get('name')),
      key: String(fields.get('key')),
      description: String(fields.get('description')),
    })
  }
  function restore(row: Revision) {
    void commit({ expectedRevision: current.revision, toRevision: row.revision })
  }
  const side = {
    ...controls,
    data,
    selected: flag.key,
    select: navigate,
    create: () => {
      report('')
      open('new')
    },
  }
  return (
    <div className="shell">
      <a className="skip" href="#controls">
        Skip to rollout
      </a>
      <aside className="rail" aria-label="Flag navigation">
        <Sidebar {...side} />
      </aside>
      <main>
        <header>
          <button className="icon burger" aria-label="Open navigation" onClick={() => open('menu')}>
            <Menu size={21} />
          </button>
          <FlagIcon size={16} className="crumb" />
          <span className="crumb">Feature flags</span>
          <ChevronRight size={15} className="crumb" />
          <code>{flag.key}</code>
          <span className={'where ' + environment}>
            <i className={'light ' + environment} />
            {environment === 'production' ? 'Production' : 'Staging'}
          </span>
        </header>
        <div className="content" id="controls" tabIndex={-1}>
          <div className="title">
            <div className="symbol">
              <Mark name={flag.key} size={29} />
            </div>
            <div className="heading">
              <h1>{flag.name}</h1>
              <p>{flag.description}</p>
            </div>
            {target && !readOnly && (
              <button
                className="secondary rollback"
                disabled={busy || !!draft}
                onClick={() => restore(target)}
              >
                <RotateCcw size={16} />
                Roll back to {target.percent}%
              </button>
            )}
          </div>
          {problem && (
            <div className="banner error" role="alert">
              {problem}
              <button className="quiet" onClick={() => window.location.reload()}>
                Reconnect
              </button>
            </div>
          )}
          {stale && (
            <div className="banner error" role="alert">
              A new revision was published. Discard the preview to load it.
              <button className="quiet" onClick={() => setDraft(undefined)}>
                Discard preview
              </button>
            </div>
          )}
          <div className="panels">
            <Rollout
              current={current}
              canEdit={data.canEdit}
              percent={percent}
              setPercent={adjust}
              bucket={user.trim() ? bucketFor(environment, flag.key, user) : null}
              review={() => open('review')}
              busy={busy || stale}
            />
            <Inspector data={data} flag={flag} user={user} setUser={setUser} />
          </div>
          <Audit
            key={flag.key}
            canEdit={data.canEdit}
            flag={flag}
            disabled={busy || !!draft}
            restore={restore}
          />
        </div>
      </main>
      {notice && (
        <div
          className={'toast ' + (notice.error ? 'error' : '')}
          role={notice.error ? 'alert' : 'status'}
        >
          {notice.error ? <TriangleAlert size={18} /> : <CheckCircle2 size={18} />}
          <span>{notice.text}</span>
          <button aria-label="Dismiss" className="icon" onClick={() => announce(undefined)}>
            <X size={16} />
          </button>
        </div>
      )}
      {modal === 'menu' && (
        <Dialog label="Navigation" menu close={dismiss}>
          <Sidebar {...side} close={dismiss} />
        </Dialog>
      )}
      {modal === 'review' && draft && (
        <Dialog label="Review rollout" close={dismiss}>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              if (!stale)
                void commit({ expectedRevision: draft.revision, percent: draft.percent, reason })
            }}
          >
            <p>
              {flag.name} · {environment}
            </p>
            <div className="diff">
              {current.percent}%<ArrowRight size={23} />
              {draft.percent}%
            </div>
            <label>
              Reason for change
              <input
                autoFocus
                required
                minLength={3}
                maxLength={120}
                placeholder="Why change this rollout?"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            </label>
            {stale && (
              <p className="invalid" role="alert">
                The published rollout changed. Close this dialog to review the latest revision.
              </p>
            )}
            {formError && (
              <p className="invalid" role="alert">
                {formError}
              </p>
            )}
            <div className="buttons">
              <button type="button" className="quiet" onClick={dismiss}>
                Cancel
              </button>
              <button className="primary" disabled={busy || stale || reason.trim().length < 3}>
                Publish rollout
              </button>
            </div>
          </form>
        </Dialog>
      )}
      {modal === 'new' && (
        <Dialog label="New flag" close={dismiss}>
          <form onSubmit={onCreate}>
            <p>This flag starts at 0% in {environment}.</p>
            <label>
              Display name
              <input
                autoFocus
                required
                name="name"
                minLength={2}
                maxLength={52}
                placeholder="Faster returns"
              />
            </label>
            <label>
              Key
              <input
                required
                name="key"
                minLength={2}
                maxLength={48}
                pattern="[a-z][a-z0-9\-]{1,47}"
                placeholder="faster-returns"
              />
              <small>Start with a letter. Use lowercase letters, digits or hyphens.</small>
            </label>
            <label>
              Description
              <input
                required
                name="description"
                minLength={3}
                maxLength={140}
                placeholder="Skip the return label step"
              />
            </label>
            {formError && (
              <p className="invalid" role="alert">
                {formError}
              </p>
            )}
            <div className="buttons">
              <button type="button" className="quiet" onClick={dismiss}>
                Cancel
              </button>
              <button className="primary" disabled={busy}>
                Create flag
              </button>
            </div>
          </form>
        </Dialog>
      )}
    </div>
  )
}
function App() {
  const [person, changePerson] = useState<Person>('maya')
  const [environment, changeEnvironment] = useState<Environment>('production')
  const [selected, select] = useState('express-checkout')
  const [session, setSession] = useState<Session>()
  const [failed, fail] = useState(false)
  useEffect(() => {
    const c = new AbortController()
    fail(false)
    request<Session>('sessions', undefined, { person }, c.signal)
      .then(setSession)
      .catch(() => {
        if (!c.signal.aborted) fail(true)
      })
    return () => c.abort()
  }, [person])
  if (failed)
    return (
      <main className="loading">
        Cannot connect to the demo API.
        <button className="secondary" onClick={() => window.location.reload()}>
          Retry
        </button>
      </main>
    )
  if (session?.person !== person) return <main className="loading">Opening demo…</main>
  return (
    <Console
      key={person + environment}
      session={session}
      controls={{ person, changePerson, environment, changeEnvironment }}
      selected={selected}
      select={select}
    />
  )
}
createRoot(document.getElementById('root')!).render(<App />)
