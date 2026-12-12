/**
 * RTF → HTML (AUDIT5 X3).
 *
 * A tokenizer over control words, groups and text, keeping what a reader
 * needs: paragraphs, line breaks, bold, italic, underline, strike, super and
 * subscript, alignment, tabs and Unicode. Destinations that are not body text
 * (font and colour tables, stylesheets, document info, pictures, fields'
 * instructions, `\*` extensions) are skipped whole.
 *
 * Text arrives three ways: plain ASCII, `\'hh` bytes in the document's code
 * page (`\ansicpg`, decoded through the `decodeByte` the caller passes, since
 * Hermes has no legacy decoders), and `\uN` Unicode with `\ucN` fallback bytes
 * to skip. Every run is escaped; the output still goes through both sanitisers.
 *
 * Embedded pictures (`\pict`) are dropped: they are usually WMF/EMF, which no
 * browser draws. Tables become paragraphs per row, cells separated by tabs.
 */

export interface RtfOptions {
  /**
   * Decodes `\'hh` bytes in the given Windows code page. Defaults to
   * Windows-1252 for the bytes ASCII and Latin-1 share.
   */
  decodeBytes?: (bytes: number[], codePage: number) => string
}

/** `\fcharsetN` → Windows code page, for fonts that switch the encoding mid-document. */
const CHARSET_CODE_PAGE: Record<number, number> = {
  0: 1252, 77: 10000, 128: 932, 129: 949, 130: 1361, 134: 936, 136: 950, 161: 1253, 162: 1254,
  163: 1258, 177: 1255, 178: 1256, 186: 1257, 204: 1251, 222: 874, 238: 1250, 255: 437,
}

/** Font number → code page, from the font table. */
function fontCodePages(source: string): Map<number, number> {
  const out = new Map<number, number>()
  // The table runs to its matching brace; braces escaped as \{ do not count.
  const start = source.indexOf('{\\fonttbl')
  let end = start
  for (let depth = 0; start >= 0 && end < source.length; end++) {
    const c = source[end]
    if (c === '\\') end++
    else if (c === '{') depth++
    else if (c === '}' && --depth === 0) break
  }
  const table = start >= 0 ? source.slice(start, end) : ''
  for (const m of table.matchAll(/\\f(\d+)[^;{}]*?\\fcharset(\d+)/g)) {
    const cp = CHARSET_CODE_PAGE[Number(m[2])]
    if (cp) out.set(Number(m[1]), cp)
  }
  return out
}

/**
 * Every code page the document's `\'hh` bytes may be in: the document's own
 * (`\ansicpg`) and its fonts'. The caller loads a decoder when any is not
 * Windows-1252.
 */
export function rtfCodePages(source: string): number[] {
  const own = /\\ansicpg(\d+)/.exec(source.slice(0, 4000))
  return [...new Set([own ? Number(own[1]) : 1252, ...fontCodePages(source).values()])]
}

interface State {
  font: number
  bold: boolean
  italic: boolean
  underline: boolean
  strike: boolean
  sup: boolean
  sub: boolean
  skip: boolean
  uc: number
  align: '' | 'center' | 'right' | 'justify'
}

/** Destinations whose text is not body text. */
const SKIP = new Set([
  'fonttbl', 'colortbl', 'stylesheet', 'info', 'pict', 'object', 'header', 'footer', 'headerl', 'headerr',
  'headerf', 'footerl', 'footerr', 'footerf', 'fldinst', 'themedata', 'colorschememapping', 'datastore',
  'latentstyles', 'listtable', 'listoverridetable', 'rsidtbl', 'generator', 'xmlnstbl', 'mmathPr', 'filetbl',
  'revtbl', 'pgdsctbl', 'bkmkstart', 'bkmkend', 'nonshppict', 'shppict', 'blipuid', 'falt', 'panose',
  'pnseclvl', 'listtext', 'pntext', 'docvar', 'template', 'userprops', 'xe', 'tc', 'author', 'operator',
])

const WIN1252_HIGH =
  '\u20ac\ufffd\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152\ufffd\u017d\ufffd' +
  '\ufffd\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153\ufffd\u017e\u0178'

function decode1252(bytes: number[]): string {
  return bytes.map((b) => (b >= 0x80 && b < 0xa0 ? WIN1252_HIGH[b - 0x80] : String.fromCharCode(b))).join('')
}

export function rtfToHtml(source: string, options: RtfOptions = {}): string {
  const decodeBytes = options.decodeBytes ?? ((b: number[]) => decode1252(b))
  if (!/^\s*\{\\rtf/.test(source)) throw new Error('This is not an RTF document')

  let codePage = 1252
  const stack: State[] = []
  const fontPages = fontCodePages(source)
  let state: State = { font: -1, bold: false, italic: false, underline: false, strike: false, sup: false, sub: false, skip: false, uc: 1, align: '' }

  const paragraphs: string[] = []
  let para = ''
  let paraAlign: State['align'] = ''
  let open: State | null = null // formatting of the run currently open in `para`
  let pendingBytes: number[] = []
  let skipFallback = 0 // \uN fallback characters still to skip

  const spanOpen = (s: State) =>
    (s.bold ? '<strong>' : '') + (s.italic ? '<em>' : '') + (s.underline ? '<u>' : '') + (s.strike ? '<s>' : '') + (s.sup ? '<sup>' : '') + (s.sub ? '<sub>' : '')
  const spanClose = (s: State) =>
    (s.sub ? '</sub>' : '') + (s.sup ? '</sup>' : '') + (s.strike ? '</s>' : '') + (s.underline ? '</u>' : '') + (s.italic ? '</em>' : '') + (s.bold ? '</strong>' : '')
  const same = (a: State, b: State) =>
    a.bold === b.bold && a.italic === b.italic && a.underline === b.underline && a.strike === b.strike && a.sup === b.sup && a.sub === b.sub

  const emit = (text: string) => {
    if (!text || state.skip) return
    if (!open || !same(open, state)) {
      if (open) para += spanClose(open)
      open = { ...state }
      para += spanOpen(open)
    }
    if (!para.replace(/<[^>]+>/g, '')) paraAlign = state.align
    para += text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  }
  const flushBytes = () => {
    if (pendingBytes.length) {
      emit(decodeBytes(pendingBytes, fontPages.get(state.font) ?? codePage))
      pendingBytes = []
    }
  }
  const endParagraph = () => {
    flushBytes()
    if (open) para += spanClose(open)
    open = null
    const style = paraAlign ? ` style="text-align:${paraAlign}"` : ''
    paragraphs.push(para.trim() ? `<p${style}>${para}</p>` : '<p><br></p>')
    para = ''
    paraAlign = state.align
  }

  let i = 0
  const n = source.length
  let groupStart = false // the previous token opened a group, for `\*` and destinations
  while (i < n) {
    const c = source[i]
    if (c === '{') {
      flushBytes()
      stack.push(state)
      state = { ...state }
      groupStart = true
      i++
      continue
    }
    if (c === '}') {
      flushBytes()
      state = stack.pop() ?? state
      groupStart = false
      i++
      continue
    }
    if (c === '\\') {
      const next = source[i + 1]
      if (next === undefined) break
      if (next === "'") {
        const hex = source.slice(i + 2, i + 4)
        i += 4
        if (skipFallback > 0) { skipFallback--; continue }
        if (!state.skip && /^[0-9a-fA-F]{2}$/.test(hex)) pendingBytes.push(parseInt(hex, 16))
        groupStart = false
        continue
      }
      if (!/[a-zA-Z]/.test(next)) {
        // Control symbols.
        i += 2
        if (next === '*' && groupStart) { state.skip = true; continue }
        if (skipFallback > 0 && next !== '\n' && next !== '\r') { skipFallback--; continue }
        flushBytes()
        if (next === '~') emit('\u00a0')
        else if (next === '-') { /* optional hyphen */ }
        else if (next === '_') emit('\u2011')
        else if (next === '\\' || next === '{' || next === '}') emit(next)
        else if (next === '\n' || next === '\r') endParagraph()
        groupStart = false
        continue
      }
      const m = /^([a-zA-Z]{1,32})(-?\d{1,10})? ?/.exec(source.slice(i + 1, i + 50))
      if (!m) { i++; continue }
      i += 1 + m[0].length
      const word = m[1]
      const param = m[2] !== undefined ? parseInt(m[2], 10) : undefined
      const wasGroupStart = groupStart
      groupStart = false

      if (word === 'u') {
        flushBytes()
        const cp = param === undefined ? 0xfffd : param < 0 ? param + 65536 : param
        emit(String.fromCharCode(cp))
        skipFallback = state.uc
        continue
      }
      if (word !== 'bin') skipFallback = 0
      if (wasGroupStart && SKIP.has(word)) { state.skip = true; continue }
      if (word === 'bin' && param) { i += param; continue }

      flushBytes()
      switch (word) {
        case 'ansicpg': if (param) codePage = param; break
        case 'f': state.font = param ?? -1; break
        case 'uc': state.uc = param ?? 1; break
        case 'par': case 'sect': case 'page': endParagraph(); break
        case 'line': emit('\n'); para = para.replace(/\n$/, '<br>'); break
        case 'row': endParagraph(); break
        case 'cell': emit('\t'); break
        case 'tab': emit('\t'); break
        case 'emdash': emit('\u2014'); break
        case 'endash': emit('\u2013'); break
        case 'lquote': emit('\u2018'); break
        case 'rquote': emit('\u2019'); break
        case 'ldblquote': emit('\u201c'); break
        case 'rdblquote': emit('\u201d'); break
        case 'bullet': emit('\u2022'); break
        case 'b': state.bold = param !== 0; break
        case 'i': state.italic = param !== 0; break
        case 'ul': state.underline = param !== 0; break
        case 'ulnone': state.underline = false; break
        case 'strike': state.strike = param !== 0; break
        case 'super': state.sup = true; state.sub = false; break
        case 'sub': state.sub = true; state.sup = false; break
        case 'nosupersub': state.sup = false; state.sub = false; break
        case 'plain': Object.assign(state, { bold: false, italic: false, underline: false, strike: false, sup: false, sub: false }); break
        case 'pard': state.align = ''; break
        case 'qc': state.align = 'center'; break
        case 'qr': state.align = 'right'; break
        case 'qj': state.align = 'justify'; break
        case 'ql': state.align = ''; break
        default: break
      }
      continue
    }
    if (c === '\r' || c === '\n') { i++; continue }
    // A run of plain text up to the next control character.
    let j = i
    while (j < n && source[j] !== '\\' && source[j] !== '{' && source[j] !== '}' && source[j] !== '\r' && source[j] !== '\n') j++
    let text = source.slice(i, j)
    i = j
    groupStart = false
    if (skipFallback > 0) {
      const drop = Math.min(skipFallback, text.length)
      text = text.slice(drop)
      skipFallback -= drop
    }
    // Raw 8-bit bytes (some writers do not escape them) are in the current
    // code page, exactly like `\'hh`; `source` is Latin-1, one char per byte.
    let ascii = ''
    for (let k = 0; k < text.length; k++) {
      const code = text.charCodeAt(k)
      if (code < 0x80) {
        if (pendingBytes.length) flushBytes()
        ascii += text[k]
        continue
      }
      if (ascii) {
        emit(ascii)
        ascii = ''
      }
      if (!state.skip) pendingBytes.push(code & 0xff)
    }
    if (ascii) {
      flushBytes()
      emit(ascii)
    }
  }
  if (para.replace(/<[^>]+>/g, '').trim()) endParagraph()

  // Tabs read as space in HTML; keep the gap visible.
  return paragraphs.join('\n').replace(/\t/g, '<span class="sr-tabstop">\u2003</span>')
}
