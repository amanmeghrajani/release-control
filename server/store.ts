import { DatabaseSync } from 'node:sqlite'
import type { Environment, Snapshot } from '@release-control/client'
import type { Change, Flag, NewFlag, Person, Revision } from '../shared.ts'

export class Problem extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message)
  }
}
const seed = [
  {
    key: 'express-checkout',
    name: 'Express checkout',
    description: 'Skip the review step for returning customers.',
    production: [0, 10, 35],
    staging: [50, 100],
  },
  {
    key: 'smart-search',
    name: 'Smart search',
    description: 'Rank search results using recent catalog activity.',
    production: [0, 20, 75],
    staging: [50, 100],
  },
  {
    key: 'saved-baskets',
    name: 'Saved baskets',
    description: 'Restore unfinished baskets across signed-in devices.',
    production: [50, 100],
    staging: [100],
  },
  {
    key: 'new-receipts',
    name: 'Receipt redesign',
    description: 'Send the compact receipt with line-item details.',
    production: [0],
    staging: [10, 50],
  },
  {
    key: 'stock-alerts',
    name: 'Stock alerts',
    description: 'Notify subscribers when a saved item returns.',
    production: [0, 15],
    staging: [50, 90],
  },
]
export class Store {
  private db: DatabaseSync
  constructor(path: string) {
    this.db = new DatabaseSync(path)
    this.db.exec(`PRAGMA journal_mode=WAL;
   PRAGMA foreign_keys=ON;
   PRAGMA busy_timeout=3000;
   CREATE TABLE IF NOT EXISTS flags (
    env TEXT CHECK(env IN ('production','staging')) NOT NULL, key TEXT NOT NULL,
    name TEXT NOT NULL, description TEXT NOT NULL, PRIMARY KEY(env,key)
   );
   CREATE TABLE IF NOT EXISTS revisions (
    env TEXT NOT NULL, key TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision>0),
    percent INTEGER NOT NULL CHECK(percent BETWEEN 0 AND 100),
    actor TEXT NOT NULL, reason TEXT NOT NULL, restoredFrom INTEGER, createdAt TEXT NOT NULL,
    PRIMARY KEY (env,key,revision),
    FOREIGN KEY (env,key) REFERENCES flags(env,key),
    FOREIGN KEY (env,key,restoredFrom) REFERENCES revisions(env,key,revision)
   );
   CREATE TRIGGER IF NOT EXISTS immutable_update BEFORE UPDATE ON revisions BEGIN SELECT RAISE(ABORT,'Immutable revision'); END;
   CREATE TRIGGER IF NOT EXISTS immutable_delete BEFORE DELETE ON revisions BEGIN SELECT RAISE(ABORT,'Immutable revision'); END;
  `)
    this.transaction(() => {
      if (this.db.prepare('SELECT 1 FROM flags LIMIT 1').get()) return
      const now = Date.now()
      for (const env of ['production', 'staging'] as const) {
        for (const [i, flag] of seed.entries()) {
          this.insertFlag(env, flag)
          const steps = flag[env]
          for (const [j, percent] of steps.entries()) {
            const minutes = 12 + 21 * i + (steps.length - j - 1) * 48
            this.append(env, {
              key: flag.key,
              revision: j + 1,
              percent,
              actor: env === 'production' || j === 0 ? 'maya' : 'teo',
              restoredFrom: null,
              reason:
                j === 0 ? 'Created flag' : j === 1 ? 'Start the pilot' : 'Expand after review',
              createdAt: new Date(now - minutes * 60000).toISOString(),
            })
          }
        }
      }
    })
  }
  private transaction<T>(action: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = action()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }
  private insertFlag(env: Environment, flag: NewFlag) {
    this.db
      .prepare('INSERT INTO flags VALUES(?,?,?,?)')
      .run(env, flag.key, flag.name, flag.description)
  }
  private append(env: Environment, r: Revision) {
    this.db
      .prepare('INSERT INTO revisions VALUES(?,?,?,?,?,?,?,?)')
      .run(env, r.key, r.revision, r.percent, r.actor, r.reason, r.restoredFrom, r.createdAt)
    return r
  }
  create(env: Environment, actor: Person, flag: NewFlag) {
    return this.transaction(() => {
      if (this.db.prepare('SELECT 1 FROM flags WHERE env=? AND key=?').get(env, flag.key))
        throw new Problem(409, 'That key already exists in this environment.')
      this.insertFlag(env, flag)
      return this.append(env, {
        key: flag.key,
        revision: 1,
        percent: 0,
        actor,
        reason: 'Created flag',
        restoredFrom: null,
        createdAt: new Date().toISOString(),
      })
    })
  }
  change(env: Environment, actor: Person, key: string, command: Change) {
    // The current rule is the latest audit record. A rollback appends a new one.
    return this.transaction(() => {
      const current = this.db
        .prepare(
          'SELECT revision,percent FROM revisions WHERE env=? AND key=? ORDER BY revision DESC LIMIT 1',
        )
        .get(env, key)
      if (!current) throw new Problem(404, 'Unknown flag.')
      if (command.expectedRevision !== current.revision)
        throw new Problem(
          409,
          'A teammate changed this flag. Review the latest revision before retrying.',
        )
      let percent: number,
        reason: string,
        restoredFrom: number | null = null
      if ('toRevision' in command) {
        const target = this.db
          .prepare('SELECT percent FROM revisions WHERE env=? AND key=? AND revision=?')
          .get(env, key, command.toRevision)
        if (!target || command.toRevision >= command.expectedRevision)
          throw new Problem(400, 'Choose an earlier revision.')
        percent = Number(target.percent)
        reason = 'Restored v' + command.toRevision
        restoredFrom = command.toRevision
      } else {
        percent = command.percent
        reason = command.reason
      }
      if (percent === current.percent)
        throw new Problem(400, 'The rollout already has that percentage.')
      return this.append(env, {
        key,
        revision: command.expectedRevision + 1,
        percent,
        actor,
        reason,
        restoredFrom,
        createdAt: new Date().toISOString(),
      })
    })
  }
  workspace(environment: Environment) {
    const rows = this.db
      .prepare(
        `SELECT f.key,f.name,f.description,r.revision,r.percent,r.actor,r.reason,r.restoredFrom,r.createdAt
   FROM flags f JOIN revisions r ON r.env=f.env AND r.key=f.key
   WHERE f.env=? ORDER BY f.rowid,r.revision DESC`,
      )
      .all(environment) as (Revision & NewFlag)[]
    const flags = new Map<string, Flag>()
    for (const { name, description, ...r } of rows) {
      if (!flags.has(r.key)) flags.set(r.key, { key: r.key, name, description, history: [] })
      flags.get(r.key)!.history.push(r)
    }
    return { environment, generation: rows.length, flags: [...flags.values()] }
  }
  snapshot(environment: Environment): Snapshot {
    // A single statement keeps the generation and all rules on the same SQLite snapshot.
    const rows = this.db
      .prepare(
        `SELECT key,revision,percent,generation FROM (
   SELECT key,revision,percent,COUNT(*) OVER () AS generation,
    ROW_NUMBER() OVER (PARTITION BY key ORDER BY revision DESC) AS rank
    FROM revisions WHERE env=?
  ) WHERE rank=1`,
      )
      .all(environment) as { key: string; revision: number; percent: number; generation: number }[]
    return {
      environment,
      generation: rows[0]?.generation ?? 0,
      flags: Object.fromEntries(
        rows.map(({ key, revision, percent }) => [key, { revision, percent }]),
      ),
    }
  }
  close() {
    this.db.close()
  }
}
