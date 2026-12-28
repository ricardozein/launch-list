/**
 * The owner's pages, under /admin: the lists, a CSV download, and signing in.
 *
 * Signing in has no password. An owner types an address, and if it is one of
 * the owners' addresses, a link goes to it. The link works once and for a few
 * minutes, and it opens a session kept in a cookie. Only the hash of a link or
 * a session is stored, so a copy of the database signs nobody in.
 *
 * These pages only read. Deleting is done with the command line.
 */
import { readFileSync } from 'node:fs'
import { cookieOf, hashOf, newToken, noCookie, SESSION_DAYS, sessionCookie, SIGN_IN_MINUTES } from './auth.mjs'
import { listCsv } from './csv.mjs'
import { parseEmail } from './email.mjs'
import { addressOf, escapeHtml as e, HEADERS, originOf, readBody } from './http.mjs'
import { addressKey, createLimiter } from './rate-limit.mjs'

const STYLE = readFileSync(new URL('./admin.css', import.meta.url), 'utf8')
/** The pages load one style sheet of their own and send forms to themselves. Nothing else. */
const POLICY = "default-src 'none'; style-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"
const PER_PAGE = 100
const HOUR = 60 * 60 * 1000
const MINUTE = 60 * 1000

const layout = (title, body) => `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="robots" content="noindex">
    <title>${e(title)} · launch-list</title>
    <link rel="stylesheet" href="/admin/style.css">
  </head>
  <body>
${body}
  </body>
</html>
`

const small = (title, text, more = '') => layout(title, `    <main class="small">
      <p class="brand">launch-list</p>
      <h1>${e(title)}</h1>
      <p>${text}</p>${more}
    </main>`)

const plural = (count) => `${count} ${count === 1 ? 'address' : 'addresses'}`
const when = (iso) => `${iso.slice(0, 10)} ${iso.slice(11, 16)}`

export function createAdmin({ lists, store, admins, publicUrl, mailer = null, trustProxy = true, log = () => {}, now = () => new Date() }) {
  // Asking for a link sends an email, so it is limited: per internet address, and in total.
  const perAddress = createLimiter({ max: 5, windowMs: HOUR })
  const everyone = createLimiter({ max: 30, windowMs: HOUR })
  const note = (event) => log({ at: now().toISOString(), event })

  const send = (req, res, status, headers, body = '') => {
    // `same-origin` and not `no-referrer`: with no referrer at all, a browser sends the forms of these pages
    // with `Origin: null`, and they could not be told from a form sent by another site.
    res.writeHead(status, { ...HEADERS, 'Referrer-Policy': 'same-origin', 'Content-Security-Policy': POLICY, 'X-Frame-Options': 'DENY', ...headers })
    res.end(req.method === 'HEAD' ? '' : body)
  }
  const html = (req, res, status, body, headers = {}) => send(req, res, status, { 'Content-Type': 'text/html; charset=utf-8', ...headers }, body)
  const go = (req, res, location, headers = {}) => send(req, res, 303, { Location: location, ...headers })

  /** The owner behind a request, or null. An address taken off the owners' list is signed out at once. */
  function sessionOf(req) {
    const token = cookieOf(req)
    if (!token) return null
    const hash = hashOf(token)
    const email = store.session(hash, now().toISOString())
    return email && admins.includes(email) ? { email, hash } : null
  }

  /** A form of these pages was sent from these pages. It stops another site from sending it for the owner. */
  const fromHere = (req) => originOf(req) === publicUrl
  const fieldsOf = async (req) => new URLSearchParams(await readBody(req, 2048))
  const refused = (req, res) => html(req, res, 403, small('That did not come from this page', 'Open the page again and send the form from there.'))
  const deadLink = (req, res, status) => html(req, res, status, small('This link does not work any more', 'A link works once, for 15 minutes.', '\n      <p><a class="button" href="/admin/sign-in">Ask for a new link</a></p>'))

  function signInPage(req, res) {
    if (sessionOf(req)) return go(req, res, '/admin')
    const withoutMail = mailer ? '' : '\n      <p class="hint">This service has no email set up, so it cannot send the link. The person who runs it can make one with the command <code>sign-in</code>.</p>'
    html(req, res, 200, small('Sign in', 'Type your address. If it is an owner of this service, a sign-in link goes to it.', `
      <form method="POST" action="/admin/sign-in" class="stack">
        <label for="email">Email address</label>
        <input id="email" name="email" type="email" autocomplete="email" required>
        <button class="button" type="submit">Send me the link</button>
      </form>${withoutMail}`))
  }

  async function askForLink(req, res) {
    if (!fromHere(req)) return refused(req, res)
    const fields = await fieldsOf(req)
    const time = now().getTime()
    const email = parseEmail(fields.get('email'))?.key
    const within = perAddress.take(addressKey(addressOf(req, trustProxy)), time) && everyone.take('all', time)

    if (!within) note('sign_in_limited')
    else if (!email || !admins.includes(email) || !mailer) note('sign_in_ignored')
    else {
      const token = newToken()
      store.addSignInLink({ hash: hashOf(token), email, expiresAt: new Date(time + SIGN_IN_MINUTES * MINUTE).toISOString() })
      // Not awaited: the answer takes the same time for an owner and for anybody else.
      mailer({
        to: email,
        subject: 'Sign in to launch-list',
        text: `Open this link to sign in to launch-list:\n\n${publicUrl}/admin/session?token=${token}\n\nThe link works once, for ${SIGN_IN_MINUTES} minutes. If you did not ask for it, ignore this email.\n`
      }).then(() => note('sign_in_sent'), (error) => log({ at: now().toISOString(), event: 'sign_in_failed', error: error?.code ?? error?.name ?? 'unknown' }))
    }
    // The same page in every case, so it does not say whose address is an owner.
    html(req, res, 200, small('Check your inbox', `If that address is an owner of this service, a sign-in link is on its way. It works once, for ${SIGN_IN_MINUTES} minutes.`))
  }

  /** The link from the email. It shows a button and signs in on the click, so a mail scanner that opens links does not use the link up. */
  function confirmPage(req, res, token) {
    if (!token || !store.signInLink(hashOf(token), now().toISOString())) return deadLink(req, res, 404)
    html(req, res, 200, small('Sign in', 'Press the button to open the lists on this device.', `
      <form method="POST" action="/admin/session" class="stack">
        <input type="hidden" name="token" value="${e(token)}">
        <button class="button" type="submit">Sign in</button>
      </form>`))
  }

  async function startSession(req, res) {
    if (!fromHere(req)) return refused(req, res)
    const fields = await fieldsOf(req)
    const at = now()
    const email = store.takeSignInLink(hashOf(fields.get('token') ?? ''), at.toISOString())
    if (!email || !admins.includes(email)) return deadLink(req, res, 400)

    const token = newToken()
    store.addSession({ hash: hashOf(token), email, at: at.toISOString(), expiresAt: new Date(at.getTime() + SESSION_DAYS * 24 * HOUR).toISOString() })
    note('signed_in')
    go(req, res, '/admin', { 'Set-Cookie': sessionCookie(token) })
  }

  function signOut(req, res) {
    if (!fromHere(req)) return refused(req, res)
    const session = sessionOf(req)
    if (session) store.removeSession(session.hash)
    go(req, res, '/admin/sign-in', { 'Set-Cookie': noCookie() })
  }

  /** The configured lists first, then any list that still holds addresses after it left the configuration. */
  const namesWith = (summary) => [...new Set([...Object.keys(lists), ...Object.keys(summary)])]

  function listsPage(req, res, url, session) {
    const summary = store.summary()
    const names = namesWith(summary)
    const name = names.includes(url.searchParams.get('list')) ? url.searchParams.get('list') : names[0]
    const list = lists[name]
    const total = summary[name]?.total ?? 0
    const pages = Math.max(1, Math.ceil(total / PER_PAGE))
    const number = Math.min(pages, Math.max(1, Number.parseInt(url.searchParams.get('page') ?? '1', 10) || 1))
    const rows = store.page(name, PER_PAGE, (number - 1) * PER_PAGE)
    const link = (page) => `/admin?list=${encodeURIComponent(name)}&amp;page=${page}`

    const tabs = names.map((item) => `        <a href="/admin?list=${encodeURIComponent(item)}"${item === name ? ' class="current" aria-current="page"' : ''}>${e(lists[item]?.product ?? item)} <span>${summary[item]?.total ?? 0}</span></a>`).join('\n')
    const table = rows.length
      ? `      <div class="scroll">
        <table>
          <thead><tr><th scope="col">Email</th><th scope="col">Received</th><th scope="col">Notice</th></tr></thead>
          <tbody>
${rows.map((row) => `            <tr><td>${e(row.email)}</td><td>${e(when(row.created_at))}</td><td>${e(row.notice ?? '')}</td></tr>`).join('\n')}
          </tbody>
        </table>
      </div>`
      : '      <p class="empty">No address yet.</p>'
    const paging = pages > 1
      ? `
      <nav class="pages" aria-label="Pages">
        ${number > 1 ? `<a href="${link(number - 1)}">Newer</a>` : '<span>Newer</span>'}
        <span>Page ${number} of ${pages}</span>
        ${number < pages ? `<a href="${link(number + 1)}">Older</a>` : '<span>Older</span>'}
      </nav>`
      : ''
    const notices = list && Object.keys(list.notices).length
      ? `
      <section class="notices">
        <h2>Notices</h2>
        <p>The text that stood next to the form, by its id.</p>
        <dl>
${Object.entries(list.notices).map(([id, text]) => `          <dt>${e(id)}</dt><dd>${e(text)}</dd>`).join('\n')}
        </dl>
      </section>`
      : ''

    html(req, res, 200, layout(lists[name]?.product ?? name, `    <header class="top">
      <p class="brand">launch-list</p>
      <form method="POST" action="/admin/sign-out">
        <span>${e(session.email)}</span>
        <button type="submit">Sign out</button>
      </form>
    </header>
    <main>
      <nav class="lists" aria-label="Lists">
${tabs}
      </nav>
      <h1>${e(lists[name]?.product ?? name)}</h1>
      <p class="meta">${plural(total)}${total ? `. The newest arrived on ${e(when(summary[name].newest))}. Times are UTC` : ''}.</p>
      <p><a class="button" href="/admin/export?list=${encodeURIComponent(name)}">Download as CSV</a></p>
${table}${paging}${notices}
      <p class="hint">These pages only read. An address or a whole list is deleted with the command line: see the README.</p>
    </main>`))
  }

  function exportCsv(req, res, url) {
    const name = url.searchParams.get('list')
    if (!namesWith(store.summary()).includes(name)) return html(req, res, 404, small('Nothing here', 'This address is not a page.'))
    send(req, res, 200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${name}-${now().toISOString().slice(0, 10)}.csv"`
    }, listCsv(store.rows(name)))
  }

  async function handle(req, res, url) {
    const { pathname } = url
    const reading = req.method === 'GET' || req.method === 'HEAD'
    const posting = req.method === 'POST'
    if (!reading && !posting) return html(req, res, 405, small('Not possible here', 'This address does not take that.'), { Allow: 'GET, HEAD, POST' })

    if (pathname === '/admin/style.css' && reading) return send(req, res, 200, { 'Content-Type': 'text/css; charset=utf-8' }, STYLE)
    if (pathname === '/admin/sign-in') return reading ? signInPage(req, res) : askForLink(req, res)
    if (pathname === '/admin/session') return reading ? confirmPage(req, res, url.searchParams.get('token')) : startSession(req, res)
    if (pathname === '/admin/sign-out' && posting) return signOut(req, res)

    if ((pathname === '/admin' || pathname === '/admin/export') && reading) {
      const session = sessionOf(req)
      if (!session) return go(req, res, '/admin/sign-in')
      return pathname === '/admin' ? listsPage(req, res, url, session) : exportCsv(req, res, url)
    }
    html(req, res, 404, small('Nothing here', 'This address is not a page.'))
  }

  return {
    handle,
    /** Forgets the tries of the last hour, and the links and sessions that have run out. */
    prune(time = now().getTime()) {
      perAddress.prune(time)
      everyone.prune(time)
      store.removeExpired(new Date(time).toISOString())
    }
  }
}
