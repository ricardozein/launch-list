import { createServer, request as httpRequest } from 'node:http'
import { createAdmin } from '../src/admin.mjs'
import { createApp } from '../src/app.mjs'
import { openStore } from '../src/store.mjs'

export const SITE = 'https://demo.example'
/** Where the service itself lives, for the owner's pages and the links in its emails. */
export const SERVICE = 'https://forms.example'
export const OWNER = 'owner@nfs.example'

export const LISTS = {
  demo: {
    product: 'Demo',
    origins: [SITE, 'https://demo.host.example'],
    home: `${SITE}/`,
    thanks: `${SITE}/thanks`,
    notices: { 'notice-1': 'One email, then the list is deleted.' }
  },
  other: {
    product: 'Other & <Co>',
    origins: ['https://other.example'],
    home: 'https://other.example/',
    thanks: 'https://other.example/thanks',
    notices: {}
  }
}

const HOUR = 60 * 60 * 1000
export const LIMITS = { bodyBytes: 4096, perAddress: { max: 10, windowMs: HOUR }, perList: { max: 1000, windowMs: HOUR } }

/** Sends exactly these headers. `fetch` would decide some of them itself. */
function send(base, { method = 'GET', path = '/', headers = {}, body = '' }) {
  return new Promise((resolve, reject) => {
    const req = httpRequest(base + path, { method, headers: { ...(body && { 'Content-Length': Buffer.byteLength(body) }), ...headers } }, (res) => {
      const chunks = []
      res.on('data', (chunk) => chunks.push(chunk))
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }))
    })
    req.on('error', reject)
    req.end(body)
  })
}

/** The app on a free port, with an empty database in memory and a clock the test can move. */
export async function start({ limits = {}, store = openStore(':memory:'), trustProxy = true, admins = [], mailer, notifier = null, startAt = '2026-12-28T12:00:00.000Z' } = {}) {
  const logs = []
  const sent = []
  const clock = { time: new Date(startAt).getTime() }
  const log = (entry) => logs.push(entry)
  const now = () => new Date(clock.time)
  // The owner's pages exist only when there is an owner. Mail goes into `sent` unless the test brings its own.
  const admin = admins.length ? createAdmin({ lists: LISTS, store, admins, publicUrl: SERVICE, mailer: mailer === undefined ? async (message) => { sent.push(message) } : mailer, trustProxy, log, now }) : null
  const app = createApp({ lists: LISTS, limits: { ...LIMITS, ...limits }, store, admin, notifier, trustProxy, log, now })
  const server = createServer((req, res) => app.handle(req, res))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`

  const request = (options) => send(base, options)
  /** A form post from the site, unless the test says otherwise. A header set to null is left out. */
  const post = (fields, { path = '/v1/lists/demo', headers = {}, body } = {}) => {
    const all = { Origin: SITE, 'Content-Type': 'application/x-www-form-urlencoded', 'X-Real-Ip': '198.51.100.7', ...headers }
    for (const name of Object.keys(all)) if (all[name] === null) delete all[name]
    return request({ method: 'POST', path, headers: all, body: body ?? new URLSearchParams(fields).toString() })
  }
  const close = () => new Promise((resolve) => {
    server.close(resolve)
    server.closeAllConnections()
  })
  return { app, base, clock, close, logs, post, request, sent, store }
}
