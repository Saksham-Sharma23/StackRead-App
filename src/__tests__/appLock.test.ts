import { test, beforeEach, afterEach, mock } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { runOnFakeDevice } from './support/device.ts'

/*
 * AUDIT7 S3: the app lock, stored reader settings, and the two native modules.
 * The stores and `authenticate` run as they ship, on a stand-in for the phone.
 */

const kv = new Map<string, unknown>()
/** What the phone's own unlock would do. */
const phone = { level: 3, answer: { success: true } as { success: boolean; error?: string }, asked: 0, throws: false }

const mmkv = {
  storage: {
    getBoolean: (k: string) => kv.get(k),
    getString: (k: string) => kv.get(k),
    set: (k: string, v: unknown) => void kv.set(k, v),
  },
}
kv.set('appLock', true)
runOnFakeDevice({
  'storage/mmkv': mmkv,
  expo: { requireOptionalNativeModule: () => ({}) },
  'expo-local-authentication': {
    SecurityLevel: { NONE: 0 },
    getEnrolledLevelAsync: async () => phone.level,
    authenticateAsync: async () => {
      phone.asked++
      if (phone.throws) throw new Error('no activity')
      return phone.answer
    },
  },
})

const { useAppLock, AWAY_MS } = await import('../store/appLock.ts')
const { authenticate } = await import('../ui/deviceAuth.ts')
const { sanitizeReaderSettings, DEFAULT_SETTINGS } = await import('../store/readerSettings.ts')
const { sanitizeReadingPrefs } = await import('../store/readingPrefs.ts')

const lock = () => useAppLock.getState()
const source = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8').replaceAll('\r\n', '\n')

const lockedAtStart = lock().locked

beforeEach(() => {
  mock.timers.enable({ apis: ['Date'], now: 1_000_000 })
  lock().setEnabled(true)
  lock().unlock()
  Object.assign(phone, { level: 3, answer: { success: true }, asked: 0, throws: false })
})
afterEach(() => mock.timers.reset())

const away = (ms: number) => {
  lock().left()
  mock.timers.setTime(Date.now() + ms)
  return lock().returned()
}

test('with the lock on, the app starts locked', () => {
  assert.equal(lockedAtStart, true)
})

test('it asks again after a minute away, not after choosing a file', () => {
  assert.equal(away(AWAY_MS - 1), false)
  assert.equal(away(AWAY_MS), true)
  // Locked stays locked however briefly it is left.
  assert.equal(away(10), true)
})

test('short trips do not add up, and a clock set back does not help', () => {
  for (let i = 0; i < 5; i++) assert.equal(away(AWAY_MS / 2), false)
  lock().left()
  mock.timers.reset()
  mock.timers.enable({ apis: ['Date'], now: 1000 })
  assert.equal(lock().returned(), true)
})

test('unlocking from the PIN screen does not lock it again on the way back', () => {
  away(AWAY_MS)
  // The PIN screen is another app: slow typing looks like being away.
  lock().left()
  mock.timers.setTime(Date.now() + AWAY_MS * 2)
  lock().unlock()
  assert.equal(lock().returned(), false)
})

test('turned off, it never locks, and stays off', () => {
  lock().setEnabled(false)
  assert.equal(kv.get('appLock'), false)
  assert.equal(away(AWAY_MS * 10), false)
})

test('only the phone saying yes is a yes', async () => {
  assert.equal(await authenticate('x'), 'ok')
  phone.answer = { success: false, error: 'user_cancel' }
  assert.equal(await authenticate('x'), 'refused')
  phone.answer = { success: false, error: 'lockout' }
  assert.equal(await authenticate('x'), 'refused')
  phone.throws = true
  assert.equal(await authenticate('x'), 'refused')
})

test('a phone with no screen lock is told apart from a refusal', async () => {
  phone.level = 0
  assert.equal(await authenticate('x'), 'impossible')
  assert.equal(phone.asked, 0)
})

test('nothing of the app is mounted before the first unlock, and received files wait', () => {
  const gate = source('components/AppLock.tsx')
  assert.ok(gate.indexOf('if (!opened) return <LockScreen />') < gate.indexOf('{children}'))
  assert.match(source('../App.tsx'), /<AppLock>\s*<Root \/>\s*<\/AppLock>/)
  assert.ok(source('../App.tsx').includes('useIncomingFiles(loaded && !boardBusy && !locked'))
  assert.ok(source('ui/useIncomingFiles.ts').includes('if (!useAppLock.getState().returned()) drain()'))
  // A static import would break a build made before the module was added.
  assert.doesNotMatch(source('ui/deviceAuth.ts'), /from 'expo-local-authentication'/)
})

/* ----------------------------------------------------------- settings */

test('stored reader settings are checked one by one', () => {
  assert.deepEqual(sanitizeReaderSettings({ fontSize: 20, lineHeight: 1.4, margin: 8, theme: 'sepia' }), {
    fontSize: 20, lineHeight: 1.4, margin: 8, theme: 'sepia',
  })
  assert.deepEqual(
    sanitizeReaderSettings({ fontSize: 'big', lineHeight: null, margin: 16, theme: 'plaid' }),
    { ...DEFAULT_SETTINGS, margin: 16 },
    'one bad value does not cost the others',
  )
  const far = sanitizeReaderSettings({ fontSize: 0, lineHeight: 900, margin: -5 })
  assert.deepEqual([far.fontSize, far.lineHeight, far.margin], [12, 2.4, 0])
  for (const junk of [null, 7, 'x', [], undefined]) assert.deepEqual(sanitizeReaderSettings(junk), DEFAULT_SETTINGS)
})

test('stored reading switches must be switches', () => {
  assert.deepEqual(sanitizeReadingPrefs({ keepAwake: 'no', tapZones: true }), { keepAwake: true, tapZones: true, rotationLocked: false })
  assert.deepEqual(sanitizeReadingPrefs(null), { keepAwake: true, tapZones: false, rotationLocked: false })
})

/* ------------------------------------------------------------- native */

test('a received file stops at the free-space limit, sized or not', () => {
  const kt = source('../modules/incoming-files/android/src/main/java/expo/modules/incomingfiles/IncomingFilesModule.kt')
  assert.ok(kt.includes('copyWithinSpace(source, sink, target)'))
  assert.doesNotMatch(kt, /source\.copyTo\(/, 'an unbounded copy')
  // The two halves keep the same room free.
  const js = /DISK_HEADROOM_BYTES = (\d+) \* 1024 \* 1024/.exec(source('storage/incoming.ts'))?.[1]
  const native = /DISK_HEADROOM_BYTES = (\d+)L \* 1024 \* 1024/.exec(kt)?.[1]
  assert.ok(js && js === native)
})

test('a crash behind a later normal exit is still found', () => {
  const kt = source('../modules/exit-info/android/src/main/java/expo/modules/exitinfo/ExitInfoModule.kt')
  assert.match(kt, /getHistoricalProcessExitReasons\(context\.packageName, 0, EXITS_READ\)\s*\.firstOrNull \{[^}]*nameOf\(it\.reason\) != null/)
  assert.ok(Number(/EXITS_READ = (\d+)/.exec(kt)?.[1]) > 1)
})
