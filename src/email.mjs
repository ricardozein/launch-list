/**
 * The shape a browser accepts in `<input type="email">` (HTML standard), with
 * one change: the domain needs a dot, as an address for a launch email is
 * always on the public internet.
 */
const SHAPE = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/

const MAX_LENGTH = 254
const MAX_LOCAL_PART = 64

/**
 * Returns the address as typed and the key that finds a repeated one, or null
 * when the text is not an address.
 */
export function parseEmail(raw) {
  if (typeof raw !== 'string') return null
  const email = raw.trim()
  if (email.length > MAX_LENGTH || !SHAPE.test(email)) return null
  if (email.lastIndexOf('@') > MAX_LOCAL_PART) return null
  const ending = email.slice(email.lastIndexOf('.') + 1)
  if (ending.length < 2 || /^\d+$/.test(ending)) return null
  return { email, key: email.toLowerCase() }
}
