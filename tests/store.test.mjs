/** The database file, its daily copies, and what is left of an address after a deletion. */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { keepDailySnapshot, replaceSnapshots } from '../src/snapshots.mjs'
import { openStore } from '../src/store.mjs'

function folder(t) {
  const dir = mkdtempSync(join(tmpdir(), 'launch-list-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
const row = (list, email, at = '2026-12-28T12:00:00.000Z') => ({ list, email, key: email.toLowerCase(), notice: 'n', at })
/** Every byte of every file in a folder, to look for an address that should be gone. */
const bytesIn = (dir) => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => readFileSync(join(entry.parentPath, entry.name)).toString('latin1')).join('')

test('an address is stored once per list, whatever its capitals', (t) => {
  const store = openStore(join(folder(t), 'db'))
  t.after(store.close)

  assert.equal(store.add(row('a', 'Maya@nfs.example')), 'stored')
  assert.equal(store.add(row('a', 'maya@NFS.example', '2027-01-01T00:00:00.000Z')), 'duplicate')
  assert.equal(store.add(row('b', 'maya@nfs.example')), 'stored')
  assert.equal(store.add(row('a', 'second@nfs.example')), 'stored')

  assert.deepEqual(store.counts(), { a: 2, b: 1 })
  assert.deepEqual(store.rows('a'), [
    { email: 'Maya@nfs.example', created_at: '2026-12-28T12:00:00.000Z', notice: 'n' },
    { email: 'second@nfs.example', created_at: '2026-12-28T12:00:00.000Z', notice: 'n' }
  ])
  assert.equal(store.remove('a', 'maya@nfs.example'), 1)
  assert.equal(store.remove('a', 'maya@nfs.example'), 0)
  assert.equal(store.clear('b'), 1)
  assert.deepEqual(store.counts(), { a: 1 })
})

test('the file survives a restart', (t) => {
  const file = join(folder(t), 'db')
  const first = openStore(file)
  first.add(row('a', 'maya@nfs.example'))
  first.close()

  const second = openStore(file)
  t.after(second.close)
  assert.deepEqual(second.counts(), { a: 1 })
  assert.equal(second.add(row('a', 'maya@nfs.example')), 'duplicate')
})

test('one copy is made per day and only the newest are kept', (t) => {
  const dir = folder(t)
  const store = openStore(join(dir, 'db'))
  t.after(store.close)
  store.add(row('a', 'maya@nfs.example'))
  const copies = join(dir, 'snapshots')
  const names = () => readdirSync(copies).sort()

  for (const day of ['24', '25', '26', '27']) assert.equal(keepDailySnapshot({ store, dir: copies, keep: 3, today: new Date(`2026-12-${day}T10:00:00Z`) }).made, true)
  assert.deepEqual(names(), ['launch-list-2026-12-25.db', 'launch-list-2026-12-26.db', 'launch-list-2026-12-27.db'])

  const again = keepDailySnapshot({ store, dir: copies, keep: 3, today: new Date('2026-12-27T23:00:00Z') })
  assert.equal(again.made, false)
  assert.deepEqual(again.removed, [])

  writeFileSync(join(copies, 'notes.txt'), 'not ours')
  keepDailySnapshot({ store, dir: copies, keep: 1, today: new Date('2026-12-28T01:00:00Z') })
  assert.deepEqual(names(), ['launch-list-2026-12-28.db', 'notes.txt'])

  const copy = openStore(join(copies, 'launch-list-2026-12-28.db'))
  t.after(copy.close)
  assert.deepEqual(copy.counts(), { a: 1 })
})

test('a deleted address is in no file afterwards', (t) => {
  const dir = folder(t)
  const store = openStore(join(dir, 'launch-list.db'))
  t.after(store.close)
  const copies = join(dir, 'snapshots')
  for (let n = 0; n < 300; n++) store.add(row('a', `filler-${n}@nfs.example`))
  store.add(row('a', 'forget.me@secret-domain.example'))
  store.add(row('b', 'other.list@keep-domain.example'))
  keepDailySnapshot({ store, dir: copies, keep: 7, today: new Date('2026-12-27T10:00:00Z') })
  keepDailySnapshot({ store, dir: copies, keep: 7, today: new Date('2026-12-28T10:00:00Z') })
  assert.equal(bytesIn(dir).includes('secret-domain'), true)

  assert.equal(store.remove('a', 'forget.me@secret-domain.example'), 1)
  store.settle()
  const { removed } = replaceSnapshots({ store, dir: copies, today: new Date('2026-12-28T11:00:00Z') })

  assert.equal(removed.length, 2)
  assert.deepEqual(readdirSync(copies), ['launch-list-2026-12-28.db'])
  assert.equal(bytesIn(dir).includes('secret-domain'), false)
  assert.equal(bytesIn(dir).includes('keep-domain'), true)

  store.clear('a')
  store.settle()
  replaceSnapshots({ store, dir: copies, today: new Date('2026-12-28T12:00:00Z') })
  assert.equal(bytesIn(dir).includes('filler-'), false)
  assert.deepEqual(store.counts(), { b: 1 })
})
