/** Text helpers for the board and the reader. Pure, so the tests run them directly. */

/**
 * What a file is called, everywhere it is named (AUDIT7 U12): the title its own
 * document gave, or its file name made readable. Classic used to show the raw
 * name and the other looks a cleaned one, so changing the look renamed the
 * library. The real file name is in the file's own ⋯ sheet and its File info.
 */
export function titleOf(file: { name: string; title?: string }): string {
  return file.title || cleanTitle(file.name)
}

/** Titles that say nothing; converters and publishers leave plenty. */
const EMPTY_TITLE = /^(?:untitled|unknown|no title|title|document\d*|\[?no title\]?)$/i
const MAX_TITLE = 200

/** A document's own title, tidied, or '' when it is no better than the file name. */
export function usableTitle(raw: string | undefined): string {
  const title = (raw ?? '').replace(/\s+/g, ' ').trim()
  if (title.length < 2 || EMPTY_TITLE.test(title)) return ''
  return title.length > MAX_TITLE ? `${title.slice(0, MAX_TITLE - 1).trimEnd()}…` : title
}

/**
 * A readable title from a file name: "01-install-jdk-and-tools.md" →
 * "Install jdk and tools".
 *
 * - the extension goes;
 * - a leading number of up to three digits and its separator go ("01-",
 *   "01 - ", "1. ", "02_"), because the looks show the file's position
 *   separately. Four digits are left alone: "2024 report" is a year, not a
 *   position;
 * - in a slug (a name with no spaces) dashes and underscores become spaces —
 *   but a name that already has spaces keeps its dashes ("Results — draft 3");
 * - an all-lower-case result gets a capital first letter.
 *
 * Falls back to the name without its extension if cleaning would leave nothing
 * (a file called "01.md" is better shown as "01" than as "").
 */
export function cleanTitle(name: string): string {
  const base = name.replace(/\.[A-Za-z0-9]{1,5}$/, '')
  let s = base.replace(/^\s*\d{1,3}\s*(?:[-_.)]\s*|\s+)/, '')
  s = /\s/.test(s) ? s.replace(/_+/g, ' ') : s.replace(/[-_]+/g, ' ')
  s = s.replace(/\s+/g, ' ').trim()
  if (!s) return base
  if (s === s.toLowerCase()) s = s[0].toUpperCase() + s.slice(1)
  return s
}

/** A card's position in its group, as the looks print it: 1 → "01", 120 → "120". */
export function positionLabel(index: number): string {
  return String(index + 1).padStart(2, '0')
}

/**
 * A text progress bar for the Terminal look: 35, 8 → "███·····".
 *
 * Rounds to the nearest cell but never shows a started file as empty or an
 * unfinished one as full — a reader who has opened a file should see a mark,
 * and one who has not finished should not see a solid bar.
 */
export function textBar(percent: number, cells = 8): string {
  const p = Math.max(0, Math.min(100, percent))
  let k = Math.round((p / 100) * cells)
  if (p > 0 && k === 0) k = 1
  if (p < 100 && k === cells) k = cells - 1
  return '█'.repeat(k) + '·'.repeat(cells - k)
}

/** How wide a letter of Folio's serif is, as a share of its type size: 0.61 across the widest long words. */
const LETTER = 0.62

/**
 * The type for a title set on a cover: smaller when its longest word would not
 * fit on a line. At one size for all, "Thermodynamics" was broken as
 * "Thermod / ynamics".
 */
export function coverTitleSize(title: string, width: number): { fontSize: number; lineHeight: number } {
  const longest = Math.max(1, ...title.split(/[\s-]+/).map((word) => word.length))
  const fontSize = Math.round(Math.min(17, Math.max(12, width / (longest * LETTER))) * 2) / 2
  return { fontSize, lineHeight: Math.round(fontSize * 1.24) }
}
