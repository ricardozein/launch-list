const ENDPOINT = 'https://api.resend.com/emails'

/**
 * Sends plain-text email through Resend. Returns null when no key is set, so
 * the service runs without email too.
 *
 * Only two kinds of message leave here: a sign-in link for an owner, and a
 * notice that says how many addresses arrived. Neither holds an address of a
 * visitor, so the mail service never sees one.
 */
export function createMailer({ apiKey, from, fetch = globalThis.fetch }) {
  if (!apiKey || !from) return null
  return async function send({ to, subject, text }) {
    const response = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from, to, subject, text }),
      signal: AbortSignal.timeout(10_000)
    })
    // The status only. The answer of the mail service could repeat an address.
    if (!response.ok) throw Object.assign(new Error('The mail service refused the message.'), { code: `MAIL_${response.status}` })
  }
}
