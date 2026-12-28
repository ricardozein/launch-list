/** The configuration: what is accepted, and what a mistake is told. */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { ConfigError, loadConfig, parseLists } from '../src/config.mjs'

const list = (changes = {}) => ({
  product: 'Demo',
  origins: ['https://demo.example'],
  home: 'https://demo.example/',
  thanks: 'https://demo.example/thanks',
  notices: { 'one-email': 'One email, then the list is deleted.' },
  ...changes
})
const refused = (value, pattern) => assert.throws(() => parseLists(value), (error) => error instanceof ConfigError && pattern.test(error.message), String(pattern))

test('the example file is a valid configuration', () => {
  const example = JSON.parse(readFileSync(new URL('../lists.example.json', import.meta.url), 'utf8'))
  assert.deepEqual(Object.keys(parseLists(example)), ['my-product'])
})

test('a list keeps its sites, pages and notices', () => {
  const lists = parseLists({ demo: list({ product: '  Demo  ', origins: ['https://demo.example', 'http://localhost:5173'] }), other: list({ origins: ['https://other.example'], home: 'https://other.example/', thanks: 'https://other.example/done', notices: undefined }) })
  assert.deepEqual(lists.demo, { product: 'Demo', origins: ['https://demo.example', 'http://localhost:5173'], home: 'https://demo.example/', thanks: 'https://demo.example/thanks', notices: { 'one-email': 'One email, then the list is deleted.' } })
  assert.deepEqual(lists.other.notices, {})
})

test('a mistake is refused with a message that names it', () => {
  refused(null, /must be a JSON object/)
  refused([], /must be a JSON object/)
  refused({}, /at least one list/)
  refused({ 'Bad Name': list() }, /a name has 1 to 40/)
  refused({ demo: 'x' }, /must be an object/)
  refused({ demo: list({ product: '' }) }, /"product"/)
  refused({ demo: list({ origins: [] }) }, /"origins"/)
  refused({ demo: list({ origins: ['https://demo.example/'] }) }, /nothing after it/)
  refused({ demo: list({ origins: ['https://demo.example/path'] }) }, /nothing after it/)
  refused({ demo: list({ origins: ['http://demo.example'] }) }, /must use https/)
  refused({ demo: list({ origins: ['demo.example'] }) }, /full URL/)
  refused({ demo: list({ thanks: 'https://evil.example/thanks' }) }, /"thanks" must be a page of one of its origins/)
  refused({ demo: list({ home: '/home' }) }, /"home" must be a full URL/)
  refused({ demo: list({ notices: { 'Bad Id': 'text' } }) }, /notice id/)
  refused({ demo: list({ notices: { ok: ' ' } }) }, /needs its text/)
  refused({ demo: list(), again: list() }, /A site belongs to one list/)
})

test('the lists come from LISTS_JSON, or from a file', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'launch-list-config-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'lists.json')
  writeFileSync(file, JSON.stringify({ fromfile: list() }))

  assert.deepEqual(Object.keys(loadConfig({ LISTS_FILE: file }).lists), ['fromfile'])
  assert.deepEqual(Object.keys(loadConfig({ LISTS_FILE: file, LISTS_JSON: JSON.stringify({ fromenv: list() }) }).lists), ['fromenv'])
  assert.throws(() => loadConfig({ LISTS_FILE: join(dir, 'missing.json') }), /No lists\. Set LISTS_JSON/)
  assert.throws(() => loadConfig({ LISTS_JSON: '{ not json' }), /LISTS_JSON is not valid JSON/)
  writeFileSync(file, 'nope')
  assert.throws(() => loadConfig({ LISTS_FILE: file }), /lists\.json is not valid JSON/)
})

test('the other settings have defaults and limits', () => {
  const LISTS_JSON = JSON.stringify({ demo: list() })
  const defaults = loadConfig({ LISTS_JSON })
  assert.deepEqual(defaults.limits, { bodyBytes: 4096, perAddress: { max: 10, windowMs: 3_600_000 }, perList: { max: 1000, windowMs: 3_600_000 } })
  assert.deepEqual([defaults.snapshotsKept, defaults.dataDir, defaults.port, defaults.trustProxy], [7, 'data', 8080, true])

  const set = loadConfig({ LISTS_JSON, LIMIT_PER_ADDRESS: '3', LIMIT_PER_LIST: '50', SNAPSHOTS_KEPT: '2', DATA_DIR: '/data', PORT: '9000', TRUST_PROXY: '0' })
  assert.deepEqual([set.limits.perAddress.max, set.limits.perList.max, set.snapshotsKept, set.dataDir, set.port, set.trustProxy], [3, 50, 2, '/data', 9000, false])

  for (const wrong of [{ PORT: 'abc' }, { PORT: '0' }, { LIMIT_PER_ADDRESS: '1.5' }, { LIMIT_PER_LIST: '-1' }, { SNAPSHOTS_KEPT: '0' }]) {
    assert.throws(() => loadConfig({ LISTS_JSON, ...wrong }), ConfigError, JSON.stringify(wrong))
  }
})

test('the owner pages and the email settings are checked together', () => {
  const LISTS_JSON = JSON.stringify({ demo: list() })
  const off = loadConfig({ LISTS_JSON })
  assert.deepEqual([off.admins, off.publicUrl, off.mail, off.notifyEveryMs], [[], null, { apiKey: null, from: null }, 600_000])

  const on = loadConfig({ LISTS_JSON, ADMIN_EMAILS: ' Owner@NFS.example, second@nfs.example ', PUBLIC_URL: 'https://forms.example', RESEND_API_KEY: 'key', MAIL_FROM: 'Lists <lists@mail.nfs.example>', NOTIFY_EVERY_MINUTES: '30' })
  assert.deepEqual(on.admins, ['owner@nfs.example', 'second@nfs.example'])
  assert.equal(on.publicUrl, 'https://forms.example')
  assert.deepEqual(on.mail, { apiKey: 'key', from: 'Lists <lists@mail.nfs.example>' })
  assert.equal(on.notifyEveryMs, 1_800_000)
  assert.equal(loadConfig({ LISTS_JSON, ADMIN_EMAILS: 'owner@nfs.example', PUBLIC_URL: 'https://forms.example', RESEND_API_KEY: 'key', MAIL_FROM: 'lists@mail.nfs.example' }).mail.from, 'lists@mail.nfs.example')

  const wrong = [
    [{ ADMIN_EMAILS: 'owner@nfs.example' }, /PUBLIC_URL must hold the address of this service/],
    [{ ADMIN_EMAILS: 'owner@nfs.example, nope', PUBLIC_URL: 'https://forms.example' }, /"nope" is not an email address/],
    [{ ADMIN_EMAILS: 'owner@nfs.example', PUBLIC_URL: 'https://forms.example/admin' }, /nothing after it/],
    [{ ADMIN_EMAILS: 'owner@nfs.example', PUBLIC_URL: 'http://forms.example' }, /must use https/],
    [{ ADMIN_EMAILS: 'owner@nfs.example', PUBLIC_URL: 'https://forms.example', RESEND_API_KEY: 'key' }, /go together/],
    [{ ADMIN_EMAILS: 'owner@nfs.example', PUBLIC_URL: 'https://forms.example', MAIL_FROM: 'lists@nfs.example' }, /go together/],
    [{ ADMIN_EMAILS: 'owner@nfs.example', PUBLIC_URL: 'https://forms.example', RESEND_API_KEY: 'key', MAIL_FROM: 'Lists' }, /MAIL_FROM must be an address/],
    [{ RESEND_API_KEY: 'key', MAIL_FROM: 'lists@nfs.example' }, /nobody to write to/],
    [{ NOTIFY_EVERY_MINUTES: '0' }, /NOTIFY_EVERY_MINUTES/]
  ]
  for (const [env, pattern] of wrong) assert.throws(() => loadConfig({ LISTS_JSON, ...env }), (error) => error instanceof ConfigError && pattern.test(error.message), JSON.stringify(env))
})
