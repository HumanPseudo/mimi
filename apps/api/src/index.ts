import { Hono } from 'hono'
import { asc, eq } from 'drizzle-orm'
import { createHarnessSession } from '@harness/pi-adapter'
import { db } from './db'
import { roleTools, roles, tools } from './db/schema'
import { agentsRoute } from './routes/agents'
import { runsRoute } from './routes/runs'
import { openapi, swaggerHtml } from './openapi'

const app = new Hono()

app.get('/', (c) => c.text('Mimi Harness Running'))
app.get('/openapi.json', (c) => c.json(openapi))
app.get('/docs', (c) => c.html(swaggerHtml))
app.route('/agents', agentsRoute)
app.route('/runs', runsRoute)

app.onError((err, c) => {
  console.error(err)
  return c.json({ ok: false, error: 'internal_error' }, 500)
})

app.post('/test-session', async (c) => {
  try {
    const body = (await c.req.json().catch(() => ({}))) as {
      roleId?: string
      input?: string
    }
    const roleId = typeof body.roleId === 'string' ? body.roleId : undefined
    const input =
      typeof body.input === 'string' && body.input.trim()
        ? body.input.trim()
        : 'List the files in the current directory.'

    const role = roleId
      ? await db.query.roles.findFirst({ where: eq(roles.id, roleId) })
      : await db.query.roles.findFirst({ orderBy: asc(roles.name) })

    if (!role) {
      return c.json({ ok: false, error: 'No role found' }, 404)
    }

    const allowedToolRows = await db
      .select({ name: tools.name })
      .from(roleTools)
      .innerJoin(tools, eq(roleTools.toolId, tools.id))
      .where(eq(roleTools.roleId, role.id))

    const allowedTools = allowedToolRows.map((row) => row.name)

    const session = await createHarnessSession({
      allowedTools,
      systemPrompt: role.systemPrompt ?? null,
    })
    const result = await session.prompt(input)
    return c.json({ ok: true, roleId: role.id, allowedTools, result })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return c.json({ ok: false, error: message }, 500)
  }
})

const parsedPort = Number.parseInt(process.env.PORT ?? '7777', 10)
const port = Number.isFinite(parsedPort) ? parsedPort : 7777

export default {
  port,
  fetch: app.fetch,
}