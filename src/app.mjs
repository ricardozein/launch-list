import { parseEmail } from './email.mjs'
import { addressKey, createLimiter } from './rate-limit.mjs'

const ROUTE = /^\/v1\/lists\/([a-z0-9-]{1,40})$/
const FORM_TYPE = 'application/x-www-form-urlencoded'

/** Sent with every answer. The service shows no page worth framing, caching or indexing. */
const HEADERS = {
  'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
  'Referrer-Policy': 'no-referrer',
  'Strict-Transport-Security': 'max-age=31536000',
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex'
}

/** What a refused request is told: the status, and the page a plain form post gets. */
const REFUSALS = {
  invalid_email: [400, 'That email address does not look right', 'Go back, check the address and send the form again.'],
  rate_limited: [429, 'Too many tries from this connection', 'Please try again in an hour.'],
  origin: [403, 'This form was not sent from our website', 'Open the page again and send the form from there.'],
  unsupported: [415, 'This is not a form', 'Open the page again and send the form from there.'],
  too_large: [413, 'This is too long for a form', 'Open the page again and send the form from there.'],
  method: [405, 'This address only takes a form', 'Open the page again and send the form from there.'],
  not_found: [404, 'Nothing here', 'This address is not a page.'],
  failed: [500, 'The form could not be saved', 'Please try again in a few minutes.']
}

class TooLarge extends Error {}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    if (Number(req.headers['content-length']) > limit) return reject(new TooLarge())
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        req.removeAllListeners('data')
        return reject(new TooLarge())
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

/** The site a request came from. A browser sends Origin with a form post to another site. */
function originOf(req) {
  if (req.headers.origin) return req.headers.origin
  try {
    return new URL(req.headers.referer).origin
  } catch {
    return null
  }
}

/**
 * The visitor's internet address. A proxy in front writes it into these headers
 * and removes what a client sent. With no proxy a client could write them
 * itself, so they are read only when the proxy is trusted.
 */
function addressOf(req, trustProxy) {
  if (!trustProxy) return req.socket.remoteAddress
  const forwarded = req.headers['x-real-ip'] ?? String(req.headers['x-forwarded-for'] ?? '').split(',').pop().trim()
  return forwarded || req.socket.remoteAddress
}

const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)

/** A page for a plain form post. It shows fixed texts only, never what was sent. */
function page(title, text, list) {
  const back = list ? `\n    <p><a href="${escapeHtml(list.home)}">Back to ${escapeHtml(list.product)}</a></p>` : ''
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="robots" content="noindex">
    <title>${title}</title>
  </head>
  <body>
    <h1>${title}</h1>
    <p>${text}</p>${back}
  </body>
</html>
`
}

/**
 * Takes the waiting-list forms.
 *
 * A request is counted against the limits before its address is read, a filled
 * trap field gets the same answer as a real visitor, and a repeated address
 * gets the same answer as a new one. So an answer tells a sender nothing about
 * who is on a list.
 */
export function createApp({ lists, limits, store, trustProxy = true, log = () => {}, now = () => new Date() }) {
  const perAddress = createLimiter(limits.perAddress)
  const perList = createLimiter(limits.perList)

  async function handle(req, res) {
    let name = null
    let list = null
    let allowed = null
    const asJson = String(req.headers.accept ?? '').includes('application/json')

    const send = (status, headers, body = '') => {
      res.writeHead(status, { ...HEADERS, ...(allowed && { 'Access-Control-Allow-Origin': allowed, Vary: 'Origin' }), ...headers })
      res.end(req.method === 'HEAD' ? '' : body)
    }
    const done = (outcome) => {
      log({ at: now().toISOString(), list: name, outcome })
      if (asJson) return send(200, { 'Content-Type': 'application/json' }, '{"ok":true}\n')
      send(303, { Location: list.thanks })
    }
    const refuse = (reason, { outcome = reason, headers = {} } = {}) => {
      const [status, title, text] = REFUSALS[reason]
      log({ at: now().toISOString(), list: name, outcome })
      if (asJson) return send(status, { 'Content-Type': 'application/json', ...headers }, `${JSON.stringify({ ok: false, error: reason })}\n`)
      send(status, { 'Content-Type': 'text/html; charset=utf-8', ...headers }, page(title, text, list))
    }

    try {
      const { pathname } = new URL(req.url, 'http://localhost')
      if (pathname === '/healthz' && ['GET', 'HEAD'].includes(req.method)) return send(200, { 'Content-Type': 'text/plain; charset=utf-8' }, 'ok\n')

      const match = pathname.match(ROUTE)
      if (!match || !Object.hasOwn(lists, match[1])) return refuse('not_found')
      name = match[1]
      list = lists[name]

      const origin = originOf(req)
      if (list.origins.includes(origin)) allowed = origin

      if (req.method === 'OPTIONS') {
        if (!allowed) return refuse('origin')
        return send(204, { 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': 'accept, content-type', 'Access-Control-Max-Age': '600' })
      }
      if (req.method !== 'POST') return refuse('method', { headers: { Allow: 'POST, OPTIONS' } })
      if (!allowed) return refuse('origin')
      if (!String(req.headers['content-type'] ?? '').toLowerCase().startsWith(FORM_TYPE)) return refuse('unsupported')

      let body
      try {
        body = await readBody(req, limits.bodyBytes)
      } catch (error) {
        if (!(error instanceof TooLarge)) throw error
        res.on('finish', () => req.destroy())
        return refuse('too_large', { headers: { Connection: 'close' } })
      }
      const fields = new URLSearchParams(body)

      const time = now().getTime()
      if (!perAddress.take(addressKey(addressOf(req, trustProxy)), time)) return refuse('rate_limited', { headers: { 'Retry-After': '3600' } })
      if (!perList.take(name, time)) return refuse('rate_limited', { outcome: 'list_limited', headers: { 'Retry-After': '3600' } })

      // A person never sees this field, so only a program fills it.
      if (fields.get('bot-field')) return done('trap')

      const parsed = parseEmail(fields.get('email'))
      if (!parsed) return refuse('invalid_email')

      const notice = fields.get('notice')
      done(store.add({
        list: name,
        email: parsed.email,
        key: parsed.key,
        notice: Object.hasOwn(list.notices, notice ?? '') ? notice : null,
        at: now().toISOString()
      }))
    } catch (error) {
      // The name of the error only. Its message could repeat what was sent.
      log({ at: now().toISOString(), list: name, outcome: 'error', error: error?.code ?? error?.name ?? 'unknown' })
      if (res.headersSent) return res.destroy()
      refuse('failed', { outcome: 'failed' })
    }
  }

  return {
    handle,
    /** Forgets the internet addresses whose hour has passed. */
    prune: (time) => { perAddress.prune(time); perList.prune(time) }
  }
}
