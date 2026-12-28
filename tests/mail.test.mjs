import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createMailer } from '../src/mail.mjs'

test('with no key or no sender there is no mailer', () => {
  assert.equal(createMailer({ apiKey: null, from: 'Lists <lists@nfs.example>' }), null)
  assert.equal(createMailer({ apiKey: 'key', from: null }), null)
})

test('a message goes to the mail service as plain text', async () => {
  const calls = []
  const send = createMailer({ apiKey: 'test-key', from: 'Lists <lists@nfs.example>', fetch: async (url, options) => { calls.push({ url, options }); return { ok: true, status: 200 } } })
  await send({ to: ['owner@nfs.example'], subject: 'Hello', text: 'A line.\n' })

  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://api.resend.com/emails')
  assert.equal(calls[0].options.method, 'POST')
  assert.deepEqual(calls[0].options.headers, { Authorization: 'Bearer test-key', 'Content-Type': 'application/json' })
  assert.deepEqual(JSON.parse(calls[0].options.body), { from: 'Lists <lists@nfs.example>', to: ['owner@nfs.example'], subject: 'Hello', text: 'A line.\n' })
  assert(calls[0].options.signal instanceof AbortSignal)
})

test('a refusal is reported by its status only', async () => {
  const send = createMailer({ apiKey: 'test-key', from: 'lists@nfs.example', fetch: async () => ({ ok: false, status: 403, text: async () => 'owner@nfs.example is not allowed' }) })
  await assert.rejects(send({ to: 'owner@nfs.example', subject: 's', text: 't' }), (error) => error.code === 'MAIL_403' && !error.message.includes('owner@'))
})
