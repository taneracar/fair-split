import { describe, expect, test, vi } from 'vitest'
import { SplitClient } from '../src/client/client.ts'
import { createApi } from '../src/server/api.ts'
import { Store } from '../src/server/store.ts'

const definition = { key: 'new-header', status: 'running', fallback: 'control', treatmentShare: 50, traffic: 100, audience: [] }
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })

/** A fake network. `send` decides how each POST is answered. */
function network(send: () => Response = () => json({ receipts: [] }), definitions: () => Response | Promise<Response> = () => json([definition])) {
  const posts: { sentAt: number; items: { id: string; type: string; userId: string }[] }[] = []
  const fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).endsWith('/definitions')) return definitions()
    posts.push(JSON.parse(String(init!.body)))
    return send()
  })
  return { fetch: fetch as unknown as typeof globalThis.fetch, posts }
}

describe('exposure', () => {
  test('is logged once per page, and only when asked', async () => {
    const net = network()
    const client = new SplitClient({ userId: 'ann', fetch: net.fetch })
    await client.load()
    client.decide('new-header')
    expect(client.pending).toBe(0)
    client.expose('new-header')
    client.expose('new-header')
    expect(client.pending).toBe(1)
  })

  test('is not logged for a forced arm', async () => {
    const client = new SplitClient({ userId: 'ann', fetch: network().fetch, overrides: { 'new-header': 'treatment' } })
    await client.load()
    expect(client.decide('new-header').arm).toBe('treatment')
    client.expose('new-header')
    expect(client.pending).toBe(0)
  })

  test.each([
    ['the network is down', () => Promise.reject(new TypeError('offline'))],
    ['the server fails', () => json({}, 503)],
    ['the answer is not JSON', () => new Response('<html>')],
  ])('when %s everybody gets the control and nothing is logged', async (_, definitions) => {
    const client = new SplitClient({ userId: 'ann', fetch: network(undefined, definitions).fetch })
    await client.load()
    expect(client.decide('new-header')).toEqual({ arm: 'control', enrolled: false, reason: 'unavailable' })
    client.expose('new-header')
    expect(client.pending).toBe(0)
  })

  test('a decision does not change after it has been shown', async () => {
    let current = definition
    const client = new SplitClient({ userId: 'ann', fetch: network(undefined, () => json([current])).fetch })
    await client.load()
    const before = client.decide('new-header')
    current = { ...definition, status: 'stopped', fallback: before.arm === 'control' ? 'treatment' : 'control' }
    await client.load()
    expect(client.decide('new-header')).toEqual(before)
  })
})

describe('sending', () => {
  test('keeps the items and their ids when the server is down, then sends them again', async () => {
    let status = 503
    const net = network(() => json({}, status))
    const client = new SplitClient({ userId: 'ann', fetch: net.fetch })
    client.track('order')
    await client.flush()
    expect(client.pending).toBe(1)
    status = 200
    await client.flush()
    expect(client.pending).toBe(0)
    expect(net.posts[0]!.items[0]!.id).toBe(net.posts[1]!.items[0]!.id)
  })

  test('drops a batch the server will never accept', async () => {
    const client = new SplitClient({ userId: 'ann', fetch: network(() => json({}, 400)).fetch })
    client.track('order')
    await client.flush()
    expect(client.pending).toBe(0)
  })

  test('two flushes at once send one request', async () => {
    const net = network()
    const client = new SplitClient({ userId: 'ann', fetch: net.fetch })
    client.track('order')
    await Promise.all([client.flush(), client.flush()])
    expect(net.posts).toHaveLength(1)
  })

  test('splits a long queue and keeps the order', async () => {
    const net = network()
    let n = 0
    const client = new SplitClient({ userId: 'ann', fetch: net.fetch, newId: () => String(n++) })
    for (let i = 0; i < 250; i++) client.track('order')
    await client.flush()
    expect(net.posts.map((p) => p.items.length)).toEqual([100, 100, 50])
    expect(net.posts.flatMap((p) => p.items.map((i) => Number(i.id)))).toEqual(Array.from({ length: 250 }, (_, i) => i))
  })

  test('a lost answer does not count anybody twice, against the real API', async () => {
    const store = new Store()
    const api = createApi(store)
    store.create({
      key: 'new-header', name: 'n', hypothesis: 'h', arms: { control: 'a', treatment: 'b' }, treatmentShare: 50, traffic: 100, audience: [],
      primary: { event: 'order', label: 'Orders', kind: 'value', good: 'up', mde: 1 }, guardrails: [],
    })
    store.start('new-header', 1)
    let lose = true
    const flaky = async (url: string | URL | Request, init?: RequestInit) => {
      const response = await api.request(String(url), init)
      if (init?.method === 'POST' && lose) { lose = false; throw new TypeError('connection reset') }
      return response
    }
    const client = new SplitClient({ userId: 'ann', endpoint: '', fetch: flaky as typeof globalThis.fetch })
    await client.load()
    client.expose('new-header')
    client.track('order', 40)
    await client.flush()
    expect(client.pending).toBe(2)
    await client.flush()
    expect(client.pending).toBe(0)
    const { arms } = store.results('new-header').primary.latest
    expect(arms.control.users + arms.treatment.users).toBe(1)
    expect(arms.control.sum + arms.treatment.sum).toBe(40)
  })
})
