import { serve } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import { Hono } from 'hono'
import { createApi } from './api.ts'
import { seedDemo } from './seed.ts'

const port = Number(process.env['PORT'] ?? 5215)
const store = seedDemo(process.env['DB'] ?? ':memory:')
const app = new Hono()
app.route('/api', createApi(store))
app.use('*', serveStatic({ root: 'dist' }))
app.get('*', serveStatic({ path: 'dist/index.html' }))
serve({ fetch: app.fetch, port, hostname: '127.0.0.1' }, () => console.log(`fair-split on http://localhost:${port}`))
