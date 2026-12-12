import { Hono } from 'hono'
import { eq } from 'drizzle-orm'
import { createHarnessSession } from '@harness/pi-adapter'
import { db } from './db'
import { roleTools, roles, tools } from './db/schema'

const app = new Hono()

app.get('/', (c) => c.text('Mimi Harness Running'))

app.post('/test-session', async (c) => {
  try {
    const body = (await c.req.json().catch(() => ({}))) as { roleId?: string }
    const roleId = typeof body.roleId === 'string' ? body.roleId : undefined

    const role = roleId
      ? await db.query.roles.findFirst({ where: eq(roles.id, roleId) })
      : await db.query.roles.findFirst()

    if (!role) {
      return c.json({ ok: false, error: 'No role found' }, 404)
    }

    const allowedToolRows = await db
      .select({ name: tools.name })
      .from(roleTools)
      .innerJoin(tools, eq(roleTools.toolId, tools.id))
      .where(eq(roleTools.roleId, role.id))

    const allowedTools = allowedToolRows.map((row) => row.name)

    const session = await createHarnessSession({ allowedTools })
    const result = await session.prompt('List the files in the current directory.')
    return c.json({ ok: true, roleId: role.id, allowedTools, result })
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
