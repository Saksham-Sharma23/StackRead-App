import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'

import {
  INCOMING_MIME_TYPES,
  formatOf,
  isKnownExtension,
  isMonospace,
  isRenderable,
} from '../storage/formats.ts'
import { SHEET_LIMITS, readSheet, type SheetInput } from '../renderers/webview/sheetGrid.ts'
import { canReceive } from '../storage/incomingName.ts'

/*
 * AUDIT5 X1, X2 — the formats that needed no new code, only a row in the
 * format table: plain text and code through the text viewer, and three more
 * spreadsheet types through SheetJS.
 */

const require = createRequire(import.meta.url)
const XLSX = require('xlsx') as typeof import('xlsx')

test('X1: text, data and code files open in the text viewer', () => {
  for (const name of ['data.json', 'feed.xml', 'ci.yml', 'Cargo.toml', 'php.ini', 'subs.srt', 'subs.vtt',
    'paper.tex', 'notes.org', 'query.sql', 'main.py', 'App.java', 'main.kt', 'lib.rs', 'run.sh', 'view.tsx',
    'style.css', 'main.c', 'util.h', 'Program.cs']) {
    assert.ok(isKnownExtension(name) && isRenderable(name), name)
    assert.equal(formatOf(name), 'text', name)
    assert.ok(canReceive(name), `${name} can be imported and received`)
  }
})

test('X1: code, data and logs keep a monospace face; prose text does not', () => {
  for (const name of ['a.json', 'a.py', 'a.log', 'a.sql', 'a.yaml']) assert.ok(isMonospace(name), name)
  for (const name of ['a.txt', 'a.srt', 'a.tex', 'a.md', 'a.pdf']) assert.ok(!isMonospace(name), name)
  const prepare = readFileSync(new URL('../renderers/webview/prepare.ts', import.meta.url), 'utf8')
  assert.ok(prepare.includes('mono: isMonospace(entry.storedName) || undefined'))
})

test('X1: .ts is left out, because it is as often a video as TypeScript', () => {
  assert.equal(isKnownExtension('clip.ts'), false)
  assert.ok(isKnownExtension('view.tsx'))
})

test('X1: the new text types add no MIME type, so share sheets are unchanged', () => {
  assert.ok(!INCOMING_MIME_TYPES.includes('application/json'))
  assert.ok(!INCOMING_MIME_TYPES.includes('text/x-python'))
})

/** What `prepareSheet` does with the bytes, minus the HTML. */
function sheetsOf(bytes: Uint8Array): SheetInput[] {
  const wb = XLSX.read(bytes, { type: 'array', cellDates: true, sheetRows: SHEET_LIMITS.rows + 1 })
  return wb.SheetNames.map((name) => readSheet(XLSX.utils, name, wb.Sheets[name])).filter(
    (s): s is SheetInput => s !== null,
  )
}

for (const bookType of ['ods', 'xlsb', 'xlsm'] as const) {
  test(`X2: a real .${bookType} reads through the spreadsheet path`, () => {
    assert.equal(formatOf(`book.${bookType}`), 'xlsx')
    assert.ok(canReceive(`book.${bookType}`))

    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Name', 'Qty'], ['pear', 3]]), 'Stock')
    const bytes = new Uint8Array(XLSX.write(wb, { bookType, type: 'array' }) as ArrayBuffer)

    const sheets = sheetsOf(bytes)
    assert.equal(sheets.length, 1)
    assert.equal(sheets[0].name, 'Stock')
    assert.ok(JSON.stringify(sheets[0]).includes('pear'))
  })
}

test('X2: a real .numbers file reads through the spreadsheet path', () => {
  assert.equal(formatOf('book.numbers'), 'xlsx')
  // SheetJS writes Numbers only with its template; reading needs nothing extra.
  const ZAHL = require('xlsx/dist/xlsx.zahl')
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Name', 'Qty'], ['pear', 3]]), 'Stock')
  const bytes = new Uint8Array(XLSX.write(wb, { bookType: 'numbers', type: 'array', numbers: ZAHL }) as ArrayBuffer)
  const sheets = sheetsOf(bytes)
  assert.equal(sheets[0].name, 'Stock')
  assert.ok(JSON.stringify(sheets[0]).includes('pear'))
  assert.ok(INCOMING_MIME_TYPES.includes('application/vnd.apple.numbers'))
})

test('X2: their MIME types are offered to "Open with", mirrored in app.config.js', () => {
  for (const mime of [
    'application/vnd.oasis.opendocument.spreadsheet',
    'application/vnd.ms-excel.sheet.macroEnabled.12',
    'application/vnd.ms-excel.sheet.binary.macroEnabled.12',
  ]) {
    assert.ok(INCOMING_MIME_TYPES.includes(mime), mime)
  }
})
