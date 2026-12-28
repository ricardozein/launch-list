/** The notice to the owners: when it goes out, what it says, and what it never says. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createNotifier, noticeFor } from '../src/notify.mjs'
import { LISTS, OWNER, SERVICE, start } from './helpers.mjs'

const TEN_MINUTES = 10 * 60 * 1000

/** A notifier whose clock and timers the test moves by hand. */
function setup({ send } = {}) {
  const sent = []
  const logs = []
  const timers = []
  const clock = { time: 1_000_000 }
  const notifier = createNotifier({
    send: send ?? (async (message) => { sent.push(message) }),
    to: [OWNER],
    lists: LISTS,
    publicUrl: SERVICE,
    everyMs: TEN_MINUTES,
    log: (entry) => logs.push(entry),
    now: () => clock.time,
    setTimer: (run, delay) => { timers.push({ run, delay }); return {} }
  })
  /** Lets the waiting timer fire, after the time it asked for. */
  const fire = async () => {
    const { run, delay } = timers.shift()
    clock.time += delay
    await run()
  }
  return { clock, fire, logs, notifier, sent, timers }
}

test('the first address is told at once', async () => {
  const { fire, notifier, sent, timers } = setup()
  notifier.add('demo')
  assert.deepEqual(timers.map(({ delay }) => delay), [0])
  await fire()

  assert.equal(sent.length, 1)
  assert.deepEqual(sent[0].to, [OWNER])
  assert.equal(sent[0].subject, '1 new address on the Demo list')
  assert.match(sent[0].text, /^Demo: 1 new address\n/)
  assert.match(sent[0].text, /See them: https:\/\/forms\.example\/admin\?list=demo\n/)
  assert.match(sent[0].text, /at most one every 10 minutes/)
  assert.deepEqual(notifier.waiting(), {})
})

test('what arrives during the wait is told together when it ends', async () => {
  const { clock, fire, notifier, sent, timers } = setup()
  notifier.add('demo')
  await fire()

  clock.time += 60_000
  notifier.add('demo')
  notifier.add('other')
  notifier.add('demo')
  assert.deepEqual(timers.map(({ delay }) => delay), [TEN_MINUTES - 60_000], 'one timer, for the rest of the wait')
  assert.equal(sent.length, 1)
  await fire()

  assert.equal(sent.length, 2)
  assert.equal(sent[1].subject, '3 new addresses on your lists')
  assert.match(sent[1].text, /^Demo: 2 new addresses\nOther & <Co>: 1 new address\n/)
  assert.match(sent[1].text, /See them: https:\/\/forms\.example\/admin\n/)
  assert.equal(timers.length, 0)
})

test('after a quiet time the next address is told at once again', async () => {
  const { clock, fire, notifier, sent, timers } = setup()
  notifier.add('demo')
  await fire()
  clock.time += TEN_MINUTES + 1
  notifier.add('demo')
  assert.deepEqual(timers.map(({ delay }) => delay), [0])
  await fire()
  assert.equal(sent.length, 2)
})

test('a notice that could not be sent is kept and tried again later', async () => {
  let failing = true
  const sent = []
  const { fire, logs, notifier, timers } = setup({ send: async (message) => { if (failing) throw Object.assign(new Error('refused for owner@nfs.example'), { code: 'MAIL_500' }); sent.push(message) } })
  notifier.add('demo')
  await fire()
  assert.deepEqual(notifier.waiting(), { demo: 1 })
  assert.deepEqual(timers.map(({ delay }) => delay), [TEN_MINUTES])
  assert.deepEqual(logs.map(({ event, error }) => [event, error]), [['notice_failed', 'MAIL_500']])

  notifier.add('demo')
  failing = false
  await fire()
  assert.equal(sent.length, 1)
  assert.equal(sent[0].subject, '2 new addresses on the Demo list')
  assert.equal(JSON.stringify(logs).includes('owner@'), false)
})

test('a service that stops sends what is waiting, and nothing when nothing waits', async () => {
  const { fire, notifier, sent } = setup()
  await notifier.flush()
  assert.equal(sent.length, 0)

  notifier.add('demo')
  await fire()
  notifier.add('other')
  await notifier.flush()
  assert.equal(sent.length, 2)
  assert.equal(sent[1].subject, '1 new address on the Other & <Co> list')
})

test('a notice never holds an address of a visitor', () => {
  const { subject, text } = noticeFor(new Map([['demo', 2]]), { lists: LISTS, publicUrl: SERVICE, everyMs: TEN_MINUTES })
  assert.equal(`${subject}${text}`.includes('@'), false)
})

test('only a newly stored address is announced', async (t) => {
  const told = []
  const running = await start({ notifier: { add: (name) => told.push(name) } })
  t.after(running.close)
  await running.post({ email: 'new@nfs.example' })
  await running.post({ email: 'new@nfs.example' })
  await running.post({ email: 'robot@nfs.example', 'bot-field': 'x' })
  await running.post({ email: 'wrong' })
  await running.post({ email: 'elsewhere@nfs.example' }, { headers: { Origin: 'https://evil.example' } })
  assert.deepEqual(told, ['demo'])
})
