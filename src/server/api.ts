import { createHash } from 'node:crypto'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import { ARMS, DraftSchema, toDefinition } from '../core/experiment.ts'
import { Conflict, NotFound, type Incoming, type Store } from './store.ts'

const id = z.string().min(1).max(100)
const ItemSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('exposure'), id, userId: id, experiment: id, arm: z.enum(ARMS), at: z.number().int() }),
  z.object({ type: z.literal('event'), id, userId: id, name: id, value: z.number().finite().default(1), at: z.number().int() }),
])
const BatchSchema = z.object({ sentAt: z.number().int(), items: z.array(z.unknown()).min(1).max(500) })
const revision = z.number().int().positive()

export function createApi(store: Store): Hono {
  const api = new Hono()

  api.onError((error, c) => {
    if (error instanceof z.ZodError)
      return c.json({ error: error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ') }, 400)
    if (error instanceof SyntaxError) return c.json({ error: 'The body is not valid JSON.' }, 400)
    if (error instanceof Conflict) return c.json({ error: error.message }, 409)
    if (error instanceof NotFound) return c.json({ error: error.message }, 404)
    console.error(error)
    return c.json({ error: 'Something went wrong on the server.' }, 500)
  })

  api.get('/definitions', (c) => {
    const body = JSON.stringify(store.list().filter((e) => e.status !== 'draft').map(toDefinition))
    const etag = `"${createHash('sha256').update(body).digest('base64url').slice(0, 22)}"`
    c.header('ETag', etag)
    c.header('Cache-Control', 'no-cache')
    if (c.req.header('If-None-Match') === etag) return c.body(null, 304)
    return c.body(body, 200, { 'Content-Type': 'application/json' })
  })

  api.post('/events', bodyLimit({ maxSize: 256 * 1024 }), async (c) => {
    const { sentAt, items } = BatchSchema.parse(await c.req.json())
    // Phone clocks are wrong. The time since the event is right, so count back from our own clock.
    const now = store.now()
    const shift = now - sentAt
    const good: Incoming[] = []
    const bad: { id: string | null; status: 'rejected'; reason: string }[] = []
    for (const raw of items) {
      const parsed = ItemSchema.safeParse(raw)
      if (parsed.success) good.push({ ...parsed.data, at: Math.min(now, parsed.data.at + shift) })
      else bad.push({ id: typeof (raw as { id?: unknown } | null)?.id === 'string' ? (raw as { id: string }).id : null, status: 'rejected', reason: 'malformed' })
    }
    return c.json({ receipts: [...store.ingest(good), ...bad] })
  })

  api.get('/experiments', (c) => c.json(store.list().map((experiment) => {
    const { verdict, split } = store.results(experiment.key)
    return { experiment, verdict, users: split.control + split.treatment }
  })))
  api.post('/experiments', async (c) => c.json(store.create(DraftSchema.parse(await c.req.json())), 201))
  api.get('/experiments/:key', (c) => {
    const key = c.req.param('key')
    return c.json({ experiment: store.get(key), results: store.results(key), audit: store.audit(key) })
  })
  api.post('/experiments/:key/start', async (c) =>
    c.json(store.start(c.req.param('key'), z.object({ revision }).parse(await c.req.json()).revision)))
  api.post('/experiments/:key/traffic', async (c) => {
    const body = z.object({ revision, traffic: z.number().min(0).max(100) }).parse(await c.req.json())
    return c.json(store.setTraffic(c.req.param('key'), body.revision, body.traffic))
  })
  api.post('/experiments/:key/stop', async (c) => {
    const body = z.object({ revision, ship: z.enum(ARMS), reason: z.string().max(400).default('') }).parse(await c.req.json())
    return c.json(store.stop(c.req.param('key'), body.revision, body.ship, body.reason))
  })
  api.all('*', (c) => c.json({ error: 'No such endpoint.' }, 404))
  return api
}
