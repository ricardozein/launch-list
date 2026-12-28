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
  );
  CREATE TABLE IF NOT EXISTS sign_in_links (
    hash TEXT PRIMARY KEY,
    email TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sessions (
    hash TEXT PRIMARY KEY,
    email TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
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
  const summarize = db.prepare('SELECT list, COUNT(*) AS total, MAX(created_at) AS newest FROM subscribers GROUP BY list')
  const selectPage = db.prepare('SELECT email, created_at, notice FROM subscribers WHERE list = ? ORDER BY id DESC LIMIT ? OFFSET ?')
  const insertLink = db.prepare('INSERT INTO sign_in_links (hash, email, expires_at) VALUES (?, ?, ?)')
  const selectLink = db.prepare('SELECT email FROM sign_in_links WHERE hash = ? AND expires_at > ?')
  const deleteLink = db.prepare('DELETE FROM sign_in_links WHERE hash = ?')
  const insertSession = db.prepare('INSERT INTO sessions (hash, email, created_at, expires_at) VALUES (?, ?, ?, ?)')
  const selectSession = db.prepare('SELECT email FROM sessions WHERE hash = ? AND expires_at > ?')
  const deleteSession = db.prepare('DELETE FROM sessions WHERE hash = ?')
  const deleteOldLinks = db.prepare('DELETE FROM sign_in_links WHERE expires_at <= ?')
  const deleteOldSessions = db.prepare('DELETE FROM sessions WHERE expires_at <= ?')

  return {
    /** Keeps the first row of a repeated address, so its first time stays. */
    add({ list, email, key, notice = null, at }) {
      return insert.run(list, email, key, notice, at).changes === 1 ? 'stored' : 'duplicate'
    },
    counts: () => Object.fromEntries(countAll.all().map(({ list, total }) => [list, total])),
    rows: (list) => selectList.all(list).map((row) => ({ ...row })),
    /** Per list: how many addresses, and when the newest arrived. */
    summary: () => Object.fromEntries(summarize.all().map(({ list, total, newest }) => [list, { total, newest }])),
    /** A part of a list, newest first, for the owner's page. */
    page: (list, limit, offset) => selectPage.all(list, limit, offset).map((row) => ({ ...row })),

    /** The owner's sign-in links and sessions. Each is stored as the hash of its secret value. */
    addSignInLink: ({ hash, email, expiresAt }) => { insertLink.run(hash, email, expiresAt) },
    signInLink: (hash, at) => selectLink.get(hash, at)?.email ?? null,
    /** A link works once: it is gone as soon as it is used. */
    takeSignInLink(hash, at) {
      const email = selectLink.get(hash, at)?.email ?? null
      deleteLink.run(hash)
      return email
    },
    addSession: ({ hash, email, at, expiresAt }) => { insertSession.run(hash, email, at, expiresAt) },
    session: (hash, at) => selectSession.get(hash, at)?.email ?? null,
    removeSession: (hash) => { deleteSession.run(hash) },
    removeExpired: (at) => deleteOldLinks.run(at).changes + deleteOldSessions.run(at).changes,
    remove: (list, key) => deleteOne.run(list, key).changes,
    clear: (list) => deleteList.run(list).changes,
    /** Moves every change into the main file and empties the journal next to it. Run it after a deletion. */
    settle: () => { db.exec('PRAGMA wal_checkpoint(TRUNCATE)') },
    /** Writes a complete copy that is safe to take while the service runs. */
    snapshot: (target) => { copyTo.run(target) },
    close: () => db.close()
  }
}
