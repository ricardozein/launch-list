import { DatabaseSync } from 'node:sqlite'

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS subscribers (
    id INTEGER PRIMARY KEY,
    list TEXT NOT NULL,
    email TEXT NOT NULL,
    email_key TEXT NOT NULL,
    notice TEXT,
    created_at TEXT NOT NULL,
    UNIQUE (list, email_key)
  )
`

/**
 * The addresses, in one SQLite file. A row holds the address, its list, the id
 * of the notice the visitor read and the time. It holds no internet address
 * and nothing about the browser.
 */
export function openStore(path) {
  const db = new DatabaseSync(path)
  db.exec('PRAGMA journal_mode = WAL')
  db.exec('PRAGMA synchronous = FULL')
  db.exec('PRAGMA busy_timeout = 5000')
  // A deleted address is overwritten in the file, not only unlinked.
  db.exec('PRAGMA secure_delete = ON')
  db.exec(SCHEMA)

  const insert = db.prepare('INSERT OR IGNORE INTO subscribers (list, email, email_key, notice, created_at) VALUES (?, ?, ?, ?, ?)')
  const countAll = db.prepare('SELECT list, COUNT(*) AS total FROM subscribers GROUP BY list ORDER BY list')
  const selectList = db.prepare('SELECT email, created_at, notice FROM subscribers WHERE list = ? ORDER BY id')
  const deleteOne = db.prepare('DELETE FROM subscribers WHERE list = ? AND email_key = ?')
  const deleteList = db.prepare('DELETE FROM subscribers WHERE list = ?')
  const copyTo = db.prepare('VACUUM INTO ?')

  return {
    /** Keeps the first row of a repeated address, so its first time stays. */
    add({ list, email, key, notice = null, at }) {
      return insert.run(list, email, key, notice, at).changes === 1 ? 'stored' : 'duplicate'
    },
    counts: () => Object.fromEntries(countAll.all().map(({ list, total }) => [list, total])),
    rows: (list) => selectList.all(list).map((row) => ({ ...row })),
    remove: (list, key) => deleteOne.run(list, key).changes,
    clear: (list) => deleteList.run(list).changes,
    /** Moves every change into the main file and empties the journal next to it. Run it after a deletion. */
    settle: () => { db.exec('PRAGMA wal_checkpoint(TRUNCATE)') },
    /** Writes a complete copy that is safe to take while the service runs. */
    snapshot: (target) => { copyTo.run(target) },
    close: () => db.close()
  }
}
