import { sha256, sha384, sha512 } from '@noble/hashes/sha2'
import { sha1 } from '@noble/hashes/legacy'
import { cbc } from '@noble/ciphers/aes'

/**
 * Opens a password-protected Word or Excel file (AUDIT5: protected files).
 *
 * Office protects a .docx or .xlsx by encrypting the whole zip and storing it
 * in a compound file beside a description of how (MS-OFFCRYPTO). This is the
 * "agile" scheme every Office since 2010 writes:
 *
 *   1. the password, as UTF-16LE, is hashed with a salt, then re-hashed
 *      `spinCount` times (100,000 by default; that slowness is the point);
 *   2. three keys are derived from that hash, one per fixed "block key";
 *   3. two of them decrypt a verifier pair, which says whether the password was
 *      right, before any document byte is touched;
 *   4. the third decrypts the document's real key;
 *   5. the document is decrypted in 4096-byte segments, each with its own IV
 *      derived from the segment number.
 *
 * The older "standard" scheme (Office 2007's AES-128-ECB with SHA-1) is not
 * supported; such files say so.
 *
 * The hashes and AES are @noble's, audited pure-JS implementations: Hermes has
 * no WebCrypto. The hash loop yields to the event loop as it goes, so the
 * several seconds it can take on a phone do not freeze the screen.
 *
 * Imports only those two libraries, so the tests run it against real
 * encrypted files.
 */

export type OfficeUnlockFailure = 'password-wrong' | 'unsupported'

/** Thrown for a wrong password or an encryption scheme this does not handle. */
export class OfficeUnlockError extends Error {
  readonly code: OfficeUnlockFailure
  constructor(code: OfficeUnlockFailure) {
    super(code === 'password-wrong' ? 'That password didn’t open it.' : 'unsupported')
    this.name = 'OfficeUnlockError'
    this.code = code
  }
}

/** The fixed block keys of MS-OFFCRYPTO 2.3.4.13, one per derived key. */
const BLOCK_VERIFIER_INPUT = new Uint8Array([0xfe, 0xa7, 0xd2, 0x76, 0x3b, 0x4b, 0x9e, 0x79])
const BLOCK_VERIFIER_VALUE = new Uint8Array([0xd7, 0xaa, 0x0f, 0x6d, 0x30, 0x61, 0x34, 0x4e])
const BLOCK_KEY_VALUE = new Uint8Array([0x14, 0x6e, 0x0b, 0xe7, 0xab, 0xac, 0xd0, 0xd6])

/** The document is encrypted in segments of this many bytes (2.3.4.15). */
const SEGMENT = 4096

/**
 * Hash rounds between yields to the event loop.
 *
 * About a hundredth of the default spin count: frequent enough that the screen
 * stays responsive, rare enough that the yields cost nothing measurable.
 */
const ROUNDS_PER_YIELD = 1000

type Hash = (data: Uint8Array) => Uint8Array

function hashFor(name: string | undefined): Hash {
  switch ((name ?? '').toUpperCase()) {
    case 'SHA512':
      return sha512
    case 'SHA384':
      return sha384
    case 'SHA256':
      return sha256
    case 'SHA1':
      return sha1
    default:
      throw new OfficeUnlockError('unsupported')
  }
}

/** The attributes of the first element named `tag` (any namespace prefix). */
function attributesOf(xml: string, tag: string): Record<string, string> | null {
  const m = new RegExp(`<(?:\\w+:)?${tag}\\b([^>]*)>`).exec(xml)
  if (!m) return null
  const out: Record<string, string> = {}
  for (const a of m[1].matchAll(/([\w:]+)\s*=\s*"([^"]*)"/g)) out[a[1]] = a[2]
  return out
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

function le32(n: number): Uint8Array {
  return new Uint8Array([n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff])
}

function utf16le(text: string): Uint8Array {
  const out = new Uint8Array(text.length * 2)
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    out[i * 2] = c & 0xff
    out[i * 2 + 1] = c >>> 8
  }
  return out
}

function base64(text: string | undefined): Uint8Array {
  if (!text) throw new OfficeUnlockError('unsupported')
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  const clean = text.replace(/[^A-Za-z0-9+/]/g, '')
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4))
  let bits = 0
  let value = 0
  let at = 0
  for (const ch of clean) {
    value = (value << 6) | alphabet.indexOf(ch)
    bits += 6
    if (bits >= 8) {
      bits -= 8
      out[at++] = (value >>> bits) & 0xff
    }
  }
  return out.subarray(0, at)
}

/** Truncates, or pads with 0x36, to `length` (2.3.4.12 and 2.3.4.11). */
function fit(bytes: Uint8Array, length: number): Uint8Array {
  if (bytes.length >= length) return bytes.subarray(0, length)
  const out = new Uint8Array(length).fill(0x36)
  out.set(bytes)
  return out
}

function equal(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i]
  return diff === 0
}

function aesCbcDecrypt(key: Uint8Array, iv: Uint8Array, data: Uint8Array): Uint8Array {
  // Whole blocks only: the stored values are block-aligned, with no padding scheme.
  const whole = data.subarray(0, data.length - (data.length % 16))
  return cbc(key, iv, { disablePadding: true }).decrypt(whole)
}

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

/**
 * Decrypts an agile-encrypted Office package.
 *
 * `info` and `pkg` are the compound file's `EncryptionInfo` and
 * `EncryptedPackage` streams. Returns the original .docx/.xlsx bytes, or throws
 * `OfficeUnlockError`: 'password-wrong' when the verifier disagrees, before the
 * document is touched; 'unsupported' for any other scheme.
 */
export async function decryptOfficePackage(info: Uint8Array, pkg: Uint8Array, password: string): Promise<Uint8Array> {
  const major = info[0] | (info[1] << 8)
  const minor = info[2] | (info[3] << 8)
  if (major !== 4 || minor !== 4) throw new OfficeUnlockError('unsupported')

  const xml = new TextDecoderLite().decode(info.subarray(8))
  const keyData = attributesOf(xml, 'keyData')
  const key = attributesOf(xml, 'encryptedKey')
  if (!keyData || !key || (key.cipherAlgorithm ?? 'AES') !== 'AES' || (keyData.cipherAlgorithm ?? 'AES') !== 'AES') {
    throw new OfficeUnlockError('unsupported')
  }

  const hash = hashFor(key.hashAlgorithm)
  const salt = base64(key.saltValue)
  const spins = Number(key.spinCount)
  const keyBytes = Number(key.keyBits) / 8
  const blockSize = Number(key.blockSize)
  if (!Number.isInteger(spins) || spins < 0 || ![16, 24, 32].includes(keyBytes) || blockSize !== 16) {
    throw new OfficeUnlockError('unsupported')
  }

  // 1. The slow hash. One buffer for every round, counter then previous hash:
  // a fresh array per round is 100,000 allocations Hermes would then collect.
  let h = hash(concat(salt, utf16le(password)))
  const round = new Uint8Array(4 + h.length)
  for (let i = 0; i < spins; i++) {
    round[0] = i & 0xff
    round[1] = (i >>> 8) & 0xff
    round[2] = (i >>> 16) & 0xff
    round[3] = (i >>> 24) & 0xff
    round.set(h, 4)
    h = hash(round)
    if (i % ROUNDS_PER_YIELD === ROUNDS_PER_YIELD - 1) await tick()
  }
  const derive = (block: Uint8Array) => fit(hash(concat(h, block)), keyBytes)
  const iv = fit(salt, blockSize)

  // 2–3. The verifier: is this the password?
  const verifierInput = aesCbcDecrypt(derive(BLOCK_VERIFIER_INPUT), iv, base64(key.encryptedVerifierHashInput)).subarray(
    0,
    Number(key.saltSize) || salt.length,
  )
  const verifierValue = aesCbcDecrypt(derive(BLOCK_VERIFIER_VALUE), iv, base64(key.encryptedVerifierHashValue)).subarray(
    0,
    Number(key.hashSize),
  )
  if (!equal(hash(verifierInput), verifierValue)) throw new OfficeUnlockError('password-wrong')

  // 4. The document's own key.
  const secret = aesCbcDecrypt(derive(BLOCK_KEY_VALUE), iv, base64(key.encryptedKeyValue)).subarray(0, keyBytes)

  // 5. The document, segment by segment.
  const dataHash = hashFor(keyData.hashAlgorithm)
  const dataSalt = base64(keyData.saltValue)
  const dataBlock = Number(keyData.blockSize) || 16
  const size = pkg[0] + pkg[1] * 2 ** 8 + pkg[2] * 2 ** 16 + pkg[3] * 2 ** 24 + pkg[4] * 2 ** 32
  if (size > pkg.length) throw new OfficeUnlockError('unsupported')
  const out = new Uint8Array(size)
  let written = 0
  for (let segment = 0, at = 8; at < pkg.length && written < size; segment++, at += SEGMENT) {
    const segmentIv = fit(dataHash(concat(dataSalt, le32(segment))), dataBlock)
    const plain = aesCbcDecrypt(secret, segmentIv, pkg.subarray(at, Math.min(at + SEGMENT, pkg.length)))
    const take = Math.min(plain.length, size - written)
    out.set(plain.subarray(0, take), written)
    written += take
    if (segment % 64 === 63) await tick()
  }
  return out
}

/** UTF-8 decoding without relying on a global TextDecoder, which Hermes may lack. */
class TextDecoderLite {
  decode(bytes: Uint8Array): string {
    let out = ''
    for (let i = 0; i < bytes.length; ) {
      const b = bytes[i]
      let code: number
      if (b < 0x80) {
        code = b
        i += 1
      } else if (b < 0xe0) {
        code = ((b & 0x1f) << 6) | (bytes[i + 1] & 0x3f)
        i += 2
      } else if (b < 0xf0) {
        code = ((b & 0x0f) << 12) | ((bytes[i + 1] & 0x3f) << 6) | (bytes[i + 2] & 0x3f)
        i += 3
      } else {
        code = ((b & 0x07) << 18) | ((bytes[i + 1] & 0x3f) << 12) | ((bytes[i + 2] & 0x3f) << 6) | (bytes[i + 3] & 0x3f)
        i += 4
      }
      out += String.fromCodePoint(code)
    }
    return out
  }
}
