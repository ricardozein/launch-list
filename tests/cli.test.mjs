/** The owner's commands, run as a person would run them. */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { hashOf } from '../src/auth.mjs'
import { openStore } from '../src/store.mjs'

const CLI = new URL('../src/cli.mjs', import.meta.url).pathname
const page = (site) => ({ product: site, origins: [`https://${site}.example`], home: `https://${site}.example/`, thanks: `https://${site}.example/thanks` })
const LISTS_JSON = JSON.stringify({ fieldforfield: page('fieldforfield'), claimgrep: page('claimgrep') })

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'launch-list-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = openStore(join(dir, 'launch-list.db'))
  store.add({ list: 'fieldforfield', email: 'Maya@nfs.example', key: 'maya@nfs.example', notice: 'one-email-2026-12', at: '2026-12-28T12:00:00.000Z' })
  store.add({ list: 'fieldforfield', email: 'second@nfs.example', key: 'second@nfs.example', notice: null, at: '2026-12-28T13:00:00.000Z' })
  store.add({ list: 'claimgrep', email: 'dev@nfs.example', key: 'dev@nfs.example', notice: 'one-email-2026-12', at: '2026-12-28T14:00:00.000Z' })
  store.close()
  const run = (...args) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [CLI, ...args], { env: { PATH: process.env.PATH, DATA_DIR: dir, LISTS_JSON }, encoding: 'utf8' })
    return { status, stdout, stderr }
  }
  return { dir, run }
}

test('counts and export show the lists', (t) => {
  const { run } = setup(t)
  assert.deepEqual(run('counts'), { status: 0, stdout: 'fieldforfield\t2\nclaimgrep\t1\n', stderr: '' })
  assert.equal(run('export', 'fieldforfield').stdout, 'email,created_at,notice\nMaya@nfs.example,2026-12-28T12:00:00.000Z,one-email-2026-12\nsecond@nfs.example,2026-12-28T13:00:00.000Z,\n')
})

test('remove deletes one address and says when it was not there', (t) => {
  const { dir, run } = setup(t)
  run('snapshot')
  assert.match(run('remove', 'fieldforfield', ' MAYA@nfs.example ').stdout, /^Deleted the address from fieldforfield/)
  assert.match(run('remove', 'fieldforfield', 'maya@nfs.example').stdout, /^That address is not in fieldforfield/)
  assert.equal(run('counts').stdout, 'fieldforfield\t1\nclaimgrep\t1\n')
  assert.equal(readdirSync(join(dir, 'snapshots')).length, 1)
})

test('clear needs --yes and deletes one list only', (t) => {
  const { run } = setup(t)
  const asked = run('clear', 'fieldforfield')
  assert.equal(asked.status, 1)
  assert.match(asked.stderr, /Add --yes/)
  assert.equal(run('counts').stdout, 'fieldforfield\t2\nclaimgrep\t1\n')

  assert.match(run('clear', 'fieldforfield', '--yes').stdout, /^Deleted 2 addresses from fieldforfield/)
  assert.equal(run('counts').stdout, 'fieldforfield\t0\nclaimgrep\t1\n')
})

test('a wrong command, a wrong list and a missing database are explained', (t) => {
  const { run } = setup(t)
  assert.equal(run().status, 1)
  assert.equal(run('help').status, 0)
  assert.equal(run('drop-everything').status, 1)
  assert.match(run('export', 'nope').stderr, /Name a list: fieldforfield, claimgrep/)
  assert.match(run('remove', 'fieldforfield').stderr, /Name the address/)

  const empty = mkdtempSync(join(tmpdir(), 'launch-list-empty-'))
  t.after(() => rmSync(empty, { recursive: true, force: true }))
  const missing = spawnSync(process.execPath, [CLI, 'counts'], { env: { PATH: process.env.PATH, DATA_DIR: empty, LISTS_JSON }, encoding: 'utf8' })
  assert.equal(missing.status, 1)
  assert.match(missing.stderr, /No database at/)
  assert.equal(existsSync(join(empty, 'launch-list.db')), false)

  const noLists = spawnSync(process.execPath, [CLI, 'counts'], { env: { PATH: process.env.PATH, DATA_DIR: empty, LISTS_FILE: join(empty, 'none.json') }, encoding: 'utf8' })
  assert.equal(noLists.status, 1)
  assert.match(noLists.stderr, /No lists\. Set LISTS_JSON/)
})

test('a list that left the configuration can still be exported and cleared', (t) => {
  const { dir } = setup(t)
  const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { env: { PATH: process.env.PATH, DATA_DIR: dir, LISTS_JSON: JSON.stringify({ claimgrep: page('claimgrep') }) }, encoding: 'utf8' })

  assert.equal(run('counts').stdout, 'claimgrep\t1\nfieldforfield\t2\n')
  assert.match(run('export', 'fieldforfield').stdout, /Maya@nfs\.example/)
  assert.match(run('clear', 'fieldforfield', '--yes').stdout, /^Deleted 2 addresses/)
})

test('copy writes a complete copy to a new file and never over an old one', (t) => {
  const { dir, run } = setup(t)
  const target = join(dir, 'copy.db')

  assert.equal(run('copy', target).stdout, `Wrote ${target}\n`)
  const copy = openStore(target)
  t.after(copy.close)
  assert.deepEqual(copy.counts(), { claimgrep: 1, fieldforfield: 2 })

  const again = run('copy', target)
  assert.equal(again.status, 1)
  assert.match(again.stderr, /exists\. Name a new file/)
  assert.match(run('copy').stderr, /Name the file to write/)
})

test('sign-in prints a link for an owner, and only for an owner', (t) => {
  const { dir } = setup(t)
  const env = { PATH: process.env.PATH, DATA_DIR: dir, LISTS_JSON, ADMIN_EMAILS: 'owner@nfs.example', PUBLIC_URL: 'https://forms.example' }
  const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { env, encoding: 'utf8' })

  const made = run('sign-in', 'Owner@nfs.example')
  assert.equal(made.status, 0)
  const [, token] = made.stdout.match(/^https:\/\/forms\.example\/admin\/session\?token=([\w-]{43})\nIt works once, for 15 minutes\.\n$/)
  const store = openStore(join(dir, 'launch-list.db'))
  t.after(store.close)
  assert.equal(store.signInLink(hashOf(token), new Date().toISOString()), 'owner@nfs.example')

  assert.match(run('sign-in', 'stranger@nfs.example').stderr, /Name one of the owners: owner@nfs\.example/)
  assert.match(run('sign-in').stderr, /Name one of the owners/)
  const off = spawnSync(process.execPath, [CLI, 'sign-in', 'owner@nfs.example'], { env: { PATH: process.env.PATH, DATA_DIR: dir, LISTS_JSON }, encoding: 'utf8' })
  assert.match(off.stderr, /The owner's pages are off/)
})

test('an exported address that looks like a formula is made plain text', (t) => {
  const { dir, run } = setup(t)
  const store = openStore(join(dir, 'launch-list.db'))
  store.add({ list: 'claimgrep', email: '=cmd@nfs.example', key: '=cmd@nfs.example', notice: null, at: '2026-12-28T15:00:00.000Z' })
  store.close()
  assert.match(run('export', 'claimgrep').stdout, /\n'=cmd@nfs\.example,2026-12-28T15:00:00\.000Z,\n$/)
})
