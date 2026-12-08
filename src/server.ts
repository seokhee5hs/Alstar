import { createApi } from './api.ts'
import { openDatabase } from './db.ts'

const db = openDatabase()
const server = createApi(db, Date.now, process.env.PREVIEW_MATCH_ID, process.env.ENABLE_DEMO === '1', process.env.ENABLE_STUDIO === '1')
const port = Number(process.env.PORT ?? '3000')
const host = process.env.HOST ?? '0.0.0.0'

server.listen(port, host, () => console.log(`ALTER STAGE API listening on http://${host}:${port}`))
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => server.close(() => db.close()))
}
