/**
 * Which encoding a text file is in, worked out from its bytes.
 *
 * Text used to be decoded as UTF-8 and nothing else ([AUDIT5 A4](../../../AUDIT5.md)).
 * UTF-16 files (what Windows Notepad calls "Unicode") and books in the legacy
 * encodings, such as Windows-1251 Russian, GBK Chinese or Shift-JIS Japanese,
 * came out as replacement characters. That is a large share of the `.txt`
 * e-books outside English.
 *
 * ## Where the decoding happens
 *
 * Hermes has no decoders for the legacy encodings, so this module only
 * *detects*. UTF-8 is still decoded natively by `File.text()`, and UTF-16 and
 * Windows-1252 are simple enough to decode here. Anything else travels to the
 * viewer as base64 bytes with its WHATWG label, and Chromium's `TextDecoder`,
 * which knows every encoding on the web, decodes it there.
 *
 * ## How detection works
 *
 * 1. A byte-order mark settles it.
 * 2. Many NUL bytes on one parity means UTF-16 without a mark.
 * 3. Well-formed UTF-8 is UTF-8. The test is strict, so legacy text with any
 *    accented letter or CJK character is never mistaken for it.
 * 4. Otherwise each candidate parses the bytes by its own grammar, and is scored
 *    by how often it finds the most common characters of its language. Text
 *    that parses with errors is not that encoding. Text whose common characters
 *    never appear is not that language. The best score wins.
 * 5. Nothing convincing means Windows-1252, the Western superset of Latin-1. It
 *    never fails and keeps ASCII intact, so a wrong guess costs a few accents
 *    rather than the whole text.
 *
 * The character tables were generated from the 100-odd most frequent characters
 * of each language, encoded with each codec. They need to be representative,
 * not complete.
 *
 * The alphabets that live entirely above ASCII (Cyrillic, Greek, Hebrew,
 * Arabic, Thai) all put their letters on the same byte values, so a "common
 * letters" count cannot tell them apart: Russian text read as Hebrew still hits
 * Hebrew's common letters. Those are told apart by likelihood instead, each
 * byte scored by how often its letter occurs in that language
 * (`scoreSingleByte`).
 *
 * No imports, so the tests run it directly.
 */

export type TextEncoding =
  | 'utf-8'
  | 'utf-16le'
  | 'utf-16be'
  | 'gb18030'
  | 'big5'
  | 'shift_jis'
  | 'euc-jp'
  | 'euc-kr'
  | 'windows-1251'
  | 'koi8-r'
  | 'windows-1253'
  | 'windows-1255'
  | 'windows-1256'
  | 'windows-874'
  | 'windows-1252'

export interface DetectedEncoding {
  encoding: TextEncoding
  /** Length of the byte-order mark to skip; 0 when there was none. */
  bom: number
}

/**
 * How much of the file detection reads.
 *
 * 64 KB is tens of thousands of characters: far more than any of the scores
 * below needs to settle, and small enough to cost nothing on a 6 MB file.
 */
const SAMPLE_BYTES = 64 * 1024

/**
 * The lowest score that counts as recognising a language.
 *
 * Real text scores 0.25–0.9 in its own encoding, because the common-character
 * tables cover that share of ordinary prose. Text scored against the wrong
 * encoding lands near zero. 0.08 sits well clear of both.
 */
const MIN_SCORE = 0.08

/** True when the decoded text shows the marks of a wrong guess at UTF-8. */
export function looksMisdecoded(text: string): boolean {
  // U+FFFD is what a UTF-8 decoder puts where bytes were not UTF-8. NUL never
  // appears in real text, but every other byte of ASCII-range UTF-16 is one.
  return text.includes('�') || text.includes('\u0000')
}

export function detectEncoding(bytes: Uint8Array): DetectedEncoding {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return { encoding: 'utf-8', bom: 3 }
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return { encoding: 'utf-16le', bom: 2 }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return { encoding: 'utf-16be', bom: 2 }

  const sample = bytes.subarray(0, SAMPLE_BYTES)

  // Before the UTF-8 test, which NUL bytes pass: they are valid UTF-8.
  const utf16 = utf16WithoutBom(sample)
  if (utf16) return { encoding: utf16, bom: 0 }

  // A sample cut mid-character is still UTF-8.
  if (isUtf8(sample, sample.length < bytes.length)) return { encoding: 'utf-8', bom: 0 }

  let best: TextEncoding = 'windows-1252'
  let bestScore = MIN_SCORE
  for (const spec of DOUBLE_BYTE) {
    const score = scoreDoubleByte(sample, spec)
    if (score > bestScore) {
      best = spec.encoding
      bestScore = score
    }
  }
  const single = scoreSingleByte(sample)
  if (single && single.score > bestScore) {
    best = single.encoding
    bestScore = single.score
  }
  return { encoding: best, bom: 0 }
}

/**
 * How many characters `bytes` holds in `encoding`, for the page count.
 *
 * Pages come from content, never from layout (CLAUDE.md §5.5), and a file the
 * viewer will decode has no text on this side to count. A double-byte
 * encoding spends two bytes on most characters, so its byte length would
 * double the page count.
 */
export function charCount(bytes: Uint8Array, encoding: TextEncoding, bom = 0): number {
  if (encoding === 'utf-16le' || encoding === 'utf-16be') return Math.floor((bytes.length - bom) / 2)
  const spec = DOUBLE_BYTE.find((s) => s.encoding === encoding)
  if (!spec) return bytes.length - bom
  return walkDoubleByte(bytes, spec).total
}

/** Decodes UTF-16 natively; it needs no tables. */
export function decodeUtf16(bytes: Uint8Array, littleEndian: boolean, offset = 0): string {
  const units = Math.floor((bytes.length - offset) / 2)
  const parts: string[] = []
  // Chunked because `fromCharCode.apply` takes its input as arguments, and
  // engines cap how many a call may have.
  const CHUNK = 8192
  for (let u = 0; u < units; u += CHUNK) {
    const n = Math.min(CHUNK, units - u)
    const codes = new Array<number>(n)
    for (let k = 0; k < n; k++) {
      const p = offset + (u + k) * 2
      codes[k] = littleEndian ? bytes[p] | (bytes[p + 1] << 8) : (bytes[p] << 8) | bytes[p + 1]
    }
    parts.push(String.fromCharCode.apply(null, codes))
  }
  return parts.join('')
}

/** 0x80–0x9F of Windows-1252; the rest of the encoding is Latin-1, i.e. the byte value. */
const CP1252_HIGH = [
  0x20ac, 0x0081, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6, 0x2030, 0x0160, 0x2039, 0x0152,
  0x008d, 0x017d, 0x008f, 0x0090, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x02dc, 0x2122,
  0x0161, 0x203a, 0x0153, 0x009d, 0x017e, 0x0178,
]

/** Decodes Windows-1252 natively; it is the fallback for formats the viewer cannot decode. */
export function decodeWindows1252(bytes: Uint8Array, offset = 0): string {
  const parts: string[] = []
  const CHUNK = 8192
  for (let i = offset; i < bytes.length; i += CHUNK) {
    const end = Math.min(bytes.length, i + CHUNK)
    const codes = new Array<number>(end - i)
    for (let k = i; k < end; k++) {
      const b = bytes[k]
      codes[k - i] = b >= 0x80 && b < 0xa0 ? CP1252_HIGH[b - 0x80] : b
    }
    parts.push(String.fromCharCode.apply(null, codes))
  }
  return parts.join('')
}

/**
 * Strict UTF-8 validation.
 *
 * Strict on purpose: overlong forms and surrogates are refused, so a legacy
 * file can only pass if its high bytes happen to form valid sequences
 * throughout, which real text in those encodings does not do.
 */
export function isUtf8(bytes: Uint8Array, truncatedOk = false): boolean {
  let i = 0
  while (i < bytes.length) {
    const b = bytes[i]
    if (b < 0x80) {
      i++
      continue
    }
    let extra: number
    let min = 0x80
    let max = 0xbf
    if (b >= 0xc2 && b <= 0xdf) extra = 1
    else if (b >= 0xe0 && b <= 0xef) {
      extra = 2
      if (b === 0xe0) min = 0xa0 // overlong
      if (b === 0xed) max = 0x9f // surrogates
    } else if (b >= 0xf0 && b <= 0xf4) {
      extra = 3
      if (b === 0xf0) min = 0x90 // overlong
      if (b === 0xf4) max = 0x8f // past U+10FFFF
    } else return false

    if (i + extra >= bytes.length) {
      // A sequence that runs off the end: fine only when the input is a prefix
      // of something longer, and only if what is present is well-formed.
      if (!truncatedOk) return false
      for (let k = i + 1; k < bytes.length; k++) {
        const c = bytes[k]
        if (k === i + 1 ? c < min || c > max : (c & 0xc0) !== 0x80) return false
      }
      return true
    }
    const second = bytes[i + 1]
    if (second < min || second > max) return false
    for (let k = 2; k <= extra; k++) {
      if ((bytes[i + k] & 0xc0) !== 0x80) return false
    }
    i += extra + 1
  }
  return true
}

/** UTF-16 without a byte-order mark, or null. */
function utf16WithoutBom(sample: Uint8Array): 'utf-16le' | 'utf-16be' | null {
  if (sample.length < 4) return null
  let even = 0
  let odd = 0
  for (let i = 0; i < sample.length; i++) {
    if (sample[i] !== 0) continue
    if (i & 1) odd++
    else even++
  }
  // ASCII-range UTF-16 has a NUL in every other byte. A fifth of the
  // characters being ASCII is enough to see it, and real UTF-8 or legacy text
  // has no NULs at all.
  const half = sample.length / 2
  if (odd > half * 0.2 && odd > even * 4) return 'utf-16le'
  if (even > half * 0.2 && even > odd * 4) return 'utf-16be'
  return null
}

interface DoubleByte {
  encoding: TextEncoding
  lead: (b: number) => boolean
  trail: (b: number) => boolean
  /** High bytes that stand alone: Shift-JIS half-width katakana. */
  single?: (b: number) => boolean
  /** GB18030's four-byte form: lead, digit, lead, digit. */
  fourByte?: boolean
  common: ReadonlySet<number>
}

interface Walk {
  /** Every character, ASCII included. */
  total: number
  /** Characters above ASCII. */
  wide: number
  /** Of those, how many are in the common-character table. */
  hits: number
  /** Bytes the grammar could not place. */
  errors: number
}

function walkDoubleByte(s: Uint8Array, spec: DoubleByte): Walk {
  let total = 0
  let wide = 0
  let hits = 0
  let errors = 0
  let i = 0
  while (i < s.length) {
    const b = s[i]
    if (b < 0x80) {
      total++
      i++
      continue
    }
    if (spec.single?.(b)) {
      total++
      wide++
      i++
      continue
    }
    if (spec.lead(b) && i + 1 < s.length) {
      const t = s[i + 1]
      if (spec.fourByte && t >= 0x30 && t <= 0x39 && i + 3 < s.length) {
        total++
        wide++
        i += 4
        continue
      }
      if (spec.trail(t)) {
        total++
        wide++
        if (spec.common.has((b << 8) | t)) hits++
        i += 2
        continue
      }
    }
    // A lead byte cut off by the end of the sample is not an error.
    if (i + 1 >= s.length) break
    errors++
    i++
  }
  return { total, wide, hits, errors }
}

function scoreDoubleByte(s: Uint8Array, spec: DoubleByte): number {
  const { wide, hits, errors } = walkDoubleByte(s, spec)
  // Text really in this encoding parses cleanly. A stray byte or two is
  // tolerated, since files get truncated and concatenated, but no more.
  if (!wide || errors > 1 + wide * 0.02) return 0
  return hits / wide
}

/**
 * The alphabets that live entirely above ASCII: Cyrillic, Greek, Hebrew,
 * Arabic, Thai.
 *
 * Their words are runs of high bytes. Western European text in Windows-1252
 * has high bytes too, but each is an accented letter between ASCII ones, and
 * enough of those happen to be common letters elsewhere to fool a count. So a
 * candidate is only considered when most of its high bytes have a high-byte
 * neighbour.
 *
 * Among those, the one whose letter frequencies make the text most likely
 * wins: the mean log-probability of each high byte's letter in that language.
 * Its score against the double-byte candidates is the share of its high bytes
 * that are common letters (1% or more of that language's text).
 */
function scoreSingleByte(s: Uint8Array): { encoding: TextEncoding; score: number } | null {
  let high = 0
  let inRuns = 0
  for (let i = 0; i < s.length; i++) {
    if (s[i] < 0x80) continue
    high++
    if ((i > 0 && s[i - 1] >= 0x80) || (i + 1 < s.length && s[i + 1] >= 0x80)) inRuns++
  }
  if (!high || inRuns < high * 0.5) return null

  let best: { encoding: TextEncoding; score: number; likelihood: number } | null = null
  for (const spec of SINGLE_BYTE) {
    let likelihood = 0
    let common = 0
    for (let i = 0; i < s.length; i++) {
      const b = s[i]
      if (b < 0x80) continue
      const p = spec.probs[b - 0x80]
      likelihood += Math.log(p + 1e-4)
      if (p >= 0.01) common++
    }
    likelihood /= high
    if (!best || likelihood > best.likelihood) best = { encoding: spec.encoding, score: common / high, likelihood }
  }
  return best && { encoding: best.encoding, score: best.score }
}

const inRange = (b: number, lo: number, hi: number) => b >= lo && b <= hi

/*
 * Common-character tables, as (lead << 8) | trail. Generated with Python's
 * codecs from frequency lists: simplified Chinese for GB18030; simplified plus
 * traditional for Big5, keeping what Big5 can encode; hiragana, frequent
 * katakana and kanji for Japanese; frequent Hangul syllables for Korean (CP949).
 */
const DOUBLE_BYTE: DoubleByte[] = [
  {
    encoding: 'gb18030',
    lead: (b) => inRange(b, 0x81, 0xfe),
    trail: (b) => inRange(b, 0x40, 0x7e) || inRange(b, 0x80, 0xfe),
    fourByte: true,
    common: new Set([
      0xb0d1, 0xb1bb, 0xb1be, 0xb2a2, 0xb2bb, 0xb2bf, 0xb2fa, 0xb3a4, 0xb3c9, 0xb3f6, 0xb4cb, 0xb4d3, 0xb4f3,
      0xb5ab, 0xb5b1, 0xb5bd, 0xb5c0, 0xb5c3, 0xb5c4, 0xb5c8, 0xb5d8, 0xb5da, 0xb5e3, 0xb6a8, 0xb6af, 0xb6bc,
      0xb6d4, 0xb6e0, 0xb6f8, 0xb6fe, 0xb7a2, 0xb7a8, 0xb7bd, 0xb7d6, 0xb8df, 0xb8f6, 0xb9a4, 0xb9ab, 0xb9d8,
      0xb9fa, 0xb9fb, 0xb9fd, 0xbac3, 0xbacd, 0xbadc, 0xbaf3, 0xbbb9, 0xbbe1, 0xbbf2, 0xbbfa, 0xbcba, 0xbcd2,
      0xbcd3, 0xbce4, 0xbcfb, 0xbdab, 0xbdf8, 0xbead, 0xbecd, 0xbefc, 0xbfaa, 0xbfb4, 0xbfc9, 0xc0b4, 0xc0ed,
      0xc0ef, 0xc0fb, 0xc1a6, 0xc1bd, 0xc1cb, 0xc3b4, 0xc3bb, 0xc3c0, 0xc3c7, 0xc3e6, 0xc3f1, 0xc3f7, 0xc4c7,
      0xc4dc, 0xc4e3, 0xc4ea, 0xc6e4, 0xc6f0, 0xc7b0, 0xc7e9, 0xc8a5, 0xc8ab, 0xc8bb, 0xc8cb, 0xc8d5, 0xc8e7,
      0xc8fd, 0xc9cf, 0xc9ed, 0xc9fa, 0xcaae, 0xcab1, 0xcab2, 0xcab5, 0xcab9, 0xcac2, 0xcac7, 0xcad6, 0xcbb5,
      0xcbf9, 0xcbfb, 0xcbfc, 0xcbfd, 0xcce5, 0xccec, 0xcdac, 0xcdb7, 0xcde2, 0xceaa, 0xcec4, 0xceca, 0xced2,
      0xcede, 0xceef, 0xcfc2, 0xcfd6, 0xcfe0, 0xcfeb, 0xcff2, 0xd0a1, 0xd0a9, 0xd0c2, 0xd0c4, 0xd0d0, 0xd0d4,
      0xd1a7, 0xd1f9, 0xd2aa, 0xd2b2, 0xd2b5, 0xd2bb, 0xd2d1, 0xd2d4, 0xd2e2, 0xd2f2, 0xd3a6, 0xd3c3, 0xd3c9,
      0xd3d0, 0xd3d6, 0xd3da, 0xd3eb, 0xd4da, 0xd5bd, 0xd5df, 0xd5e2, 0xd5fd, 0xd5fe, 0xd6aa, 0xd6ae, 0xd6bb,
      0xd6c6, 0xd6d0, 0xd6d6, 0xd6d8, 0xd6f7, 0xd7c5, 0xd7d3, 0xd7d4, 0xd7ee, 0xd7f7,
    ]),
  },
  {
    encoding: 'big5',
    lead: (b) => inRange(b, 0x81, 0xfe),
    trail: (b) => inRange(b, 0x40, 0x7e) || inRange(b, 0xa1, 0xfe),
    common: new Set([
      0xa440, 0xa446, 0xa447, 0xa448, 0xa44f, 0xa451, 0xa453, 0xa454, 0xa455, 0xa457, 0xa45c, 0xa45d, 0xa45f,
      0xa46a, 0xa46c, 0xa470, 0xa475, 0xa476, 0xa477, 0xa4a3, 0xa4a4, 0xa4a7, 0xa4b0, 0xa4bd, 0xa4c0, 0xa4d1,
      0xa4df, 0xa4e2, 0xa4e5, 0xa4e8, 0xa4e9, 0xa544, 0xa548, 0xa54c, 0xa558, 0xa55b, 0xa568, 0xa569, 0xa575,
      0xa57e, 0xa5a6, 0xa5bb, 0xa5bf, 0xa5c1, 0xa5cd, 0xa5ce, 0xa5d1, 0xa5fe, 0xa650, 0xa656, 0xa65a, 0xa65d,
      0xa661, 0xa662, 0xa668, 0xa66e, 0xa66f, 0xa670, 0xa67d, 0xa67e, 0xa6a8, 0xa6b3, 0xa6b9, 0xa6d3, 0xa6db,
      0xa6e6, 0xa6fd, 0xa740, 0xa741, 0xa751, 0xa7da, 0xa7e2, 0xa853, 0xa8a3, 0xa8ad, 0xa8ba, 0xa8bd, 0xa8c3,
      0xa8c6, 0xa8c7, 0xa8cf, 0xa8d3, 0xa8e2, 0xa8e4, 0xa8ec, 0xa8ee, 0xa94d, 0xa977, 0xa9ca, 0xa9ce, 0xa9d2,
      0xa9f3, 0xa9fa, 0xaa47, 0xaa6b, 0xaaab, 0xaaba, 0xaabe, 0xaacc, 0xaaf8, 0xab65, 0xabdc, 0xabe1, 0xac46,
      0xac4f, 0xacb0, 0xacdb, 0xacdd, 0xacfc, 0xad6e, 0xad78, 0xadab, 0xadb1, 0xadcc, 0xadd3, 0xae61, 0xaec9,
      0xafe0, 0xb05f, 0xb0aa, 0xb0ca, 0xb0dd, 0xb0ea, 0xb14e, 0xb16f, 0xb171, 0xb1a1, 0xb27a, 0xb27b, 0xb2a3,
      0xb2c4, 0xb351, 0xb36f, 0xb3a1, 0xb3a3, 0xb3cc, 0xb44e, 0xb54c, 0xb54d, 0xb56f, 0xb5a5, 0xb5db, 0xb669,
      0xb67d, 0xb6a1, 0xb74e, 0xb751, 0xb773, 0xb77c, 0xb77e, 0xb7ed, 0xb867, 0xb8cc, 0xb944, 0xb94c, 0xb9ea,
      0xb9ef, 0xbad8, 0xbb50, 0xbba1, 0xbbf2, 0xbccb, 0xbec7, 0xbed4, 0xbef7, 0xc059, 0xc0b3, 0xc1d9, 0xc249,
      0xc3f6, 0xc5e9, 0xc94f, 0xc9f3, 0xca5e, 0xcffa,
    ]),
  },
  {
    encoding: 'shift_jis',
    lead: (b) => inRange(b, 0x81, 0x9f) || inRange(b, 0xe0, 0xfc),
    trail: (b) => inRange(b, 0x40, 0x7e) || inRange(b, 0x80, 0xfc),
    single: (b) => inRange(b, 0xa1, 0xdf),
    common: new Set([
      0x815b, 0x82a0, 0x82a2, 0x82a4, 0x82a6, 0x82a8, 0x82a9, 0x82aa, 0x82ab, 0x82ac, 0x82ad, 0x82ae, 0x82af,
      0x82b0, 0x82b1, 0x82b2, 0x82b3, 0x82b4, 0x82b5, 0x82b6, 0x82b7, 0x82b8, 0x82b9, 0x82ba, 0x82bb, 0x82bc,
      0x82bd, 0x82be, 0x82bf, 0x82c1, 0x82c2, 0x82c3, 0x82c4, 0x82c5, 0x82c6, 0x82c7, 0x82c8, 0x82c9, 0x82cb,
      0x82cc, 0x82cd, 0x82ce, 0x82d0, 0x82d1, 0x82d3, 0x82d4, 0x82d6, 0x82d7, 0x82d9, 0x82da, 0x82dc, 0x82dd,
      0x82df, 0x82e0, 0x82e2, 0x82e4, 0x82e6, 0x82e7, 0x82e8, 0x82e9, 0x82ea, 0x82eb, 0x82ed, 0x82f0, 0x82f1,
      0x8343, 0x834e, 0x8358, 0x835e, 0x8367, 0x8389, 0x838a, 0x838b, 0x8393, 0x88ea, 0x8b43, 0x8ca9, 0x8cbe,
      0x8d73, 0x8e76, 0x8e96, 0x8e9e, 0x8ea9, 0x8ee8, 0x8f6f, 0x8fe3, 0x906c, 0x90b6, 0x914f, 0x91e5, 0x9286,
      0x93fa, 0x944e, 0x95aa, 0x967b,
    ]),
  },
  {
    encoding: 'euc-jp',
    // 0x8E introduces a half-width katakana; 0x8F's three-byte JIS X 0212
    // form is rare enough to leave to the error allowance.
    lead: (b) => b === 0x8e || inRange(b, 0xa1, 0xfe),
    trail: (b) => inRange(b, 0xa1, 0xfe),
    common: new Set([
      0xa1bc, 0xa4a2, 0xa4a4, 0xa4a6, 0xa4a8, 0xa4aa, 0xa4ab, 0xa4ac, 0xa4ad, 0xa4ae, 0xa4af, 0xa4b0, 0xa4b1,
      0xa4b2, 0xa4b3, 0xa4b4, 0xa4b5, 0xa4b6, 0xa4b7, 0xa4b8, 0xa4b9, 0xa4ba, 0xa4bb, 0xa4bc, 0xa4bd, 0xa4be,
      0xa4bf, 0xa4c0, 0xa4c1, 0xa4c3, 0xa4c4, 0xa4c5, 0xa4c6, 0xa4c7, 0xa4c8, 0xa4c9, 0xa4ca, 0xa4cb, 0xa4cd,
      0xa4ce, 0xa4cf, 0xa4d0, 0xa4d2, 0xa4d3, 0xa4d5, 0xa4d6, 0xa4d8, 0xa4d9, 0xa4db, 0xa4dc, 0xa4de, 0xa4df,
      0xa4e1, 0xa4e2, 0xa4e4, 0xa4e6, 0xa4e8, 0xa4e9, 0xa4ea, 0xa4eb, 0xa4ec, 0xa4ed, 0xa4ef, 0xa4f2, 0xa4f3,
      0xa5a4, 0xa5af, 0xa5b9, 0xa5bf, 0xa5c8, 0xa5e9, 0xa5ea, 0xa5eb, 0xa5f3, 0xb0ec, 0xb5a4, 0xb8ab, 0xb8c0,
      0xb9d4, 0xbbd7, 0xbbf6, 0xbbfe, 0xbcab, 0xbcea, 0xbdd0, 0xbee5, 0xbfcd, 0xc0b8, 0xc1b0, 0xc2e7, 0xc3e6,
      0xc6fc, 0xc7af, 0xcaac, 0xcbdc,
    ]),
  },
  {
    // WHATWG's "euc-kr" is Windows-949 (UHC), whose extra trail bytes are the
    // ASCII letters.
    encoding: 'euc-kr',
    lead: (b) => inRange(b, 0x81, 0xfe),
    trail: (b) => inRange(b, 0x41, 0x5a) || inRange(b, 0x61, 0x7a) || inRange(b, 0x81, 0xfe),
    common: new Set([
      0xb0a1, 0xb0c5, 0xb0cd, 0xb0d4, 0xb0e6, 0xb0ed, 0xb0fa, 0xb1b9, 0xb1d7, 0xb1e2, 0xb1ee, 0xb3aa, 0xb3bb,
      0xb3e2, 0xb4c2, 0xb4cf, 0xb4d9, 0xb4eb, 0xb5b5, 0xb5bf, 0xb5c7, 0xb5e9, 0xb6f3, 0xb7ce, 0xb8a6, 0xb8ae,
      0xb8b8, 0xb8e9, 0xb9ab, 0xb9ae, 0xbab8, 0xbace, 0xbaf1, 0xbbe7, 0xbbf3, 0xbbfd, 0xbcad, 0xbcba, 0xbcd2,
      0xbcf6, 0xbdc0, 0xbdc3, 0xbdc5, 0xbec6, 0xbeee, 0xbefa, 0xbfa1, 0xbfc0, 0xbfcd, 0xbfe4, 0xbfec, 0xbff8,
      0xc0b8, 0xc0bb, 0xc0c7, 0xc0cc, 0xc0ce, 0xc0cf, 0xc0d6, 0xc0da, 0xc0e5, 0xc0fc, 0xc1a4, 0xc1a6, 0xc1b6,
      0xc1d6, 0xc1f6, 0xc7cf, 0xc7d0, 0xc7d1, 0xc7d8, 0xc7df, 0xc8ad, 0xc8f7,
    ]),
  },
]

/*
 * Letter probabilities for bytes 0x80–0xFF in each encoding, from published
 * letter frequencies (Russian also as KOI8-R; Greek and Russian capitals at a
 * twentieth of their lowercase share). Generated with Python's codecs.
 */
const SINGLE_BYTE: { encoding: TextEncoding; probs: readonly number[] }[] = [
  { encoding: 'windows-1251', probs: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2e-05, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.00038, 0, 0, 0, 0, 0, 0, 0, 0.00381, 0.00076, 0.00216, 0.00081, 0.00142, 0.00402, 0.00045, 0.00079, 0.0035, 0.00058, 0.00166, 0.0021, 0.00153, 0.00319, 0.00522, 0.00134, 0.00225, 0.0026, 0.00298, 0.00125, 0.00012, 0.00046, 0.00023, 0.00069, 0.00035, 0.00017, 2e-05, 0.0009, 0.00083, 0.00015, 0.0003, 0.00096, 0.07628, 0.01514, 0.04323, 0.01619, 0.02838, 0.08047, 0.00895, 0.01571, 0.06999, 0.01152, 0.03323, 0.0419, 0.03057, 0.0638, 0.10447, 0.02676, 0.04504, 0.05209, 0.05961, 0.02495, 0.00248, 0.00924, 0.00457, 0.01371, 0.00695, 0.00343, 0.00038, 0.01809, 0.01657, 0.00305, 0.00609, 0.01914] },
  { encoding: 'koi8-r', probs: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.00038, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2e-05, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.00609, 0.07628, 0.01514, 0.00457, 0.02838, 0.08047, 0.00248, 0.01619, 0.00924, 0.06999, 0.01152, 0.03323, 0.0419, 0.03057, 0.0638, 0.10447, 0.02676, 0.01914, 0.04504, 0.05209, 0.05961, 0.02495, 0.00895, 0.04323, 0.01657, 0.01809, 0.01571, 0.00695, 0.00305, 0.00343, 0.01371, 0.00038, 0.0003, 0.00381, 0.00076, 0.00023, 0.00142, 0.00402, 0.00012, 0.00081, 0.00046, 0.0035, 0.00058, 0.00166, 0.0021, 0.00153, 0.00319, 0.00522, 0.00134, 0.00096, 0.00225, 0.0026, 0.00298, 0.00125, 0.00045, 0.00216, 0.00083, 0.0009, 0.00079, 0.00035, 0.00015, 0.00017, 0.00069, 2e-05] },
  { encoding: 'windows-1253', probs: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.00068, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.00054, 0.00041, 0.00073, 0, 0.00068, 0, 0.00032, 0.00023, 0, 0.00545, 0.00036, 0.00082, 0.00082, 0.00363, 0.00014, 0.00209, 0.0005, 0.00391, 0.00182, 0.00127, 0.0015, 0.003, 0.00014, 0.00445, 0.00182, 0.00195, 0, 0.002, 0.00359, 0.00191, 0.00036, 0.00045, 9e-05, 0.00082, 0, 0, 0.01362, 0.0109, 0.00817, 0.01453, 0, 0.10898, 0.00727, 0.01635, 0.01635, 0.07265, 0.00272, 0.04177, 0.00999, 0.0781, 0.03633, 0.02543, 0.02997, 0.05994, 0.00272, 0.089, 0.03633, 0.03905, 0.02452, 0.03996, 0.07174, 0.03814, 0.00727, 0.00908, 0.00182, 0.01635, 0, 0, 0.01362, 0.00636, 0.00454, 0] },
  { encoding: 'windows-1255', probs: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.06322, 0.05058, 0.01159, 0.0274, 0.09484, 0.10537, 0.00738, 0.02213, 0.01054, 0.11591, 0.00527, 0.02529, 0.07376, 0.03161, 0.04742, 0.0137, 0.03688, 0.01054, 0.03583, 0.00316, 0.01475, 0.00211, 0.00843, 0.02213, 0.05796, 0.04426, 0.05796, 0, 0, 0, 0, 0] },
  { encoding: 'windows-1256', probs: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.00418, 0.00209, 0.0261, 0.00104, 0.01044, 0.00313, 0.1357, 0.03967, 0.02714, 0.04697, 0.00522, 0.01253, 0.01879, 0.00626, 0.02505, 0.00731, 0.04175, 0.00418, 0.02296, 0.01044, 0.00939, 0.00418, 0, 0.00626, 0.00209, 0.03132, 0.00418, 0, 0.02714, 0.02088, 0.02401, 0, 0.11482, 0, 0.06263, 0.06263, 0.03132, 0.06263, 0, 0, 0, 0, 0, 0.01253, 0.07307, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { encoding: 'windows-874', probs: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.05005, 0.01365, 0, 0.0182, 0, 0, 0.0364, 0.01365, 0.00182, 0.00819, 0.00455, 0, 0.00273, 0, 0, 0, 0, 0, 0.00364, 0.0273, 0.0182, 0.00455, 0.02275, 0.00364, 0.06369, 0.01638, 0.0182, 0.00546, 0, 0.01365, 0.00273, 0.00273, 0.0364, 0.03185, 0.0546, 0, 0.02548, 0, 0.0273, 0.00455, 0.00182, 0.02275, 0.0182, 0, 0.05005, 0, 0, 0.01365, 0.0273, 0.07734, 0.0091, 0.0273, 0.02548, 0, 0.0091, 0.01183, 0.00728, 0, 0, 0, 0, 0, 0, 0.04095, 0.01365, 0.00546, 0.01092, 0.01365, 0, 0, 0.01092, 0.0455, 0.02548, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
]
