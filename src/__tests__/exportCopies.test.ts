import { test } from 'node:test'
import assert from 'node:assert/strict'

import { EXPORT_COPY_MAX_AGE_MS, exportCopyTime, exportStamp, staleExportCopies } from '../storage/exportCopies.ts'

/*
 * AUDIT5 A9 — backup copies left in the cache.
 *
 * Every export wrote a whole-library zip to the cache and nothing deleted it.
 * They are now cleared once a day old: long enough for any share target to
 * finish reading, short enough that they cannot pile up.
 */

const HOUR = 60 * 60 * 1000

test('an export copy is dated by its own name, to the second', () => {
  const made = new Date(2026, 11, 11, 9, 5, 7)
  const name = `stackread-${exportStamp(made)}.zip`
  assert.equal(name, 'stackread-20261211-090507.zip')
  assert.equal(exportCopyTime(name), made.getTime())
})

test('two exports a second apart get different names', () => {
  // The minute-resolution stamp gave these the same name, and the second
  // overwrote the first.
  const a = exportStamp(new Date(2026, 11, 11, 9, 5, 7))
  const b = exportStamp(new Date(2026, 11, 11, 9, 5, 8))
  assert.notEqual(a, b)
})

test('copies from before this fix, named to the minute, are still recognised', () => {
  assert.equal(exportCopyTime('stackread-20261211-0905.zip'), new Date(2026, 11, 11, 9, 5, 0).getTime())
})

test('only stale export copies are deleted', () => {
  const now = new Date(2026, 11, 12, 12, 0, 0).getTime()
  const fresh = `stackread-${exportStamp(new Date(now - 2 * HOUR))}.zip`
  const stale = `stackread-${exportStamp(new Date(now - 25 * HOUR))}.zip`
  const legacy = 'stackread-20261101-0800.zip'
  const others = [
    'stackread-prepared',
    'stackread-covers',
    'notes.zip',
    'stackread-20261101-0800.zip.part',
    'Stackread-20261101-080000.zip',
  ]

  assert.deepEqual(staleExportCopies([fresh, stale, legacy, ...others], now), [stale, legacy])
})

test('a copy is kept for a full day, so a slow upload is never cut off', () => {
  const now = Date.now()
  const justUnder = `stackread-${exportStamp(new Date(now - EXPORT_COPY_MAX_AGE_MS + 60_000))}.zip`
  assert.deepEqual(staleExportCopies([justUnder], now), [])
})
