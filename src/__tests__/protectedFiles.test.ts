import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { strToU8, zipSync } from 'fflate'

import { drmProtection, zipEncryption } from '../renderers/webview/zipProbe.ts'

/*
 * AUDIT5: protected files other than PDF. A password-protected comic or ZIP,
 * and a DRM-protected EPUB, are recognised and refused with a sentence, rather
 * than failing on scrambled bytes or opening blank.
 */

function zip(): Uint8Array {
  return zipSync({ 'p1.jpg': strToU8('x'.repeat(100)), 'p2.jpg': strToU8('y'.repeat(100)) }, { level: 0 })
}

/** Sets the "encrypted" flag on every central-directory entry, as a protected ZIP has. */
function markEncrypted(bytes: Uint8Array): Uint8Array {
  const out = bytes.slice()
  for (let i = 0; i + 4 < out.length; i++) {
    if (out[i] === 0x50 && out[i + 1] === 0x4b && out[i + 2] === 0x01 && out[i + 3] === 0x02) out[i + 8] |= 1
  }
  return out
}

test('an ordinary ZIP has no encrypted entries', () => {
  assert.deepEqual(zipEncryption(zip()), { encrypted: 0, total: 2 })
})

test('a password-protected ZIP is recognised from its central directory', () => {
  assert.deepEqual(zipEncryption(markEncrypted(zip())), { encrypted: 2, total: 2 })
})

test('bytes that are not a ZIP are not guessed at', () => {
  assert.equal(zipEncryption(new Uint8Array(100)), null)
})

test('comics and ZIPs are checked before anything is unzipped', () => {
  // The refusal itself, on real files, is in openFromDisk.test.ts.
  const prepare = readFileSync(new URL('../renderers/webview/prepare.ts', import.meta.url), 'utf8')
  const comic = prepare.slice(prepare.indexOf("case 'comic': {"), prepare.indexOf("case 'fb2':"))
  const check = comic.indexOf("await refuseEncrypted(archive, file, 'comic')")
  assert.ok(check > 0 && check < comic.indexOf('return prepareComic(archive)'))
  const zip = prepare.slice(prepare.indexOf('async function prepareArchive('), prepare.indexOf('async function listingFromArchive('))
  assert.ok(zip.indexOf("await refuseEncrypted(archive, file, 'archive')") < zip.indexOf('archive.unzip('))
})

const FONT_ONLY = `<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#">
  <enc:EncryptedData><enc:EncryptionMethod Algorithm="http://www.idpf.org/2008/embedding"/>
  <enc:CipherData><enc:CipherReference URI="fonts/a.otf"/></enc:CipherData></enc:EncryptedData></encryption>`

const ADOBE = `<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <EncryptedData xmlns="http://www.w3.org/2001/04/xmlenc#"><EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#aes128-cbc"/>
  <CipherData><CipherReference URI="OEBPS/chapter1.xhtml"/></CipherData></EncryptedData></encryption>`

test('obfuscated fonts are not DRM', () => {
  assert.equal(drmProtection(['META-INF/container.xml', 'META-INF/encryption.xml'], FONT_ONLY), null)
  assert.equal(drmProtection(['META-INF/container.xml'], null), null)
})

test('Adobe and Readium LCP DRM are recognised and named', () => {
  assert.match(drmProtection(['META-INF/rights.xml', 'META-INF/encryption.xml'], ADOBE) ?? '', /Adobe DRM/)
  assert.match(drmProtection(['META-INF/license.lcpl'], null) ?? '', /Readium LCP/)
  // Encrypted chapters with no rights file are still DRM.
  assert.match(drmProtection(['META-INF/encryption.xml'], ADOBE) ?? '', /^This book is protected with DRM\./)
})

test('the EPUB open refuses a DRM book before parsing it', () => {
  const epub = readFileSync(new URL('../renderers/webview/epub.ts', import.meta.url), 'utf8')
  const check = epub.indexOf('const drm = drmProtection(')
  assert.ok(check > 0 && check < epub.indexOf('const obfuscated = encryptedPaths(encryptionXml)'))
  assert.ok(epub.includes('if (drm) throw new Error(drm)'))
})
