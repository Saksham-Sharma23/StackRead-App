import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { strFromU8, unzipSync } from 'fflate'

import { OfficeUnlockError, decryptOfficePackage } from '../renderers/webview/officeCrypto.ts'

/*
 * AUDIT5: protected Word and Excel files.
 *
 * The fixtures are real agile-encrypted files (password "secret"), made with
 * msoffcrypto-tool from a small .docx and a SheetJS-written .xlsx. Decrypting
 * them must give back a zip that the existing DOCX and spreadsheet paths read.
 */

const XLSX = createRequire(import.meta.url)('xlsx') as typeof import('xlsx')

function streams(name: string): { info: Uint8Array; pkg: Uint8Array } {
  const bytes = readFileSync(new URL(`./fixtures/${name}`, import.meta.url))
  const cfb = XLSX.CFB.read(bytes, { type: 'buffer' })
  return {
    info: new Uint8Array(XLSX.CFB.find(cfb, 'EncryptionInfo')!.content as ArrayLike<number>),
    pkg: new Uint8Array(XLSX.CFB.find(cfb, 'EncryptedPackage')!.content as ArrayLike<number>),
  }
}

test('a protected .docx decrypts to the document inside', async () => {
  const { info, pkg } = streams('locked.docx')
  const plain = await decryptOfficePackage(info, pkg, 'secret')
  const files = unzipSync(plain)
  assert.ok(files['word/document.xml'], 'a real .docx came out')
  assert.match(strFromU8(files['word/document.xml']), /The secret plan is in this document\./)
})

test('a protected .xlsx decrypts to a workbook SheetJS reads', async () => {
  const { info, pkg } = streams('locked.xlsx')
  const plain = await decryptOfficePackage(info, pkg, 'secret')
  const wb = XLSX.read(plain, { type: 'array' })
  assert.deepEqual(XLSX.utils.sheet_to_json(wb.Sheets.Stock, { header: 1 }), [['Item', 'Qty'], ['secret pears', 7]])
})

test('a wrong password is caught by the verifier, before the document is touched', async () => {
  const { info, pkg } = streams('locked.docx')
  await assert.rejects(decryptOfficePackage(info, pkg, 'Secret'), (err: unknown) => {
    return err instanceof OfficeUnlockError && err.code === 'password-wrong'
  })
})

test('the older "standard" scheme is refused as unsupported, not misread', async () => {
  const { info, pkg } = streams('locked.docx')
  const standard = info.slice()
  standard[0] = 4 // version 4.2: Office 2007 standard encryption
  standard[2] = 2
  await assert.rejects(decryptOfficePackage(standard, pkg, 'secret'), (err: unknown) => {
    return err instanceof OfficeUnlockError && err.code === 'unsupported'
  })
})

test('the reader asks for the password, and an unlocked document never reaches the disk cache', () => {
  const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')
  const prepare = read('renderers/webview/prepare.ts')
  assert.ok(prepare.includes("const info = XLSX.CFB.find(cfb, 'EncryptionInfo')"))
  assert.ok(prepare.includes("if (!info?.content || !pkg?.content) return { bytes, sensitive: false }"), 'an old .doc/.xls passes through')
  assert.ok(prepare.includes("if (!password) throw new FilePasswordError('password-required')"))
  assert.ok(prepare.includes('forgetFilePassword(entry.id)'), 'a wrong password is not kept')
  assert.match(prepare, /if \(err instanceof FilePasswordError\) throw err\s*\n\s*\/\/ SheetJS/, 'not remapped to the old-protection message')

  assert.match(read('renderers/webview/diskCache.ts'), /if \(prepared\.sensitive\) return/)

  const renderer = read('renderers/WebViewRenderer.tsx')
  assert.ok(renderer.includes("if (code === 'password-required' || code === 'password-wrong') {"))
  assert.ok(renderer.includes('setFilePassword(file.id, password)'))
  // The password lives only in the in-memory session store.
  assert.doesNotMatch(read('store/pdfPasswords.ts'), /^import/m)
})
