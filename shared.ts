import type { Environment, Rule } from '@release-control/client'
export const people = {
  maya: { name: 'Maya Linwood', role: 'Admin' },
  teo: { name: 'Teo Park', role: 'Developer' },
  noa: { name: 'Noa Reed', role: 'Viewer' },
} as const
export type Person = keyof typeof people
export type Session = { person: Person; token: string }
export type Revision = Rule & {
  key: string
  actor: Person
  reason: string
  restoredFrom: number | null
  createdAt: string
}
export type Flag = { key: string; name: string; description: string; history: Revision[] }
export type Workspace = {
  environment: Environment
  generation: number
  readKey: string
  canEdit: boolean
  flags: Flag[]
}
export type Change = { expectedRevision: number } & (
  { percent: number; reason: string } | { toRevision: number }
)
export type NewFlag = { key: string; name: string; description: string }
