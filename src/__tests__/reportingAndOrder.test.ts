import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { crashReportText, problemLines, problemReportMailto, problemReportText } from '../ui/crashReport.ts'
import { visibleIds } from '../store/reorder.ts'

function source(path: string): string {
  return readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
}

/* ------------------------------------------- R7-1: handled failures, reported */

const problem = (where: string, message: string, at = 1_700_000_000_000) => ({ at, where, name: 'Error', message, stack: '' })

test('handled failures are listed newest first, at most ten', () => {
  const many = Array.from({ length: 14 }, (_, i) => problem(`w${i}`, `m${i}`, 1_700_000_000_000 + i))
  const lines = problemLines(many)
  assert.equal(lines.length, 10)
  assert.match(lines[0], /w13: Error: m13$/)
  assert.match(lines[9], /w4: Error: m4$/)
})

test('a problem report says what failed and where, and is sendable by email', () => {
  const text = problemReportText([problem('library:save', 'disk I/O error')], 'android 34')
  assert.match(text, /Device: android 34/)
  assert.match(text, /library:save: Error: disk I\/O error/)
  assert.match(problemReportText([], 'android 34'), /No problems were recorded/)
  assert.match(problemReportMailto([], 'android 34'), /^mailto:[^?]+\?subject=StackRead%20problem%20report&body=/)
})

test('a crash report carries the problems that came before it', () => {
  const crash = { at: 1, where: 'global', name: 'TypeError', message: 'x is undefined', stack: '' }
  assert.match(crashReportText(crash, 'android 34', [problem('open:epub', 'bad zip')]), /Earlier problems[\s\S]*open:epub/)
  assert.doesNotMatch(crashReportText(crash, 'android 34'), /Earlier problems/)
})

test('the failures that matter are recorded, without file names', () => {
  const log = source('ui/crashLog.ts')
  assert.ok(log.includes('else rememberProblem(record)'), 'handled failures are kept')
  assert.ok(log.includes('const MAX_RECENT_PROBLEMS = 20'))
  for (const [path, where] of [
    ['storage/library.ts', "noteError(err, 'library:save')"],
    ['storage/library.ts', "noteError(err, 'library:open')"],
    ['storage/db.ts', "noteError(err, 'db:search-index')"],
    ['renderers/WebViewRenderer.tsx', 'noteError(err, `open:${file.format}`)'],
    ['renderers/PdfRenderer.tsx', "noteError(e, 'open:pdf')"],
    ['storage/incoming.ts', "noteError(err, `receive:.${extensionOf(name) || '?'}`)"],
  ] as const) {
    assert.ok(source(path).includes(where), `${path}: ${where}`)
  }
  // Locations are formats and extensions, never names.
  // `extensionOf(asset.name)` is the extension only, which is allowed.
  assert.doesNotMatch(source('storage/files.ts'), /noteError\([^\n]*(?<!extensionOf\()asset\.name/)
  assert.ok(source('screens/LibraryScreen.tsx').includes("onPress: offerProblemReport"))
})

/* ---------------------------------------------- E2: one visible order */

test('E2: the visible order is defined once, and kept identical when nothing is hidden', () => {
  const ids = ['a', 'b', 'c']
  assert.equal(visibleIds(ids, new Set()), ids, 'the same array, so memos hold')
  assert.equal(visibleIds(ids, new Set(['x'])), ids)
  assert.deepEqual(visibleIds(ids, new Set(['b'])), ['a', 'c'])
})

test('E2: handlers read the visible order through the one helper', () => {
  for (const path of ['screens/LibraryScreen.tsx', 'screens/ReaderScreen.tsx']) {
    // No hand-written filter of the stored order by the hidden set any more.
    assert.doesNotMatch(source(path), /groupOrder\[[^\]]+\] \?\? \[\]\)\.filter\(\(id\) => !hidden\.has\(id\)\)/, path)
  }
  assert.ok(source('screens/LibraryScreen.tsx').includes('const row = visibleGroupIds(file.groupId)'))
  assert.ok(source('screens/ReaderScreen.tsx').includes('const visible = visibleGroupIds(nextGroupId)'))
  assert.ok(source('store/selectors.ts').includes('visibleIds(ids, hiddenIds)'))
})
