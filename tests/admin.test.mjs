/** The owner's pages: who gets in, what they show, and what they never give away. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { hashOf } from '../src/auth.mjs'
import { openStore } from '../src/store.mjs'
import { OWNER, SERVICE, start } from './helpers.mjs'

const FORM = { Origin: SERVICE, 'Content-Type': 'application/x-www-form-urlencoded' }
const body = (fields) => new URLSearchParams(fields).toString()
/** The mailer is not awaited by the page, so a test gives it a turn before it looks. */
const settle = () => new Promise((resolve) => setImmediate(resolve))

async function running(t, options = {}) {
  const service = await start({ admins: [OWNER], ...options })
  t.after(service.close)
  const get = (path, cookie) => service.request({ path, headers: cookie ? { Cookie: cookie } : {} })
  const post = (path, fields, headers = {}) => service.request({ method: 'POST', path, headers: { ...FORM, 'X-Real-Ip': '198.51.100.7', ...headers }, body: body(fields) })
  /** Asks for a link, reads it from the email and returns its token. */
  const linkFor = async (email = OWNER) => {
    await post('/admin/sign-in', { email })
    await settle()
    return service.sent.at(-1).text.match(/\/admin\/session\?token=([\w-]+)/)[1]
  }
  /** Signs in and returns the cookie a browser would send back. */
  const signIn = async () => {
    const answer = await post('/admin/session', { token: await linkFor() })
    return answer.headers['set-cookie'][0].split(';')[0]
  }
  return { ...service, get, linkFor, post, signIn }
}

const add = (store, list, email, at = '2026-12-28T12:00:00.000Z', notice = 'notice-1') => store.add({ list, email, key: email.toLowerCase(), notice, at })

test('without an owner there are no such pages', async (t) => {
  const service = await start()
  t.after(service.close)
  for (const path of ['/admin', '/admin/sign-in', '/admin/style.css', '/admin/export?list=demo']) assert.equal((await service.request({ path })).status, 404, path)
})

test('a visitor who is not signed in is sent to the sign-in page', async (t) => {
  const { get } = await running(t)
  for (const path of ['/admin', '/admin?list=demo', '/admin/export?list=demo']) {
    const answer = await get(path)
    assert.equal(answer.status, 303, path)
    assert.equal(answer.headers.location, '/admin/sign-in')
    assert.equal(answer.body, '')
  }
  assert.equal((await get('/admin', '__Host-launch-list=made-up')).status, 303)

  const page = await get('/admin/sign-in')
  assert.equal(page.status, 200)
  assert.match(page.body, /<form method="POST" action="\/admin\/sign-in"/)
  assert.match(page.body, /<input id="email" name="email" type="email"/)
  assert.equal(page.headers['content-security-policy'], "default-src 'none'; style-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'")
  assert.equal(page.headers['cache-control'], 'no-store')
  assert.equal(page.headers['x-frame-options'], 'DENY')
  // Found in a real browser: under `no-referrer` it sends these forms with `Origin: null`, and signing in fails.
  assert.equal(page.headers['referrer-policy'], 'same-origin')
  assert.equal(page.headers['x-robots-tag'], 'noindex')
  assert.equal(page.headers['access-control-allow-origin'], undefined)

  const style = await get('/admin/style.css')
  assert.equal(style.status, 200)
  assert.match(style.headers['content-type'], /^text\/css/)
})

test('a link goes to an owner, and to nobody else, with the same answer', async (t) => {
  const { logs, post, sent } = await running(t)
  const owner = await post('/admin/sign-in', { email: ` ${OWNER.toUpperCase()} ` })
  await settle()
  assert.equal(owner.status, 200)
  assert.match(owner.body, /Check your inbox/)
  assert.equal(sent.length, 1)
  assert.equal(sent[0].to, OWNER)
  assert.equal(sent[0].subject, 'Sign in to launch-list')
  assert.match(sent[0].text, /https:\/\/forms\.example\/admin\/session\?token=[\w-]{43}\n/)
  assert.match(sent[0].text, /works once, for 15 minutes/)

  for (const email of ['stranger@nfs.example', 'not an address', '']) {
    const other = await post('/admin/sign-in', { email })
    assert.equal(other.status, 200)
    assert.equal(other.body, owner.body, email)
  }
  await settle()
  assert.equal(sent.length, 1)
  assert.deepEqual(logs.map(({ event }) => event), ['sign_in_sent', 'sign_in_ignored', 'sign_in_ignored', 'sign_in_ignored'])
  assert.equal(JSON.stringify(logs).toLowerCase().includes('nfs.example'), false)
})

test('a form of these pages is taken only from these pages', async (t) => {
  const { linkFor, post, sent } = await running(t)
  const token = await linkFor()
  for (const headers of [{ Origin: 'https://evil.example' }, { Origin: 'https://demo.example' }, { Origin: 'null' }]) {
    assert.equal((await post('/admin/sign-in', { email: OWNER }, headers)).status, 403)
    assert.equal((await post('/admin/session', { token }, headers)).status, 403)
    assert.equal((await post('/admin/sign-out', {}, headers)).status, 403)
  }
  await settle()
  assert.equal(sent.length, 1, 'no email for a form sent from elsewhere')
  assert.equal((await post('/admin/session', { token })).status, 303, 'and the link was not used up')
})

test('asking for links is limited, so nobody can fill the inbox of an owner', async (t) => {
  const { post, sent, logs } = await running(t)
  for (let n = 0; n < 8; n++) assert.equal((await post('/admin/sign-in', { email: OWNER })).status, 200)
  await settle()
  assert.equal(sent.length, 5)
  assert.equal(logs.filter(({ event }) => event === 'sign_in_limited').length, 3)

  await post('/admin/sign-in', { email: OWNER }, { 'X-Real-Ip': '203.0.113.50' })
  await settle()
  assert.equal(sent.length, 6, 'another connection still gets its link')
})

test('the link opens a session on the click, once, and for a short time', async (t) => {
  const { clock, get, linkFor, post, store } = await running(t)
  const token = await linkFor()
  assert.equal(store.signInLink(token, new Date(clock.time).toISOString()), null, 'the link is stored as a hash')
  assert.equal(store.signInLink(hashOf(token), new Date(clock.time).toISOString()), OWNER)

  // A mail scanner that opens the link changes nothing.
  for (const _ of [1, 2]) {
    const page = await get(`/admin/session?token=${token}`)
    assert.equal(page.status, 200)
    assert.match(page.body, new RegExp(`<input type="hidden" name="token" value="${token}">`))
  }

  const answer = await post('/admin/session', { token })
  assert.equal(answer.status, 303)
  assert.equal(answer.headers.location, '/admin')
  const [cookie] = answer.headers['set-cookie']
  assert.match(cookie, /^__Host-launch-list=[\w-]{43}; Path=\/; Max-Age=2592000; HttpOnly; Secure; SameSite=Lax$/)
  assert.equal((await get('/admin', cookie.split(';')[0])).status, 200)

  const again = await post('/admin/session', { token })
  assert.equal(again.status, 400)
  assert.match(again.body, /This link does not work any more/)
  assert.equal(again.headers['set-cookie'], undefined)
  assert.equal((await get(`/admin/session?token=${token}`)).status, 404)

  const late = await linkFor()
  clock.time += 15 * 60 * 1000
  assert.equal((await get(`/admin/session?token=${late}`)).status, 404)
  assert.equal((await post('/admin/session', { token: late })).status, 400)
  for (const wrong of ['', 'made-up', '"><script>alert(1)</script>']) {
    const page = await get(`/admin/session?token=${encodeURIComponent(wrong)}`)
    assert.equal(page.status, 404)
    assert.equal(page.body.includes('<script>'), false)
  }
})

test('the lists are shown newest first, with what each visitor read', async (t) => {
  const { get, signIn, store } = await running(t)
  add(store, 'demo', 'first@nfs.example', '2026-12-27T09:30:00.000Z')
  add(store, 'demo', 'second@nfs.example', '2026-12-28T11:05:59.000Z', null)
  add(store, 'other', '<b>bold</b>@nfs.example', '2026-12-28T08:00:00.000Z')
  const cookie = await signIn()

  const page = await get('/admin', cookie)
  assert.equal(page.status, 200)
  assert.match(page.body, /<h1>Demo<\/h1>/)
  assert.match(page.body, /2 addresses\. The newest arrived on 2026-12-28 11:05\. Times are UTC\./)
  assert(page.body.indexOf('second@nfs.example') < page.body.indexOf('first@nfs.example'), 'newest first')
  assert.match(page.body, /<td>first@nfs\.example<\/td><td>2026-12-27 09:30<\/td><td>notice-1<\/td>/)
  assert.match(page.body, /<td>second@nfs\.example<\/td><td>2026-12-28 11:05<\/td><td><\/td>/)
  assert.match(page.body, /<a href="\/admin\?list=demo" class="current" aria-current="page">Demo <span>2<\/span><\/a>/)
  assert.match(page.body, /<a href="\/admin\?list=other">Other &#38; &#60;Co&#62; <span>1<\/span><\/a>/)
  assert.match(page.body, /<dt>notice-1<\/dt><dd>One email, then the list is deleted\.<\/dd>/)
  assert.match(page.body, new RegExp(`<span>${OWNER}</span>`))
  assert.match(page.body, /href="\/admin\/export\?list=demo"/)
  assert.equal(page.body.includes('bold'), false, 'only the chosen list is on the page')

  const other = await get('/admin?list=other', cookie)
  assert.match(other.body, /<td>&#60;b&#62;bold&#60;\/b&#62;@nfs\.example<\/td>/)
  assert.equal(other.body.includes('<b>bold'), false)
  assert.match(other.body, /1 address\. The newest/)

  const unknown = await get('/admin?list=nope&page=abc', cookie)
  assert.match(unknown.body, /<h1>Demo<\/h1>/)
})

test('an empty list says so, and a long one is cut into pages', async (t) => {
  const { get, signIn, store } = await running(t)
  const cookie = await signIn()
  const empty = await get('/admin', cookie)
  assert.match(empty.body, /0 addresses\./)
  assert.match(empty.body, /No address yet\./)
  assert.equal(empty.body.includes('<table>'), false)

  for (let n = 1; n <= 150; n++) add(store, 'demo', `n${String(n).padStart(3, '0')}@nfs.example`, `2026-12-28T10:${String(n % 60).padStart(2, '0')}:00.000Z`)
  const first = await get('/admin', cookie)
  assert.equal(first.body.match(/<tr><td>/g).length, 100)
  assert.match(first.body, /n150@nfs\.example/)
  assert.match(first.body, /<span>Newer<\/span>\s+<span>Page 1 of 2<\/span>\s+<a href="\/admin\?list=demo&amp;page=2">Older<\/a>/)

  const second = await get('/admin?list=demo&page=2', cookie)
  assert.equal(second.body.match(/<tr><td>/g).length, 50)
  assert.match(second.body, /n001@nfs\.example/)
  assert.match(second.body, /<a href="\/admin\?list=demo&amp;page=1">Newer<\/a>/)
  assert.equal((await get('/admin?list=demo&page=99', cookie)).body.match(/<tr><td>/g).length, 50, 'a page past the end is the last one')
})

test('a list is downloaded as CSV, safe to open in a spreadsheet', async (t) => {
  const { get, signIn, store } = await running(t)
  add(store, 'demo', 'first@nfs.example', '2026-12-27T09:30:00.000Z')
  add(store, 'demo', '=cmd@nfs.example', '2026-12-28T11:05:00.000Z', null)
  const cookie = await signIn()

  const file = await get('/admin/export?list=demo', cookie)
  assert.equal(file.status, 200)
  assert.equal(file.headers['content-type'], 'text/csv; charset=utf-8')
  assert.equal(file.headers['content-disposition'], 'attachment; filename="demo-2026-12-28.csv"')
  assert.equal(file.body, "email,created_at,notice\nfirst@nfs.example,2026-12-27T09:30:00.000Z,notice-1\n'=cmd@nfs.example,2026-12-28T11:05:00.000Z,\n")
  assert.equal((await get('/admin/export?list=nope', cookie)).status, 404)
  assert.equal((await get('/admin/export', cookie)).status, 404)
})

test('signing out ends the session, and so do time and leaving the owners', async (t) => {
  const store = openStore(':memory:')
  const { clock, get, post, signIn } = await running(t, { store })
  const cookie = await signIn()
  assert.equal((await get('/admin', cookie)).status, 200)

  // The same database and cookie, in a service where this address is no longer an owner.
  const without = await start({ store, admins: ['someone.else@nfs.example'] })
  t.after(without.close)
  assert.equal((await without.request({ path: '/admin', headers: { Cookie: cookie } })).status, 303)

  const out = await post('/admin/sign-out', {}, { Cookie: cookie })
  assert.equal(out.status, 303)
  assert.equal(out.headers.location, '/admin/sign-in')
  assert.match(out.headers['set-cookie'][0], /^__Host-launch-list=; Path=\/; Max-Age=0;/)
  assert.equal((await get('/admin', cookie)).status, 303)

  const second = await signIn()
  clock.time += 30 * 24 * 60 * 60 * 1000 - 1000
  assert.equal((await get('/admin', second)).status, 200)
  clock.time += 2000
  assert.equal((await get('/admin', second)).status, 303)
})

test('old links and sessions are swept away', async (t) => {
  const { app, clock, linkFor, signIn, store } = await running(t)
  await signIn()
  await linkFor()
  const at = () => new Date(clock.time).toISOString()
  assert.equal(store.removeExpired(at()), 0)
  clock.time += 16 * 60 * 1000
  app.prune(clock.time)
  assert.equal(store.removeExpired(at()), 0, 'the unused link went with the sweep')
  clock.time += 31 * 24 * 60 * 60 * 1000
  assert.equal(store.removeExpired(at()), 1, 'and the session goes when its time has passed')
})

test('with no email set up the page says how to get a link', async (t) => {
  const { get, post, sent } = await running(t, { mailer: null })
  assert.match((await get('/admin/sign-in')).body, /has no email set up/)
  const answer = await post('/admin/sign-in', { email: OWNER })
  assert.equal(answer.status, 200)
  assert.equal(sent.length, 0)
})

test('a mail service that fails does not break the page', async (t) => {
  const { logs, post } = await running(t, { mailer: async () => { throw Object.assign(new Error(`could not write to ${OWNER}`), { code: 'MAIL_500' }) } })
  assert.equal((await post('/admin/sign-in', { email: OWNER })).status, 200)
  await settle()
  assert.deepEqual(logs.at(-1).event, 'sign_in_failed')
  assert.equal(logs.at(-1).error, 'MAIL_500')
  assert.equal(JSON.stringify(logs).includes('owner@'), false)
})

test('other addresses and methods under /admin are refused', async (t) => {
  const { get, request, signIn } = await running(t)
  const cookie = await signIn()
  for (const path of ['/admin/', '/admin/users', '/admin/sign-out', '/admin/session/extra']) assert.equal((await get(path, cookie)).status, 404, path)
  for (const method of ['PUT', 'DELETE', 'PATCH']) {
    const answer = await request({ method, path: '/admin', headers: { Cookie: cookie, Origin: SERVICE } })
    assert.equal(answer.status, 405, method)
  }
  assert.equal((await request({ method: 'POST', path: '/admin', headers: { ...FORM, Cookie: cookie } })).status, 404)
})

test('the form address works as before when the pages are on', async (t) => {
  const { post: _post, request, store } = await running(t)
  const answer = await request({ method: 'POST', path: '/v1/lists/demo', headers: { Origin: 'https://demo.example', 'Content-Type': 'application/x-www-form-urlencoded', 'X-Real-Ip': '198.51.100.9' }, body: body({ email: 'visitor@nfs.example' }) })
  assert.equal(answer.status, 303)
  assert.equal(answer.headers['content-security-policy'], "default-src 'none'; frame-ancestors 'none'")
  assert.deepEqual(store.counts(), { demo: 1 })
})
