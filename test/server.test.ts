import { beforeEach, describe, expect, test } from 'vitest'
import type { Hono } from 'hono'
import { armOf, inTraffic, type Draft, type Experiment } from '../src/core/experiment.ts'
import { createApi } from '../src/server/api.ts'
import { seedDemo } from '../src/server/seed.ts'
import { Store } from '../src/server/store.ts'

const draft: Draft = {
  key: 'new-header', name: 'New header', hypothesis: 'It helps.', arms: { control: 'Old', treatment: 'New' }, treatmentShare: 50, traffic: 100, audience: [],
  primary: { event: 'signup', label: 'Sign-ups', kind: 'rate', good: 'up', mde: 0.02 }, guardrails: [],
}
let clock: number
let store: Store
let api: Hono

beforeEach(() => {
  clock = 1_000_000
  store = new Store(':memory:', () => clock)
  api = createApi(store)
})

const post = async (path: string, body: unknown) => {
  const r = await api.request(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) })
  return { status: r.status, body: await r.json() }
}
const running = (patch: Partial<Draft> = {}): Experiment => { const e = store.create({ ...draft, ...patch }); return store.start(e.key, e.revision) }
const exposure = (userId: string, patch: object = {}) => ({ type: 'exposure', id: `x-${userId}`, userId, experiment: draft.key, arm: armOf({ key: draft.key, treatmentShare: 50 }, userId), at: clock, ...patch })
const send = async (items: unknown[], sentAt = clock) => (await post('/events', { sentAt, items })).body.receipts
const rows = (table: string) => store.db.prepare(`SELECT * FROM ${table}`).all()

describe('life of an experiment', () => {
  test('create, start, ramp, stop', async () => {
    expect((await post('/experiments', { ...draft, traffic: 10 })).status).toBe(201)
    expect((await post('/experiments/new-header/start', { revision: 1 })).body).toMatchObject({ status: 'running', startedAt: clock, revision: 2 })
    expect((await post('/experiments/new-header/traffic', { revision: 2, traffic: 50 })).body.traffic).toBe(50)
    clock += 5
    expect((await post('/experiments/new-header/stop', { revision: 3, ship: 'control' })).body).toMatchObject({ status: 'stopped', fallback: 'control', stoppedAt: clock })
    expect(store.audit('new-header').map((a) => a.action)).toEqual(['created', 'started', 'traffic', 'stopped'])
  })

  test('traffic cannot go down while running', async () => {
    running({ traffic: 50 })
    expect((await post('/experiments/new-header/traffic', { revision: 2, traffic: 20 })).status).toBe(409)
    expect(store.get('new-header').traffic).toBe(50)
  })

  test('a stopped experiment cannot restart and a key cannot be reused', async () => {
    running()
    store.stop('new-header', 2, 'control', '')
    expect((await post('/experiments/new-header/start', { revision: 3 })).status).toBe(409)
    expect((await post('/experiments', draft)).status).toBe(409)
  })

  test('a stale revision is refused', async () => {
    running({ traffic: 10 })
    expect((await post('/experiments/new-header/traffic', { revision: 2, traffic: 20 })).status).toBe(200)
    expect((await post('/experiments/new-header/traffic', { revision: 2, traffic: 30 })).status).toBe(409)
    expect(store.get('new-header').traffic).toBe(20)
  })

  test('shipping against the data needs a reason, and the reason is kept', async () => {
    running()
    const refused = await post('/experiments/new-header/stop', { revision: 2, ship: 'treatment', reason: '  ' })
    expect(refused.status).toBe(409)
    expect(store.get('new-header').status).toBe('running')
    expect((await post('/experiments/new-header/stop', { revision: 2, ship: 'treatment', reason: 'Legal asked for it.' })).body.fallback).toBe('treatment')
    expect(store.audit('new-header').at(-1)!.detail).toContain('Legal asked for it.')
  })

  test('bad input gets a readable 400, an unknown key a 404', async () => {
    const bad = await post('/experiments', { ...draft, key: 'Not OK', treatmentShare: 0 })
    expect(bad.status).toBe(400)
    expect(bad.body.error).toContain('key: use lower-case-words-with-dashes')
    expect((await post('/experiments', '{')).status).toBe(400)
    expect((await api.request('/experiments/nope')).status).toBe(404)
    expect((await api.request('/nope')).status).toBe(404)
  })
})

describe('events', () => {
  test('the same id twice is stored once', async () => {
    running()
    const item = { type: 'event', id: 'e1', userId: 'ann', name: 'signup', at: clock }
    expect(await send([item, exposure('ann')])).toEqual([{ id: 'e1', status: 'stored' }, { id: 'x-ann', status: 'stored' }])
    expect((await send([item, exposure('ann')])).map((r: { status: string }) => r.status)).toEqual(['duplicate', 'duplicate'])
    expect(rows('events')).toHaveLength(1)
    expect(rows('exposures')).toHaveLength(1)
  })

  test('one bad item does not cost the others', async () => {
    running()
    const receipts = await send([exposure('ann'), { type: 'exposure', id: 'broken' }, null, exposure('bob', { experiment: 'nope' })])
    expect(receipts.map((r: { reason?: string }) => r.reason)).toEqual([undefined, 'unknown-experiment', 'malformed', 'malformed'])
    expect(rows('exposures')).toHaveLength(1)
  })

  test('refuses an arm the user was not given', async () => {
    running()
    const right = exposure('ann').arm
    const wrong = right === 'control' ? 'treatment' : 'control'
    expect((await send([exposure('ann', { arm: wrong })]))[0].reason).toBe('wrong-arm')
  })

  test('refuses somebody outside the traffic share', async () => {
    const e = running({ traffic: 10 })
    const outsider = ['a', 'b', 'c', 'd', 'e', 'f'].find((id) => !inTraffic(e, id))!
    expect((await send([exposure(outsider)]))[0].reason).toBe('not-enrolled')
  })

  test('late delivery is fine, late exposure is not', async () => {
    running()
    const seen = clock
    clock += 100
    store.stop('new-header', 2, 'control', '')
    clock += 100
    expect((await send([exposure('ann', { at: seen })]))[0].status).toBe('stored')
    expect((await send([exposure('bob')]))[0].reason).toBe('after-stop')
  })

  test('corrects a phone clock that is wrong', async () => {
    running()
    clock += 60_000
    const phone = clock + 3 * 86_400_000
    await send([exposure('ann', { at: phone - 5_000 })], phone)
    expect(rows('exposures')[0]!['at']).toBe(clock - 5_000)
  })

  test('an event is never dated in the future', async () => {
    running()
    await send([exposure('ann', { at: clock + 9_000 })])
    expect(rows('exposures')[0]!['at']).toBe(clock)
  })

  test('a batch that is too big or empty is refused', async () => {
    expect((await post('/events', { sentAt: clock, items: [] })).status).toBe(400)
    expect((await post('/events', { sentAt: clock, items: Array(501).fill({}) })).status).toBe(400)
  })
})

describe('definitions', () => {
  test('answer 304 until something changes, and leave out what browsers do not need', async () => {
    running({ traffic: 10 })
    const first = await api.request('/definitions')
    const etag = first.headers.get('ETag')!
    expect(await first.json()).toEqual([{ key: 'new-header', status: 'running', fallback: 'control', treatmentShare: 50, traffic: 10, audience: [] }])
    expect((await api.request('/definitions', { headers: { 'If-None-Match': etag } })).status).toBe(304)
    store.setTraffic('new-header', 2, 20)
    expect((await api.request('/definitions', { headers: { 'If-None-Match': etag } })).status).toBe(200)
  })

  test('drafts are not handed out', async () => {
    store.create(draft)
    expect(await (await api.request('/definitions')).json()).toEqual([])
  })
})

test('the first exposure is the one that counts', () => {
  running()
  const arm = exposure('ann').arm
  store.ingest([
    { type: 'exposure', id: '2', userId: 'ann', experiment: 'new-header', arm, at: clock + 50 },
    { type: 'exposure', id: '1', userId: 'ann', experiment: 'new-header', arm, at: clock + 10 },
    { type: 'event', id: '3', userId: 'ann', name: 'signup', value: 1, at: clock + 30 },
  ])
  clock += 100
  expect(store.results('new-header').primary.latest.arms[arm]).toMatchObject({ users: 1, sum: 1 })
})

test('the demo data tells the four stories the README promises', () => {
  const demo = seedDemo(':memory:')
  const verdicts = Object.fromEntries(demo.list().map((e) => [e.key, demo.results(e.key).verdict.code]))
  expect(verdicts).toEqual({
    'free-shipping-50': 'guardrail-harm', 'product-video': 'wins', 'buy-button-wording': 'no-difference', 'sticky-cart-bar': 'bad-split',
  })
  const early = demo.results('buy-button-wording').primary.looks.filter((l) => l.comparison && l.comparison.classic.p < 0.05)
  expect(early.length).toBeGreaterThan(0)
})
