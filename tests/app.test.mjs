/** What the service answers, stores and logs for each kind of request. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SITE, start } from './helpers.mjs'

const JSON_TYPE = { Accept: 'application/json' }
const ADDRESS = 'Maya.Lindqvist@nfs.example'

async function app(t, options) {
  const running = await start(options)
  t.after(running.close)
  return running
}

test('a plain form post is stored and sent to the success page', async (t) => {
  const { post, store } = await app(t)
  const answer = await post({ email: ADDRESS, 'bot-field': '', notice: 'notice-1' })

  assert.equal(answer.status, 303)
  assert.equal(answer.headers.location, `${SITE}/thanks`)
  assert.equal(answer.body, '')
  assert.deepEqual(store.rows('demo'), [{ email: ADDRESS, created_at: '2026-12-28T12:00:00.000Z', notice: 'notice-1' }])
  assert.deepEqual(store.rows('other'), [])
})

test('a post that asks for JSON gets JSON that the site may read', async (t) => {
  const { post, store } = await app(t)
  const answer = await post({ email: ADDRESS, 'bot-field': '', notice: 'notice-1' }, { headers: JSON_TYPE })

  assert.equal(answer.status, 200)
  assert.match(answer.headers['content-type'], /^application\/json/)
  assert.deepEqual(JSON.parse(answer.body), { ok: true })
  assert.equal(answer.headers['access-control-allow-origin'], SITE)
  assert.equal(answer.headers.vary, 'Origin')
  assert.equal(store.rows('demo').length, 1)
})

test('a repeated address gets the same answer and keeps its first row', async (t) => {
  const { clock, post, store } = await app(t)
  const first = await post({ email: ADDRESS }, { headers: JSON_TYPE })
  clock.time += 60_000
  const second = await post({ email: ADDRESS.toUpperCase() }, { headers: JSON_TYPE })

  assert.equal(second.status, first.status)
  assert.equal(second.body, first.body)
  assert.deepEqual(store.rows('demo'), [{ email: ADDRESS, created_at: '2026-12-28T12:00:00.000Z', notice: null }])
})

test('a filled trap field gets the answer of a real visitor and stores nothing', async (t) => {
  const { logs, post, store } = await app(t)
  const plain = await post({ email: ADDRESS, 'bot-field': 'https://spam.example' })
  const json = await post({ email: ADDRESS, 'bot-field': 'x' }, { headers: JSON_TYPE })

  assert.equal(plain.status, 303)
  assert.equal(plain.headers.location, `${SITE}/thanks`)
  assert.deepEqual(JSON.parse(json.body), { ok: true })
  assert.deepEqual(store.rows('demo'), [])
  assert.deepEqual(logs.map(({ outcome }) => outcome), ['trap', 'trap'])
})

test('only the pages of a list may post to it', async (t) => {
  const { post, store } = await app(t)
  const refused = [
    { Origin: 'https://evil.example' },
    { Origin: 'null' },
    { Origin: 'https://other.example' },
    { Origin: 'http://demo.example' },
    { Origin: `${SITE}.evil.example` },
    { Origin: null },
    { Origin: null, Referer: 'https://evil.example/page' },
    { Origin: null, Referer: 'not a url' }
  ]
  for (const headers of refused) {
    const answer = await post({ email: ADDRESS }, { headers: { ...JSON_TYPE, ...headers } })
    assert.equal(answer.status, 403, JSON.stringify(headers))
    assert.deepEqual(JSON.parse(answer.body), { ok: false, error: 'origin' })
    assert.equal(answer.headers['access-control-allow-origin'], undefined)
  }
  assert.deepEqual(store.rows('demo'), [])

  const second = await post({ email: 'a@second.example' }, { headers: { Origin: 'https://demo.host.example' } })
  const byReferer = await post({ email: 'b@referer.example' }, { headers: { Origin: null, Referer: `${SITE}/data?x=1` } })
  assert.equal(second.status, 303)
  assert.equal(byReferer.status, 303)
  assert.equal(store.rows('demo').length, 2)
})

test('text that is not an address is refused and never repeated in the answer', async (t) => {
  // More tries than one internet address gets in an hour, so the limit is lifted here.
  const { post, store } = await app(t, { limits: { perAddress: { max: 1000, windowMs: 3_600_000 } } })
  const wrong = ['', 'maya', 'maya@', '@nfs.example', 'maya@nfs', 'maya lindqvist@nfs.example', 'maya@nfs.example, x@y.example', '<script>alert(1)</script>@nfs.example', `${'a'.repeat(250)}@nfs.example`]
  for (const email of wrong) {
    const json = await post({ email }, { headers: JSON_TYPE })
    assert.equal(json.status, 400, email)
    assert.deepEqual(JSON.parse(json.body), { ok: false, error: 'invalid_email' })
    assert.equal(json.headers['access-control-allow-origin'], SITE)

    const plain = await post({ email })
    assert.equal(plain.status, 400)
    assert.match(plain.headers['content-type'], /^text\/html/)
    assert.match(plain.body, /That email address does not look right/)
    assert.match(plain.body, /<a href="https:\/\/demo\.example\/">Back to Demo<\/a>/)
    if (email) assert.equal(plain.body.includes(email), false)
    assert.equal(plain.body.includes('script>alert'), false)
  }
  assert.equal((await post({})).status, 400)
  assert.deepEqual(store.rows('demo'), [])
})

test('only a form is read, and only a short one', async (t) => {
  const { post, store } = await app(t)
  const asJson = await post({}, { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: ADDRESS }) })
  const noType = await post({ email: ADDRESS }, { headers: { 'Content-Type': null } })
  const long = await post({ email: ADDRESS, filler: 'x'.repeat(5000) })

  assert.equal(asJson.status, 415)
  assert.equal(noType.status, 415)
  assert.equal(long.status, 413)
  assert.deepEqual(store.rows('demo'), [])
})

test('one internet address has a limit per hour, and others are not affected', async (t) => {
  const { clock, post, store } = await app(t, { limits: { perAddress: { max: 3, windowMs: 3_600_000 } } })
  const from = (ip, email) => post({ email }, { headers: { ...JSON_TYPE, 'X-Real-Ip': ip } })

  for (const n of [1, 2, 3]) assert.equal((await from('203.0.113.9', `p${n}@nfs.example`)).status, 200)
  const over = await from('203.0.113.9', 'p4@nfs.example')
  assert.equal(over.status, 429)
  assert.deepEqual(JSON.parse(over.body), { ok: false, error: 'rate_limited' })
  assert.equal(over.headers['retry-after'], '3600')
  assert.equal(over.headers['access-control-allow-origin'], SITE)
  assert.match((await post({ email: 'p5@nfs.example' }, { headers: { 'X-Real-Ip': '203.0.113.9' } })).body, /Too many tries from this connection/)

  assert.equal((await from('203.0.113.10', 'q1@nfs.example')).status, 200)
  // A wrong address and a filled trap use up tries too.
  for (const fields of [{ email: 'no' }, { email: 'no' }, { email: 'r@nfs.example', 'bot-field': 'x' }]) await post(fields, { headers: { 'X-Real-Ip': '203.0.113.11' } })
  assert.equal((await from('203.0.113.11', 'r@nfs.example')).status, 429)

  clock.time += 3_600_000
  assert.equal((await from('203.0.113.9', 'p4@nfs.example')).status, 200)
  assert.equal(store.rows('demo').length, 5)
})

test('addresses of one IPv6 block count as one visitor', async (t) => {
  const { post } = await app(t, { limits: { perAddress: { max: 2, windowMs: 3_600_000 } } })
  const from = (ip, email) => post({ email }, { headers: { ...JSON_TYPE, 'X-Real-Ip': ip } })

  assert.equal((await from('2001:db8:1:2::10', 'a@nfs.example')).status, 200)
  assert.equal((await from('2001:db8:1:2:aaaa:bbbb:cccc:dddd', 'b@nfs.example')).status, 200)
  assert.equal((await from('2001:db8:1:2::99', 'c@nfs.example')).status, 429)
  assert.equal((await from('2001:db8:1:3::99', 'c@nfs.example')).status, 200)
})

test('a list has a limit per hour from everywhere', async (t) => {
  const { post, logs } = await app(t, { limits: { perList: { max: 2, windowMs: 3_600_000 } } })
  const from = (n) => post({ email: `v${n}@nfs.example` }, { headers: { ...JSON_TYPE, 'X-Real-Ip': `203.0.113.${n}` } })

  assert.equal((await from(1)).status, 200)
  assert.equal((await from(2)).status, 200)
  assert.equal((await from(3)).status, 429)
  assert.equal(logs.at(-1).outcome, 'list_limited')
  const other = await post({ email: 'v@nfs.example' }, { path: '/v1/lists/other', headers: { Origin: 'https://other.example' } })
  assert.equal(other.status, 303)
})

test('every other address and method is refused', async (t) => {
  const { request, post } = await app(t)
  for (const path of ['/', '/v1/lists', '/v1/lists/', '/v1/lists/unknown', '/v1/lists/__proto__', '/v1/lists/constructor', '/v1/lists/demo/x', '/v1/lists/DEMO', '/admin', '/v1/lists/%E0%A4%A']) {
    assert.equal((await post({ email: ADDRESS }, { path })).status, 404, path)
    assert.equal((await request({ path })).status, 404, path)
  }
  for (const method of ['GET', 'PUT', 'DELETE', 'PATCH']) {
    const answer = await request({ method, path: '/v1/lists/demo', headers: { Origin: SITE } })
    assert.equal(answer.status, 405, method)
    assert.equal(answer.headers.allow, 'POST, OPTIONS')
  }
})

test('a preflight is answered for the pages of the list only', async (t) => {
  const { request } = await app(t)
  const ours = await request({ method: 'OPTIONS', path: '/v1/lists/demo', headers: { Origin: SITE } })
  const theirs = await request({ method: 'OPTIONS', path: '/v1/lists/demo', headers: { Origin: 'https://evil.example' } })

  assert.equal(ours.status, 204)
  assert.equal(ours.headers['access-control-allow-origin'], SITE)
  assert.equal(ours.headers['access-control-allow-methods'], 'POST')
  assert.equal(theirs.status, 403)
  assert.equal(theirs.headers['access-control-allow-origin'], undefined)
})

test('the health address answers and shows nothing', async (t) => {
  const { request } = await app(t)
  const get = await request({ path: '/healthz' })
  const head = await request({ method: 'HEAD', path: '/healthz' })

  assert.equal(get.status, 200)
  assert.equal(get.body, 'ok\n')
  assert.equal(head.status, 200)
  assert.equal(head.body, '')
})

test('the notice is kept only when the list knows it, and other fields are ignored', async (t) => {
  const { post, store } = await app(t)
  await post({ email: 'known@nfs.example', notice: 'notice-1', extra: 'ignored', 'form-name': 'old' })
  await post({ email: 'unknown@nfs.example', notice: 'made-up' })
  await post({ email: 'proto@nfs.example', notice: '__proto__' })

  assert.deepEqual(store.rows('demo').map(({ email, notice }) => [email, notice]), [
    ['known@nfs.example', 'notice-1'],
    ['unknown@nfs.example', null],
    ['proto@nfs.example', null]
  ])
})

test('no log line holds an email or an internet address', async (t) => {
  const { logs, post } = await app(t)
  await post({ email: ADDRESS })
  await post({ email: ADDRESS })
  await post({ email: 'wrong' })
  await post({ email: ADDRESS }, { headers: { Origin: 'https://evil.example' } })

  assert.deepEqual(logs.map(({ outcome }) => outcome), ['stored', 'duplicate', 'invalid_email', 'origin'])
  const text = JSON.stringify(logs).toLowerCase()
  for (const secret of ['maya', 'nfs.example', '198.51.100.7', 'evil.example']) assert.equal(text.includes(secret), false, secret)
  for (const entry of logs) assert.deepEqual(Object.keys(entry).sort(), ['at', 'list', 'outcome'])
})

test('every answer carries the protective headers', async (t) => {
  const { post, request } = await app(t)
  const answers = [
    await post({ email: ADDRESS }),
    await post({ email: 'wrong' }),
    await post({ email: ADDRESS }, { headers: { Origin: 'https://evil.example' } }),
    await request({ path: '/healthz' }),
    await request({ path: '/nothing' })
  ]
  for (const { headers, status } of answers) {
    assert.equal(headers['cache-control'], 'no-store', String(status))
    assert.equal(headers['content-security-policy'], "default-src 'none'; frame-ancestors 'none'")
    assert.equal(headers['x-content-type-options'], 'nosniff')
    assert.equal(headers['referrer-policy'], 'no-referrer')
    assert.equal(headers['x-robots-tag'], 'noindex')
    assert.equal(headers['strict-transport-security'], 'max-age=31536000')
  }
})

test('a failure to save is reported without detail', async (t) => {
  const broken = { add: () => { throw Object.assign(new Error(`disk is full, could not write ${ADDRESS}`), { code: 'ERR_SQLITE_ERROR' }) } }
  const { logs, post } = await app(t, { store: broken })
  const json = await post({ email: ADDRESS }, { headers: JSON_TYPE })
  const plain = await post({ email: ADDRESS })

  assert.equal(json.status, 500)
  assert.deepEqual(JSON.parse(json.body), { ok: false, error: 'failed' })
  assert.equal(plain.status, 500)
  assert.match(plain.body, /The form could not be saved/)
  assert.equal(plain.body.includes('disk is full'), false)
  assert.equal(JSON.stringify(logs).includes('Maya'), false)
  assert.equal(logs.at(-1).outcome, 'failed')
})

test('with no trusted proxy, the headers a client writes are not believed', async (t) => {
  const running = await start({ limits: { perAddress: { max: 2, windowMs: 3_600_000 } }, trustProxy: false })
  t.after(running.close)
  const from = (ip, n) => running.post({ email: `s${n}@nfs.example` }, { headers: { ...JSON_TYPE, 'X-Real-Ip': ip, 'X-Forwarded-For': ip } })

  assert.equal((await from('203.0.113.1', 1)).status, 200)
  assert.equal((await from('203.0.113.2', 2)).status, 200)
  assert.equal((await from('203.0.113.3', 3)).status, 429)
})

test('a product name is written into the page as text', async (t) => {
  const { post } = await app(t)
  const page = await post({ email: 'wrong' }, { path: '/v1/lists/other', headers: { Origin: 'https://other.example' } })
  assert.match(page.body, /Back to Other &#38; &#60;Co&#62;<\/a>/)
  assert.equal(page.body.includes('<Co>'), false)
})
