import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

const NAME = /^launch-list-\d{4}-\d{2}-\d{2}\.db$/

/**
 * Keeps one copy of the database per day in `dir`, and only the newest `keep`.
 * It guards against a mistake or a damaged file, not against a lost disk: for
 * that, `bin/backup` pulls a copy to another machine.
 */
export function keepDailySnapshot({ store, dir, keep, today = new Date() }) {
  mkdirSync(dir, { recursive: true })
  const file = join(dir, `launch-list-${today.toISOString().slice(0, 10)}.db`)
  const made = !existsSync(file)
  if (made) store.snapshot(file)

  const old = readdirSync(dir).filter((name) => NAME.test(name)).sort().slice(0, -keep)
  for (const name of old) rmSync(join(dir, name))
  return { file, made, removed: old }
}

/**
 * Throws every copy away and writes one of the database as it is now. Used
 * after a deletion, so that a deleted address is in no file on this machine.
 */
export function replaceSnapshots({ store, dir, today = new Date() }) {
  mkdirSync(dir, { recursive: true })
  const old = readdirSync(dir).filter((name) => NAME.test(name))
  for (const name of old) rmSync(join(dir, name))
  const file = join(dir, `launch-list-${today.toISOString().slice(0, 10)}.db`)
  store.snapshot(file)
  return { file, removed: old }
}
