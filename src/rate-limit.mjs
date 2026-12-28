/**
 * Counts tries per key inside a moving window, in memory only. Nothing is
 * written to disk, and a key is forgotten when its window has passed.
 */
export function createLimiter({ max, windowMs, maxKeys = 50_000 }) {
  const tries = new Map()

  const recent = (key, now) => (tries.get(key) ?? []).filter((time) => now - time < windowMs)

  function prune(now = Date.now()) {
    for (const key of [...tries.keys()]) {
      const kept = recent(key, now)
      if (kept.length) tries.set(key, kept)
      else tries.delete(key)
    }
  }

  /** Counts one try. False when the key has used up its window. */
  function take(key, now = Date.now()) {
    const kept = recent(key, now)
    if (kept.length >= max) {
      tries.set(key, kept)
      return false
    }
    if (!tries.has(key) && tries.size >= maxKeys) {
      prune(now)
      // Full of live keys: refuse new ones instead of growing without end.
      if (tries.size >= maxKeys) return false
    }
    kept.push(now)
    tries.set(key, kept)
    return true
  }

  return { take, prune, size: () => tries.size }
}

function groupsOf(address) {
  const [head, tail] = address.split('::')
  const first = head ? head.split(':') : []
  if (tail === undefined) return first
  const last = tail ? tail.split(':') : []
  return [...first, ...Array(Math.max(0, 8 - first.length - last.length)).fill('0'), ...last]
}

/**
 * The key one visitor is counted under. An IPv4 address counts as itself. An
 * IPv6 address counts as its /64, as one connection owns the whole block.
 */
export function addressKey(address) {
  if (typeof address !== 'string' || !address) return 'unknown'
  const mapped = address.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i)
  if (mapped) return mapped[1]
  if (!address.includes(':')) return address
  return groupsOf(address.split('%')[0].toLowerCase())
    .slice(0, 4)
    .map((group) => group.replace(/^0+(?=.)/, ''))
    .join(':') + '::/64'
}
