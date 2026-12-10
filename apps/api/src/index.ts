import { Hono } from 'hono'
import { createHarnessSession } from '@harness/pi-adapter'

const app = new Hono()

app.get('/', (c) => c.text('Mimi Harness Running'))

app.post('/test-session', async (c) => {
  try {
    const session = await createHarnessSession({ allowedTools: ['read', 'bash'] })
    const result = await session.prompt('List the files in the current directory')
    return c.json({ ok: true, result })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return c.json({ ok: false, error: message }, 500)
  }
})

const parsedPort = Number.parseInt(process.env.PORT ?? "7777", 10)
const port = Number.isFinite(parsedPort) ? parsedPort : 7777

export default {
  port,
  fetch: app.fetch,
}