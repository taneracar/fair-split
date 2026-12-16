import { decide, type Arm, type Attributes, type Decision, type Definition } from '../core/experiment.ts'

type Item = { id: string; userId: string; at: number } & (
  | { type: 'exposure'; experiment: string; arm: Arm }
  | { type: 'event'; name: string; value: number })

export interface ClientOptions {
  userId: string
  attributes?: Attributes
  endpoint?: string
  /** Force an arm to look at it. Forced users are never logged, so testers do not end up in the results. */
  overrides?: Record<string, Arm>
  /** How long a page may wait for the definitions before everybody gets the control. */
  timeoutMs?: number
  fetch?: typeof fetch
  now?: () => number
  newId?: () => string
}

const BATCH = 100
const MAX_QUEUE = 1000

export class SplitClient {
  readonly userId: string
  private readonly options: Required<Omit<ClientOptions, 'userId'>>
  private definitions: Map<string, Definition> | null = null
  private readonly decisions = new Map<string, Decision>()
  private readonly exposed = new Set<string>()
  private queue: Item[] = []
  private sending: Promise<void> | null = null

  constructor({ userId, ...options }: ClientOptions) {
    this.userId = userId
    this.options = {
      attributes: {}, endpoint: '/api', overrides: {}, timeoutMs: 1000,
      fetch: (...args) => fetch(...args), now: Date.now, newId: () => crypto.randomUUID(), ...options,
    }
  }

  /** Never rejects: a broken flag service must not break the page. */
  async load(): Promise<void> {
    try {
      const response = await this.options.fetch(`${this.options.endpoint}/definitions`, { signal: AbortSignal.timeout(this.options.timeoutMs) })
      if (!response.ok) return
      const list = (await response.json()) as Definition[]
      this.definitions = new Map(list.map((d) => [d.key, d]))
    } catch {
      // Stays null: every decision is the control, and nothing is logged as an exposure.
    }
  }

  /** Decides once and keeps the answer, so nothing changes under somebody who is reading the page. */
  decide(key: string): Decision {
    const kept = this.decisions.get(key)
    if (kept) return kept
    const forced = this.options.overrides[key]
    const definition = this.definitions?.get(key)
    const decision: Decision = forced
      ? { arm: forced, enrolled: false, reason: 'override' }
      : !this.definitions
        ? { arm: 'control', enrolled: false, reason: 'unavailable' }
        : definition
          ? decide(definition, this.userId, this.options.attributes)
          : { arm: 'control', enrolled: false, reason: 'unknown-key' }
    this.decisions.set(key, decision)
    return decision
  }

  /** Call when the user actually sees the thing. Deciding alone is not seeing. */
  expose(key: string): void {
    const { arm, enrolled } = this.decide(key)
    if (!enrolled || this.exposed.has(key)) return
    this.exposed.add(key)
    this.push({ type: 'exposure', id: this.options.newId(), userId: this.userId, experiment: key, arm, at: this.options.now() })
  }

  track(name: string, value = 1): void {
    this.push({ type: 'event', id: this.options.newId(), userId: this.userId, name, value, at: this.options.now() })
  }

  get pending(): number { return this.queue.length }

  private push(item: Item) {
    // A full queue drops the new item. Dropping old ones would lose exposures and keep their conversions.
    if (this.queue.length < MAX_QUEUE) this.queue.push(item)
  }

  /** Sends everything queued. Items keep their ids when retried, so the server can ignore repeats. */
  flush(): Promise<void> {
    this.sending ??= this.drain().finally(() => { this.sending = null })
    return this.sending
  }

  private async drain() {
    while (this.queue.length > 0) {
      const items = this.queue.slice(0, BATCH)
      let response: Response
      try {
        response = await this.options.fetch(`${this.options.endpoint}/events`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, keepalive: true,
          body: JSON.stringify({ sentAt: this.options.now(), items }),
        })
      } catch { return }
      if (response.status >= 500 || response.status === 429 || response.status === 408) return
      // Anything else is final. Retrying a 400 forever would block everything behind it.
      this.queue.splice(0, items.length)
    }
  }
}
