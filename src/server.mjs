import { mkdirSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { createApp } from './app.mjs'
import { ConfigError, loadConfig } from './config.mjs'
import { keepDailySnapshot } from './snapshots.mjs'
import { openStore } from './store.mjs'

/** One line of JSON per event. A line never holds an email or an internet address. */
const log = (entry) => console.log(JSON.stringify({ at: new Date().toISOString(), ...entry }))

let config
try {
  config = loadConfig()
} catch (error) {
  if (!(error instanceof ConfigError)) throw error
  console.error(`launch-list cannot start: ${error.message}`)
  process.exit(1)
}

mkdirSync(config.dataDir, { recursive: true })
const store = openStore(join(config.dataDir, 'launch-list.db'))
const app = createApp({ ...config, store, log: (entry) => console.log(JSON.stringify(entry)) })

const server = createServer((req, res) => {
  app.handle(req, res).catch(() => res.destroy())
})
// A form is one small request. Anything slow or long is not a visitor.
server.headersTimeout = 8_000
server.requestTimeout = 10_000
server.keepAliveTimeout = 5_000
server.maxHeadersCount = 60

function housekeeping() {
  app.prune()
  try {
    const { made, removed } = keepDailySnapshot({ store, dir: join(config.dataDir, 'snapshots'), keep: config.snapshotsKept })
    if (made || removed.length) log({ event: 'snapshot', made, removed: removed.length })
  } catch (error) {
    log({ event: 'snapshot_failed', error: error?.code ?? error?.name ?? 'unknown' })
  }
}
housekeeping()
setInterval(housekeeping, 10 * 60 * 1000).unref()

function stop() {
  server.close(() => {
    store.close()
    process.exit(0)
  })
  server.closeIdleConnections()
  setTimeout(() => process.exit(0), 5_000).unref()
}
process.on('SIGTERM', stop)
process.on('SIGINT', stop)

server.listen(config.port, () => log({ event: 'listening', port: config.port, lists: Object.keys(config.lists) }))
