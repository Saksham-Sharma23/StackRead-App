import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  clearPdfPasswords,
  forgetPdfPassword,
  getPdfPassword,
  isPasswordError,
  setPdfPassword,
} from '../store/pdfPasswords.ts'

/*
 * AUDIT5 A16 — password-protected PDFs.
 *
 * The password lives in memory for the session, keyed by file id, and is
 * cleared by the lifecycle owner like every other id-keyed cache.
 */

test('a password is remembered per file, and forgotten on request', () => {
  clearPdfPasswords()
  setPdfPassword('a', 'secret')
  assert.equal(getPdfPassword('a'), 'secret')
  assert.equal(getPdfPassword('b'), undefined)
  forgetPdfPassword('a')
  assert.equal(getPdfPassword('a'), undefined)
})

test('a restore clears every remembered password', () => {
  setPdfPassword('a', 'one')
  setPdfPassword('b', 'two')
  clearPdfPasswords()
  assert.equal(getPdfPassword('a'), undefined)
  assert.equal(getPdfPassword('b'), undefined)
})

test('pdfium’s password refusal is told apart from a real failure', () => {
  // react-native-pdf's message, as its JS layer wraps it.
  assert.ok(isPasswordError(new Error('Password required or incorrect password.')))
  // The text module's PdfPasswordException, as a rejected promise.
  assert.ok(isPasswordError(new Error('io.legere.pdfiumandroid.PdfPasswordException: Password required')))
  assert.ok(isPasswordError('Error: password required'))

  assert.ok(!isPasswordError(new Error('file not in PDF format or corrupted')))
  assert.ok(!isPasswordError(new Error('This file is missing from the library')))
})
