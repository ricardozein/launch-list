import { createHash, randomBytes } from 'node:crypto'

/** `__Host-` makes a browser accept the cookie only over HTTPS, for this host and the whole site. */
export const COOKIE = '__Host-launch-list'
export const SIGN_IN_MINUTES = 15
export const SESSION_DAYS = 30

/** A value nobody can guess. Only its hash is stored, so a copy of the database signs nobody in. */
export const newToken = () => randomBytes(32).toString('base64url')
export const hashOf = (token) => createHash('sha256').update(String(token)).digest('hex')

export function cookieOf(req) {
  for (const part of String(req.headers.cookie ?? '').split(';')) {
    const [name, ...value] = part.trim().split('=')
    if (name === COOKIE) return value.join('=')
  }
  return null
}

export const sessionCookie = (token) => `${COOKIE}=${token}; Path=/; Max-Age=${SESSION_DAYS * 24 * 60 * 60}; HttpOnly; Secure; SameSite=Lax`
export const noCookie = () => `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`
