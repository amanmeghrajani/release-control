import { useState } from 'react'
import {
  ChevronDown,
  ChevronsUpDown,
  Search,
  Plus,
  ShoppingBag,
  ScanSearch,
  ShoppingBasket,
  ReceiptText,
  Bell,
  Flag as FlagIcon,
  X,
} from 'lucide-react'
import type { Environment } from '@release-control/client'
import { people, type Person, type Workspace } from '../shared'

const icons: Record<string, typeof FlagIcon> = {
  'express-checkout': ShoppingBag,
  'smart-search': ScanSearch,
  'saved-baskets': ShoppingBasket,
  'new-receipts': ReceiptText,
  'stock-alerts': Bell,
}
export function Mark({ name, size = 18 }: { name: string; size?: number }) {
  const Icon = icons[name] ?? FlagIcon
  return <Icon size={size} aria-hidden />
}
export function Avatar({ person }: { person: Person }) {
  return (
    <span className={'avatar ' + person} aria-hidden>
      {people[person].name
        .split(' ')
        .map((word) => word[0])
        .join('')}
    </span>
  )
}
type Props = {
  data: Workspace
  person: Person
  changePerson: (name: Person) => void
  changeEnvironment: (env: Environment) => void
  selected: string
  select: (key: string) => void
  create: () => void
  close?: () => void
}

export function Sidebar({
  data,
  person,
  changePerson,
  changeEnvironment,
  selected,
  select,
  create,
  close,
}: Props) {
  const [term, setTerm] = useState('')
  const flags = data.flags.filter((f) =>
    (f.name + ' ' + f.key).toLowerCase().includes(term.toLowerCase().trim()),
  )
  return (
    <div className="navigation">
      <div className="brand">
        <img src="/mark.svg" alt="" width="33" height="33" />
        Release Control
        {close && (
          <button className="icon" onClick={close} aria-label="Close navigation">
            <X size={20} />
          </button>
        )}
      </div>
      <div className="env selector">
        <span className={'light ' + data.environment} />
        <strong>{data.environment === 'production' ? 'Production' : 'Staging'}</strong>
        <ChevronDown size={17} />
        <select
          value={data.environment}
          aria-label="Environment"
          onChange={(e) => changeEnvironment(e.target.value as Environment)}
        >
          <option value="production">Production</option>
          <option value="staging">Staging</option>
        </select>
      </div>
      <div className="group-label">
        Feature flags <span>{data.flags.length}</span>
      </div>
      <div className="search">
        <Search size={16} />
        <input
          type="search"
          placeholder="Find a flag"
          aria-label="Find a flag"
          value={term}
          onChange={(e) => setTerm(e.target.value)}
        />
      </div>
      <nav aria-label="Feature flags">
        {flags.map((f) => (
          <button
            key={f.key}
            aria-current={f.key === selected ? 'page' : undefined}
            onClick={() => select(f.key)}
          >
            <Mark name={f.key} />
            <span>{f.name}</span>
            <small>{f.history[0].percent}%</small>
          </button>
        ))}
        {flags.length === 0 && <p className="no-flags">No matching flags</p>}
      </nav>
      {data.canEdit && (
        <button className="create" onClick={create}>
          <Plus size={17} /> New flag
        </button>
      )}
      <div className="identity">
        <div className="group-label">Demo identity</div>
        <div className="selector actor">
          <Avatar person={person} />
          <div>
            <strong>{people[person].name}</strong>
            <small>{people[person].role}</small>
          </div>
          <ChevronsUpDown size={17} />
          <select
            aria-label="Demo identity"
            value={person}
            onChange={(e) => changePerson(e.target.value as Person)}
          >
            {(Object.entries(people) as [Person, (typeof people)[Person]][]).map(
              ([id, details]) => (
                <option key={id} value={id}>
                  {details.name} · {details.role}
                </option>
              ),
            )}
          </select>
        </div>
      </div>
    </div>
  )
}
