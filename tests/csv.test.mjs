import assert from 'node:assert/strict'
import { test } from 'node:test'
import { csvCell, listCsv } from '../src/csv.mjs'

test('a value is quoted only when it needs it', () => {
  assert.equal(csvCell('maya@nfs.example'), 'maya@nfs.example')
  assert.equal(csvCell('a,b'), '"a,b"')
  assert.equal(csvCell('say "hi"'), '"say ""hi"""')
  assert.equal(csvCell('two\nlines'), '"two\nlines"')
  for (const empty of [null, undefined, '']) assert.equal(csvCell(empty), '')
})

test('a value that a spreadsheet would run as a formula is made plain text', () => {
  assert.equal(csvCell('=cmd@nfs.example'), "'=cmd@nfs.example")
  assert.equal(csvCell('+1@nfs.example'), "'+1@nfs.example")
  assert.equal(csvCell('-x@nfs.example'), "'-x@nfs.example")
  assert.equal(csvCell('@nfs.example'), "'@nfs.example")
  assert.equal(csvCell('=1+1,"x"'), '"\'=1+1,""x"""')
})

test('a list becomes a header and one line per address', () => {
  assert.equal(listCsv([]), 'email,created_at,notice\n')
  assert.equal(listCsv([{ email: 'a@nfs.example', created_at: '2026-12-28T12:00:00.000Z', notice: 'n1' }, { email: '=b@nfs.example', created_at: '2026-12-28T13:00:00.000Z', notice: null }]),
    "email,created_at,notice\na@nfs.example,2026-12-28T12:00:00.000Z,n1\n'=b@nfs.example,2026-12-28T13:00:00.000Z,\n")
})
