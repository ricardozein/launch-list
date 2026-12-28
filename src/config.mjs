/**
 * Reads the configuration from the environment. Nothing in it is secret.
 *
 * The lists come from LISTS_JSON, or from the file LISTS_FILE names
 * (`lists.json` by default). `lists.example.json` shows the shape. A list names
 * the sites that may post to it, the page a plain form post is sent to
 * afterwards, and the notices shown next to the form. A notice is the promise
 * the visitor read, so each stored address keeps the id of its notice. When a
 * site changes that text, add a new id and keep the old one.
 *
 * ADMIN_EMAILS turns on the owner's pages, and with RESEND_API_KEY and MAIL_FROM
 * the service also writes to the owners: the sign-in link, and a notice when
 * addresses arrive.
 */
import { existsSync, readFileSync } from 'node:fs'
import { parseEmail } from './email.mjs'

const HOUR = 60 * 60 * 1000
const LIST_NAME = /^[a-z0-9-]{1,40}$/
const NOTICE_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/
const LOCAL = ['localhost', '127.0.0.1', '[::1]']

/** A mistake in the configuration. Its message is written for the person who made it. */
export class ConfigError extends Error {}

const fail = (message) => {
  throw new ConfigError(message)
}

function urlOf(text, what) {
  if (typeof text !== 'string' || !URL.canParse(text)) fail(`${what} must be a full URL.`)
  return new URL(text)
}

function originOf(text, what) {
  const url = urlOf(text, what)
  if (url.origin !== text) fail(`${what} must be an origin with nothing after it, like https://example.com. Got ${text}`)
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOCAL.includes(url.hostname))) fail(`${what} must use https. Only localhost may use http.`)
  return text
}

/** Checks the lists and returns them in the shape the service uses. */
export function parseLists(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('The lists must be a JSON object: { "<name>": { ... } }')
  if (!Object.keys(value).length) fail('Name at least one list.')

  const owner = new Map()
  const lists = {}
  for (const [name, entry] of Object.entries(value)) {
    const at = `List "${name}"`
    if (!LIST_NAME.test(name)) fail(`${at}: a name has 1 to 40 of the characters a-z, 0-9 and "-".`)
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) fail(`${at} must be an object.`)

    const { product, origins, home, thanks, notices = {} } = entry
    if (typeof product !== 'string' || !product.trim() || product.length > 80) fail(`${at}: "product" is the name people know, up to 80 characters.`)
    if (!Array.isArray(origins) || !origins.length) fail(`${at}: "origins" lists the sites that may post to it.`)
    for (const origin of origins) {
      originOf(origin, `${at}: every origin`)
      if (owner.has(origin)) fail(`${origin} is in "${owner.get(origin)}" and in "${name}". A site belongs to one list.`)
      owner.set(origin, name)
    }
    for (const [key, text] of [['home', home], ['thanks', thanks]]) {
      if (!origins.includes(urlOf(text, `${at}: "${key}"`).origin)) fail(`${at}: "${key}" must be a page of one of its origins.`)
    }
    if (!notices || typeof notices !== 'object' || Array.isArray(notices)) fail(`${at}: "notices" must be an object of id and text.`)
    for (const [id, text] of Object.entries(notices)) {
      if (!NOTICE_ID.test(id)) fail(`${at}: the notice id "${id}" may use a-z, 0-9, ".", "_" and "-".`)
      if (typeof text !== 'string' || !text.trim()) fail(`${at}: the notice "${id}" needs its text.`)
    }
    lists[name] = { product: product.trim(), origins: [...origins], home, thanks, notices: { ...notices } }
  }
  return lists
}

function listsFrom(env) {
  const file = env.LISTS_FILE ?? 'lists.json'
  if (!env.LISTS_JSON && !existsSync(file)) fail(`No lists. Set LISTS_JSON, or put them in ${file}. See lists.example.json.`)
  const source = env.LISTS_JSON ? 'LISTS_JSON' : file
  try {
    return JSON.parse(env.LISTS_JSON || readFileSync(file, 'utf8'))
  } catch {
    return fail(`${source} is not valid JSON.`)
  }
}

function whole(env, name, fallback, min, max) {
  if (env[name] === undefined || env[name] === '') return fallback
  const number = Number(env[name])
  if (!Number.isInteger(number) || number < min || number > max) fail(`${name} must be a whole number from ${min} to ${max}.`)
  return number
}

/** The owners' addresses, in small letters, from a text with commas or spaces between them. */
function adminsFrom(env) {
  return String(env.ADMIN_EMAILS ?? '').split(/[\s,;]+/).filter(Boolean).map((text) => parseEmail(text)?.key ?? fail(`ADMIN_EMAILS: "${text}" is not an email address.`))
}

/** The sender is an address, or a name with the address in angle brackets. */
function senderFrom(env) {
  const from = (env.MAIL_FROM ?? '').trim()
  if (!from) return null
  if (!parseEmail(from.match(/<([^<>]+)>$/)?.[1] ?? from)) fail('MAIL_FROM must be an address, or a name with the address in angle brackets: Lists <lists@example.com>')
  return from
}

export function loadConfig(env = process.env) {
  const admins = adminsFrom(env)
  const publicUrl = env.PUBLIC_URL ? originOf(env.PUBLIC_URL, 'PUBLIC_URL') : null
  const from = senderFrom(env)
  const apiKey = env.RESEND_API_KEY || null
  if (admins.length && !publicUrl) fail('ADMIN_EMAILS is set, so PUBLIC_URL must hold the address of this service, like https://forms.example.com')
  if (Boolean(apiKey) !== Boolean(from)) fail('RESEND_API_KEY and MAIL_FROM go together. Set both, or neither.')
  if (from && !admins.length) fail('MAIL_FROM is set but ADMIN_EMAILS is not, so there is nobody to write to.')

  return {
    lists: parseLists(listsFrom(env)),
    limits: {
      /** A form with one address is far below this. */
      bodyBytes: 4096,
      /** Tries from one internet address in an hour. An office can share one, so it is not 1. */
      perAddress: { max: whole(env, 'LIMIT_PER_ADDRESS', 10, 1, 100_000), windowMs: HOUR },
      /** Tries for one list in an hour, from everywhere. It bounds what a flood can store. */
      perList: { max: whole(env, 'LIMIT_PER_LIST', 1000, 1, 10_000_000), windowMs: HOUR }
    },
    /** Daily copies of the database kept next to it. */
    snapshotsKept: whole(env, 'SNAPSHOTS_KEPT', 7, 1, 365),
    dataDir: env.DATA_DIR || 'data',
    port: whole(env, 'PORT', 8080, 1, 65_535),
    /** Off only when visitors reach the service with no proxy in front. */
    trustProxy: env.TRUST_PROXY !== '0',
    /** Who may open the owner's pages. Empty turns the pages off. */
    admins,
    /** The address of this service, for the links in its emails and for its own forms. */
    publicUrl,
    mail: { apiKey, from },
    /** The shortest time between two notices about new addresses. */
    notifyEveryMs: whole(env, 'NOTIFY_EVERY_MINUTES', 10, 1, 1440) * 60 * 1000
  }
}
