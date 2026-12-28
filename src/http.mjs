/** What the form address and the owner's pages share when they read a request. */

/** Sent with every answer. Nothing here is worth caching or indexing. */
export const HEADERS = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'Strict-Transport-Security': 'max-age=31536000',
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex'
}

export class TooLarge extends Error {}

export function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    if (Number(req.headers['content-length']) > limit) return reject(new TooLarge())
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        req.removeAllListeners('data')
        return reject(new TooLarge())
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

/** The site a request came from. A browser sends Origin with a form post. */
export function originOf(req) {
  if (req.headers.origin) return req.headers.origin
  try {
    return new URL(req.headers.referer).origin
  } catch {
    return null
  }
}

/**
 * The visitor's internet address. A proxy in front writes it into these headers
 * and removes what a client sent. With no proxy a client could write them
 * itself, so they are read only when the proxy is trusted.
 */
export function addressOf(req, trustProxy) {
  if (!trustProxy) return req.socket.remoteAddress
  const forwarded = req.headers['x-real-ip'] ?? String(req.headers['x-forwarded-for'] ?? '').split(',').pop().trim()
  return forwarded || req.socket.remoteAddress
}

export const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)
