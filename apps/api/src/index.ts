import { Hono } from 'hono'

const app = new Hono()

app.get('/', (c) => c.text('Mimi Harness Running'))

export default {
    port: 7777,
    fetch: app.fetch,
}
