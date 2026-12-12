/**
 * Facts about a ZIP read from its central directory, without unzipping it
 * (AUDIT5: protected files).
 *
 * A password-protected comic or ZIP used to fail with whatever the inflater
 * said about scrambled bytes, or, for a comic since pages stream lazily, open
 * with every page silently blank. The central directory says which entries are
 * encrypted (general-purpose flag bit 0), so the open can refuse with a
 * sentence that explains it. EPUB DRM is a different mechanism and is
 * detected separately (`drmProtection`).
 *
 * No imports, so the tests run it directly.
 */

/** How many entries are encrypted, of how many; null when the directory cannot be read (or is ZIP64). */
export function zipEncryption(bytes: Uint8Array): { encrypted: number; total: number } | null {
  const u16 = (o: number) => bytes[o] | (bytes[o + 1] << 8)
  const u32 = (o: number) => (bytes[o] | (bytes[o + 1] << 8) | (bytes[o + 2] << 16) | (bytes[o + 3] << 24)) >>> 0

  // The end-of-central-directory record: within the last 64 KB plus its own 22 bytes.
  let eocd = -1
  for (let i = bytes.length - 22; i >= 0 && i >= bytes.length - 65557; i--) {
    if (bytes[i] === 0x50 && bytes[i + 1] === 0x4b && bytes[i + 2] === 0x05 && bytes[i + 3] === 0x06) {
      eocd = i
      break
    }
  }
  if (eocd < 0) return null

  const total = u16(eocd + 10)
  const offset = u32(eocd + 16)
  if (total === 0xffff || offset === 0xffffffff) return null

  let encrypted = 0
  let at = offset
  for (let n = 0; n < total; n++) {
    if (at + 46 > bytes.length || u32(at) !== 0x02014b50) return null
    if (u16(at + 8) & 1) encrypted++
    at += 46 + u16(at + 28) + u16(at + 30) + u16(at + 32)
  }
  return { encrypted, total }
}

/** The font-obfuscation schemes, which hide fonts, not text, and which the reader already handles. */
const FONT_OBFUSCATION = ['http://www.idpf.org/2008/embedding', 'http://ns.adobe.com/pdf/enc#rc']

/**
 * Why an EPUB cannot be read, when it is DRM-protected; null otherwise.
 *
 * Adobe's DRM leaves `META-INF/rights.xml`, Readium LCP leaves
 * `META-INF/license.lcpl`, and both list the book's own documents in
 * `encryption.xml` with a real cipher. Fonts listed there with an obfuscation
 * scheme are not DRM: many DRM-free books have them.
 */
export function drmProtection(entryNames: readonly string[], encryptionXml: string | null): string | null {
  const names = new Set(entryNames)
  const scheme = names.has('META-INF/license.lcpl')
    ? 'Readium LCP'
    : names.has('META-INF/rights.xml')
      ? 'Adobe DRM'
      : null

  let encryptsContent = false
  if (encryptionXml) {
    for (const block of encryptionXml.match(/<(?:\w+:)?EncryptedData\b[\s\S]*?<\/(?:\w+:)?EncryptedData>/gi) ?? []) {
      const algorithm = /EncryptionMethod[^>]*?\bAlgorithm\s*=\s*["']([^"']+)["']/i.exec(block)?.[1]?.toLowerCase()
      if (algorithm && !FONT_OBFUSCATION.includes(algorithm)) {
        encryptsContent = true
        break
      }
    }
  }

  if (!scheme && !encryptsContent) return null
  return (
    `This book is protected with ${scheme ?? 'DRM'}. StackRead opens DRM-free EPUBs only. ` +
    'Read it in the app of the store it came from, or download a DRM-free copy if the store offers one.'
  )
}
