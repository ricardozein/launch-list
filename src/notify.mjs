const plural = (count) => `${count} new ${count === 1 ? 'address' : 'addresses'}`

/** The notice for the owners: how many arrived per list, and where to see them. Never an address. */
export function noticeFor(counts, { lists, publicUrl, everyMs }) {
  const total = [...counts.values()].reduce((sum, count) => sum + count, 0)
  const [only] = counts.keys()
  const lines = [...counts].map(([name, count]) => `${lists[name]?.product ?? name}: ${plural(count)}`)
  return {
    subject: counts.size === 1 ? `${plural(total)} on the ${lists[only]?.product ?? only} list` : `${plural(total)} on your lists`,
    text: `${lines.join('\n')}

See them: ${publicUrl}/admin${counts.size === 1 ? `?list=${only}` : ''}

This notice holds no address on purpose. You get at most one every ${Math.round(everyMs / 60_000)} minutes.
`
  }
}

/**
 * Tells the owners that addresses arrived. The first one is told at once. After
 * that, what arrives is gathered and told together when the wait has passed, so
 * a busy hour is a handful of emails and not hundreds.
 */
export function createNotifier({ send, to, lists, publicUrl, everyMs, log = () => {}, now = Date.now, setTimer = setTimeout }) {
  const waiting = new Map()
  let lastTry = -Infinity
  let timer = null
  let busy = false

  function schedule() {
    if (timer !== null || busy || !waiting.size) return
    timer = setTimer(flush, Math.max(0, lastTry + everyMs - now()))
    timer?.unref?.()
  }

  async function flush() {
    timer = null
    if (busy || !waiting.size) return
    const counts = new Map(waiting)
    waiting.clear()
    busy = true
    lastTry = now()
    try {
      await send({ to, ...noticeFor(counts, { lists, publicUrl, everyMs }) })
      log({ at: new Date(now()).toISOString(), event: 'notice_sent', lists: [...counts.keys()] })
    } catch (error) {
      // Kept for the next try, one wait from now.
      for (const [name, count] of counts) waiting.set(name, (waiting.get(name) ?? 0) + count)
      log({ at: new Date(now()).toISOString(), event: 'notice_failed', error: error?.code ?? error?.name ?? 'unknown' })
    } finally {
      busy = false
      schedule()
    }
  }

  return {
    /** One address was stored on this list. */
    add(name) {
      waiting.set(name, (waiting.get(name) ?? 0) + 1)
      schedule()
    },
    /** Sends what is waiting now, for a service that is about to stop. */
    flush,
    waiting: () => Object.fromEntries(waiting)
  }
}
