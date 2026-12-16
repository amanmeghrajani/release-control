import { mkdirSync } from 'node:fs'
import { api } from './api.ts'
mkdirSync('.local', { recursive: true })
const service = api(process.env.CONTROL_DB ?? '.local/control.sqlite')
const port = Number(process.env.PORT ?? 4315)
const server = service.app.listen(port, '127.0.0.1', () =>
  console.log('Release Control · http://127.0.0.1:' + port),
)
for (const signal of ['SIGTERM', 'SIGINT'])
  process.once(signal, () => server.close(() => service.close()))
