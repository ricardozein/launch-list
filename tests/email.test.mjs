import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseEmail } from '../src/email.mjs'

test('addresses a browser field accepts are accepted', () => {
  for (const email of ['maya@nfs.example', 'Maya.Lindqvist+lists@mail.nfs.example', "o'brien@nfs.co.uk", 'a@b.co', 'x_y-z@sub-domain.example.org', '  padded@nfs.example  ']) {
    assert.deepEqual(parseEmail(email), { email: email.trim(), key: email.trim().toLowerCase() }, email)
  }
})

test('everything else is refused', () => {
  const wrong = [
    undefined, null, 42, '', ' ', 'maya', 'maya@', '@nfs.example', 'maya@nfs', 'maya@nfs.', 'maya@.example', 'maya@@nfs.example',
    'maya lindqvist@nfs.example', 'maya@nfs example.org', 'maya@nfs.example\nBcc: x@y.example', 'maya@nfs.example,x@y.example',
    '"maya"@nfs.example', 'maya@nfs.c', 'maya@192.168.0.1', 'maya@-nfs.example', 'maya@nfs-.example', 'm\u00e4ya@nfs.example',
    `${'a'.repeat(65)}@nfs.example`, `maya@${'a'.repeat(64)}.example`, `${'a'.repeat(60)}@${'b.'.repeat(100)}example`
  ]
  for (const email of wrong) assert.equal(parseEmail(email), null, String(email))
})
