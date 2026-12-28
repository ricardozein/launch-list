import assert from 'node:assert/strict'
import { test } from 'node:test'
import { addressKey, createLimiter } from '../src/rate-limit.mjs'

test('a key gets its tries inside the window and new ones as old ones pass', () => {
  const limiter = createLimiter({ max: 2, windowMs: 1000 })
  assert.equal(limiter.take('a', 0), true)
  assert.equal(limiter.take('a', 400), true)
  assert.equal(limiter.take('a', 900), false)
  assert.equal(limiter.take('b', 900), true)
  assert.equal(limiter.take('a', 1000), true)
  assert.equal(limiter.take('a', 1300), false)
  assert.equal(limiter.take('a', 1400), true)
})

test('a refused try does not extend the wait', () => {
  const limiter = createLimiter({ max: 1, windowMs: 1000 })
  assert.equal(limiter.take('a', 0), true)
  for (const time of [100, 500, 999]) assert.equal(limiter.take('a', time), false)
  assert.equal(limiter.take('a', 1000), true)
})

test('keys are forgotten after their window, and memory has a ceiling', () => {
  const limiter = createLimiter({ max: 5, windowMs: 1000, maxKeys: 3 })
  for (const key of ['a', 'b', 'c']) assert.equal(limiter.take(key, 0), true)
  assert.equal(limiter.take('d', 500), false)
  assert.equal(limiter.take('a', 500), true)
  assert.equal(limiter.take('d', 1600), true)
  assert.equal(limiter.size(), 1)

  limiter.prune(5000)
  assert.equal(limiter.size(), 0)
})

test('an internet address is counted as itself, and an IPv6 address as its block', () => {
  assert.equal(addressKey('203.0.113.9'), '203.0.113.9')
  assert.equal(addressKey('::ffff:203.0.113.9'), '203.0.113.9')
  assert.equal(addressKey('2001:db8:1:2::10'), '2001:db8:1:2::/64')
  assert.equal(addressKey('2001:0db8:0001:0002:aaaa:bbbb:cccc:dddd'), '2001:db8:1:2::/64')
  assert.equal(addressKey('2001:DB8:1:2::1%eth0'), '2001:db8:1:2::/64')
  assert.equal(addressKey('::1'), '0:0:0:0::/64')
  assert.notEqual(addressKey('2001:db8:1:3::10'), addressKey('2001:db8:1:2::10'))
  for (const missing of [undefined, null, '']) assert.equal(addressKey(missing), 'unknown')
})
