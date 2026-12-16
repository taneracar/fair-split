import { DatabaseSync } from 'node:sqlite'
import { analyse, type ExposedUser, type MetricEvent, type Results } from '../core/analysis.ts'
import { armOf, DraftSchema, inTraffic, type Arm, type Draft, type Experiment } from '../core/experiment.ts'

export class Conflict extends Error {}
export class NotFound extends Error {}

export type Incoming =
  | { id: string; type: 'exposure'; userId: string; experiment: string; arm: Arm; at: number }
  | { id: string; type: 'event'; userId: string; name: string; value: number; at: number }

export type Receipt = { id: string; status: 'stored' | 'duplicate' } | { id: string; status: 'rejected'; reason: string }
export interface AuditEntry { at: number; action: string; detail: string }

export class Store {
  readonly db: DatabaseSync
  readonly now: () => number

  constructor(path = ':memory:', now: () => number = Date.now) {
    this.now = now
    this.db = new DatabaseSync(path)
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS experiments (
        key TEXT PRIMARY KEY, body TEXT NOT NULL, revision INTEGER NOT NULL, created INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS audit (
        id INTEGER PRIMARY KEY, experiment TEXT NOT NULL REFERENCES experiments(key),
        at INTEGER NOT NULL, action TEXT NOT NULL, detail TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS exposures (
        id TEXT PRIMARY KEY, experiment TEXT NOT NULL REFERENCES experiments(key),
        user_id TEXT NOT NULL, arm TEXT NOT NULL CHECK (arm IN ('control','treatment')), at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS exposures_first ON exposures (experiment, user_id, at, arm);
      CREATE TABLE IF NOT EXISTS events (
        id TEXT PRIMARY KEY, user_id TEXT NOT NULL, name TEXT NOT NULL, value REAL NOT NULL, at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS events_by_name ON events (name, user_id, at, value);
    `)
  }

  transaction<T>(work: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = work()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  list(): Experiment[] {
    return this.db.prepare('SELECT body, revision FROM experiments ORDER BY created, rowid').all()
      .map((r) => ({ ...JSON.parse(r['body'] as string), revision: r['revision'] as number }))
  }

  get(key: string): Experiment {
    const row = this.db.prepare('SELECT body, revision FROM experiments WHERE key = ?').get(key)
    if (!row) throw new NotFound(`No experiment called ${key}.`)
    return { ...JSON.parse(row['body'] as string), revision: row['revision'] as number }
  }

  audit(key: string): AuditEntry[] {
    return this.db.prepare('SELECT at, action, detail FROM audit WHERE experiment = ? ORDER BY id').all(key)
      .map((r) => ({ at: r['at'] as number, action: r['action'] as string, detail: r['detail'] as string }))
  }

  create(input: Draft): Experiment {
    const draft = DraftSchema.parse(input)
    return this.transaction(() => {
      // A key is the hash salt, so reusing one would hand the new experiment the old one's groups.
      if (this.db.prepare('SELECT 1 FROM experiments WHERE key = ?').get(draft.key))
        throw new Conflict(`${draft.key} is already taken. Keys cannot be reused.`)
      const body = { ...draft, status: 'draft', fallback: 'control', startedAt: null, stoppedAt: null }
      this.db.prepare('INSERT INTO experiments (key, body, revision, created) VALUES (?, ?, 1, ?)').run(draft.key, JSON.stringify(body), this.now())
      this.log(draft.key, 'created', draft.hypothesis)
      return this.get(draft.key)
    })
  }

  start(key: string, revision: number): Experiment {
    return this.change(key, revision, (e) => {
      if (e.status === 'running') throw new Conflict('Already running.')
      if (e.status === 'stopped') throw new Conflict('A stopped experiment cannot restart: the two runs would be mixed together. Create a new one.')
      return [{ status: 'running', startedAt: this.now() }, 'started', `${e.traffic}% of matching users`]
    })
  }

  setTraffic(key: string, revision: number, traffic: number): Experiment {
    return this.change(key, revision, (e) => {
      if (e.status === 'stopped') throw new Conflict('The experiment has stopped.')
      if (e.status === 'running' && traffic < e.traffic)
        throw new Conflict('Traffic can only go up while running. Lowering it would switch people who already saw the treatment back to control.')
      return [{ traffic }, 'traffic', `${e.traffic}% → ${traffic}%`]
    })
  }

  stop(key: string, revision: number, ship: Arm, reason: string): Experiment {
    return this.change(key, revision, (e) => {
      if (e.status !== 'running') throw new Conflict('Only a running experiment can be stopped.')
      const { verdict } = this.results(key)
      // Not a hard block: people sometimes know better. But it has to be said out loud, and it is kept.
      if (ship === 'treatment' && verdict.code !== 'wins' && !reason.trim())
        throw new Conflict(`The data does not support shipping the treatment (“${verdict.title}”). Give a reason to ship it anyway.`)
      const detail = `${ship} for everyone. Verdict at the time: ${verdict.title}.${reason.trim() ? ` Reason: ${reason.trim()}` : ''}`
      return [{ status: 'stopped', stoppedAt: this.now(), fallback: ship }, 'stopped', detail]
    })
  }

  private change(key: string, revision: number, edit: (e: Experiment) => [Partial<Experiment>, string, string]): Experiment {
    return this.transaction(() => {
      const current = this.get(key)
      if (current.revision !== revision) throw new Conflict('Somebody else changed this experiment. Reload and try again.')
      const [patch, action, detail] = edit(current)
      const { revision: _, ...body } = { ...current, ...patch }
      this.db.prepare('UPDATE experiments SET body = ?, revision = revision + 1 WHERE key = ?').run(JSON.stringify(body), key)
      this.log(key, action, detail)
      return this.get(key)
    })
  }

  private log(key: string, action: string, detail: string) {
    this.db.prepare('INSERT INTO audit (experiment, at, action, detail) VALUES (?, ?, ?, ?)').run(key, this.now(), action, detail)
  }

  /** Stores what it can and says what happened to each item. One bad item never costs the rest of the batch. */
  ingest(batch: Incoming[]): Receipt[] {
    const known = new Map(this.list().map((e) => [e.key, e]))
    const exposure = this.db.prepare('INSERT INTO exposures (id, experiment, user_id, arm, at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING')
    const event = this.db.prepare('INSERT INTO events (id, user_id, name, value, at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING')
    return this.transaction(() => batch.map((item): Receipt => {
      if (item.type === 'event') {
        const { changes } = event.run(item.id, item.userId, item.name, item.value, item.at)
        return { id: item.id, status: changes ? 'stored' : 'duplicate' }
      }
      const e = known.get(item.experiment)
      const reason = !e ? 'unknown-experiment' : refuse(e, item)
      if (reason) return { id: item.id, status: 'rejected', reason }
      const { changes } = exposure.run(item.id, item.experiment, item.userId, item.arm, item.at)
      return { id: item.id, status: changes ? 'stored' : 'duplicate' }
    }))
  }

  results(key: string): Results {
    const experiment = this.get(key)
    const users = this.db.prepare(
      'SELECT user_id, arm, MIN(at) AS at FROM exposures WHERE experiment = ? GROUP BY user_id',
    ).all(key).map((r): ExposedUser => ({ userId: r['user_id'] as string, arm: r['arm'] as Arm, at: r['at'] as number }))
    const names = [...new Set([experiment.primary, ...experiment.guardrails].map((m) => m.event))]
    const events = this.db.prepare(`
      SELECT user_id, name, value, at FROM events
      WHERE name IN (${names.map(() => '?').join(',')})
        AND user_id IN (SELECT user_id FROM exposures WHERE experiment = ?)
    `).all(...names, key).map((r): MetricEvent => ({ userId: r['user_id'] as string, name: r['name'] as string, value: r['value'] as number, at: r['at'] as number }))
    return analyse(experiment, users, events, this.now())
  }
}

/** The server can redo the assignment itself, so a client that logs the wrong arm is caught here. */
function refuse(e: Experiment, x: { userId: string; arm: Arm; at: number }): string | null {
  if (e.startedAt === null || x.at < e.startedAt) return 'before-start'
  if (e.stoppedAt !== null && x.at > e.stoppedAt) return 'after-stop'
  if (!inTraffic(e, x.userId)) return 'not-enrolled'
  if (armOf(e, x.userId) !== x.arm) return 'wrong-arm'
  return null
}
