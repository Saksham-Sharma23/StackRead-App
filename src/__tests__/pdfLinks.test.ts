import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

/*
 * A link in a PDF opens (AUDIT7 P19).
 *
 * The reader's tap reached the page and the page asked pdfium for its links, but
 * pdfiumandroid 1.0.32 dropped every one it found: it skipped a link whose
 * rectangle had four numbers, which is all of them. 1.0.33 is the first without
 * that. Nothing here can run it, so what is held is that no build goes back.
 */

const source = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')
const PIN = /^\+?\s*implementation 'io\.legere:pdfiumandroid:([\d.]+)'/gm
const pins = (text: string) => [...text.matchAll(PIN)].map((m) => m[1])

const patched = pins(source('patches/react-native-pdf+7.0.5.patch'))
const ours = pins(source('modules/pdf-text/android/build.gradle'))

test('P19: the pdfium in the build is one that finds links', () => {
  assert.equal(patched.length, 1, 'the patch names the version')
  const [major, minor, fix] = patched[0].split('.').map(Number)
  assert.ok(major > 1 || minor > 0 || fix >= 33, `${patched[0]} drops every link`)
})

test('P19: the viewer and the text module use the same pdfium', () => {
  assert.deepEqual(ours, patched)
  assert.deepEqual(pins(source('node_modules/react-native-pdf/android/build.gradle')), patched, 'run npm install: the patch is not applied')
})
