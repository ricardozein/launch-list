/**
 * The owner's commands. The lists are read here and nowhere else: the service
 * has no address that shows them. Run it where the service runs, with the same
 * environment, for example `docker exec <container> node src/cli.mjs counts`.
 *
 * `remove` and `clear` also replace the daily copies, so a deleted address is
 * in no file of the data folder afterwards. A copy that was taken elsewhere is
 * that machine's to delete.
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { hashOf, newToken, SIGN_IN_MINUTES } from './auth.mjs'
import { ConfigError, loadConfig } from './config.mjs'
import { listCsv } from './csv.mjs'
import { parseEmail } from './email.mjs'
import { keepDailySnapshot, replaceSnapshots } from './snapshots.mjs'
import { openStore } from './store.mjs'

const USAGE = `Usage: node src/cli.mjs <command>
  counts                    how many addresses each list holds
  export <list>             the list as CSV: email, created_at, notice
  remove <list> <email>     delete one address, for a person who asks
  clear <list> --yes        delete a whole list
  snapshot                  write today's copy of the database now
  copy <file>               write a complete copy to a new file, for a backup
  sign-in <email>           print a sign-in link for an owner, when email is not at hand`

const fail = (message) => {
  console.error(message)
  process.exit(1)
}

const [command, ...args] = process.argv.slice(2)
if (!command || command === 'help' || command === '--help') {
  console.log(USAGE)
  process.exit(command ? 0 : 1)
}

let config
try {
  config = loadConfig()
} catch (error) {
  if (!(error instanceof ConfigError)) throw error
  fail(error.message)
}

const file = join(config.dataDir, 'launch-list.db')
if (!existsSync(file)) fail(`No database at ${file}. Set DATA_DIR, or run this where the service runs.`)

const snapshots = join(config.dataDir, 'snapshots')

const store = openStore(file)
try {
  const counts = store.counts()
  // A list taken out of the configuration can still hold addresses.
  const names = [...new Set([...Object.keys(config.lists), ...Object.keys(counts)])]
  const listArg = () => (names.includes(args[0]) ? args[0] : fail(`Name a list: ${names.join(', ')}`))

  if (command === 'counts') {
    for (const name of names) console.log(`${name}\t${counts[name] ?? 0}`)
  } else if (command === 'export') {
    process.stdout.write(listCsv(store.rows(listArg())))
  } else if (command === 'remove') {
    const name = listArg()
    if (!args[1]) fail('Name the address to delete.')
    const removed = store.remove(name, args[1].trim().toLowerCase())
    if (removed) {
      store.settle()
      replaceSnapshots({ store, dir: snapshots })
    }
    console.log(removed ? `Deleted the address from ${name}, and replaced the daily copies.` : `That address is not in ${name}.`)
  } else if (command === 'clear') {
    const name = listArg()
    if (args[1] !== '--yes') fail(`This deletes every address of ${name}. Add --yes to do it.`)
    const removed = store.clear(name)
    store.settle()
    replaceSnapshots({ store, dir: snapshots })
    console.log(`Deleted ${removed} ${removed === 1 ? 'address' : 'addresses'} from ${name}, and replaced the daily copies.`)
  } else if (command === 'copy') {
    if (!args[0]) fail('Name the file to write.')
    if (existsSync(args[0])) fail(`${args[0]} exists. Name a new file.`)
    store.snapshot(args[0])
    console.log(`Wrote ${args[0]}`)
  } else if (command === 'sign-in') {
    if (!config.admins.length) fail("The owner's pages are off. Set ADMIN_EMAILS and PUBLIC_URL.")
    const email = parseEmail(args[0])?.key
    if (!config.admins.includes(email)) fail(`Name one of the owners: ${config.admins.join(', ')}`)
    const token = newToken()
    store.addSignInLink({ hash: hashOf(token), email, expiresAt: new Date(Date.now() + SIGN_IN_MINUTES * 60_000).toISOString() })
    console.log(`${config.publicUrl}/admin/session?token=${token}`)
    console.log(`It works once, for ${SIGN_IN_MINUTES} minutes.`)
  } else if (command === 'snapshot') {
    const { file: target, made } = keepDailySnapshot({ store, dir: snapshots, keep: config.snapshotsKept })
    console.log(made ? `Wrote ${target}` : `Today's copy already exists: ${target}`)
  } else {
    fail(USAGE)
  }
} finally {
  store.close()
}
