/**
 * How a board search is asked of SQLite (AUDIT5 D4).
 *
 * The name index is FTS5 with the `unicode61` tokenizer, which matches whole
 * words by prefix only: "book" did not find "Handbook", and a run of Chinese or
 * Japanese characters is one token, so searching part of such a name found
 * nothing. A second index with the `trigram` tokenizer matches any substring of
 * three characters or more, in any script. Shorter queries keep the word-prefix
 * index, which is what people expect while typing the first letters. Except in
 * CJK text, where one or two characters are already a word, so a short CJK
 * query falls back to a `LIKE` scan over names.
 *
 * Pure, so the tests run it directly.
 */

export type SearchPlan =
  | { kind: 'none' }
  /** FTS5 `MATCH` on the trigram index: every term, as a substring. */
  | { kind: 'trigram'; match: string }
  /** FTS5 `MATCH` on the word index: every term a word, the last a prefix. */
  | { kind: 'prefix'; match: string }
  /** `name LIKE ? ESCAPE '\'`, for one- and two-character CJK queries. */
  | { kind: 'like'; pattern: string }

/** Han, kana, Hangul: scripts written without spaces between words. */
const CJK = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff]/

export function planSearch(query: string, trigramAvailable: boolean): SearchPlan {
  const terms = query
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    // A double quote is the one character that can still escape the quoting
    // below; doubling it is how SQLite escapes a quote inside a quoted string.
    .map((t) => t.replace(/"/g, '""'))
  if (!terms.length) return { kind: 'none' }

  // Trigrams need three characters per term (code points, not UTF-16 units).
  if (trigramAvailable && terms.every((t) => [...t].length >= 3)) {
    return { kind: 'trigram', match: terms.map((t) => `"${t}"`).join(' ') }
  }

  const raw = query.trim()
  if (CJK.test(raw) && [...raw.replace(/\s+/g, '')].length < 3) {
    return { kind: 'like', pattern: `%${raw.replace(/[\\%_]/g, (c) => `\\${c}`)}%` }
  }

  return { kind: 'prefix', match: terms.map((t, i) => (i === terms.length - 1 ? `"${t}"*` : `"${t}"`)).join(' ') }
}

/** A `LIKE` pattern matching `text` anywhere, with its wildcards escaped. */
export function containsPattern(text: string): string {
  return `%${text.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`
}
