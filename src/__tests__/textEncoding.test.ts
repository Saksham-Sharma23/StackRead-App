import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'

import {
  charCount,
  decodeUtf16,
  decodeWindows1252,
  detectEncoding,
  isUtf8,
  looksMisdecoded,
  type TextEncoding,
} from '../renderers/webview/textEncoding.ts'

/*
 * AUDIT5 A4 — text that is not UTF-8.
 *
 * The fixtures are real text, encoded with Python's codecs, because Node can
 * decode the legacy encodings but not encode them. Each must be detected as
 * its own encoding and must decode back to exactly the original with Node's
 * TextDecoder, which is the same WHATWG decoder the viewer's Chromium uses.
 */

const TEXT = {
  zh: "第一章 开始。他们在这个地方生活了很多年，每天早上都会去河边看看。我们不知道为什么，但是大家都说这是一个好地方。后来，国家发生了很大的变化，人们的生活也有了新的意义。他说：“我要去上学，要学习更多的东西。”",
  zh_t: "第一章 開始。他們在這個地方生活了很多年，每天早上都會去河邊看看。我們不知道為什麼，但是大家都說這是一個好地方。後來，國家發生了很大的變化，人們的生活也有了新的意義。他說：「我要去上學，要學習更多的東西。」",
  ja: "吾輩は猫である。名前はまだ無い。どこで生れたかとんと見当がつかぬ。何でも薄暗いじめじめした所でニャーニャー泣いていた事だけは記憶している。吾輩はここで始めて人間というものを見た。しかもあとで聞くとそれは書生という人間中で一番獰悪な種族であったそうだ。",
  ko: "대한민국은 민주공화국이다. 대한민국의 주권은 국민에게 있고, 모든 권력은 국민으로부터 나온다. 그는 오늘 아침에 학교에 가서 친구들과 함께 공부를 했습니다. 우리는 이 책을 읽고 많은 것을 배울 수 있었다.",
  ru: "Все счастливые семьи похожи друг на друга, каждая несчастливая семья несчастлива по-своему. Всё смешалось в доме Облонских. Жена узнала, что муж был в связи с бывшею в их доме француженкою-гувернанткой.",
  fr: "Il était une fois, dans un château très éloigné, une princesse qui rêvait de voyager. Elle préférait les forêts à la cour, et chaque matin elle s'échappait pour écouter les oiseaux. Ça, c'était sûr.",
  en_quotes: "He said “nothing” and left — that was all. It’s fine. The end.",
  el: "Η Ελλάδα είναι μια χώρα της νοτιοανατολικής Ευρώπης. Η πρωτεύουσά της είναι η Αθήνα, μια από τις αρχαιότερες πόλεις του κόσμου. Οι άνθρωποι εδώ αγαπούν το φαγητό, τη θάλασσα και τις μεγάλες συζητήσεις μέχρι αργά το βράδυ.",
  he: "ירושלים היא עיר עתיקה מאוד, והיא חשובה לאנשים רבים בכל העולם. בבוקר הלכנו לשוק וקנינו לחם טרי, פירות וגבינה. אחר כך ישבנו בבית קפה קטן ודיברנו על הספר החדש שקראנו בשבוע שעבר.",
  ar: "القاهرة هي عاصمة مصر وأكبر مدنها، وتقع على ضفاف نهر النيل. يزور المدينة كل عام ملايين السياح من مختلف أنحاء العالم لمشاهدة الأهرامات والمتاحف والأسواق القديمة التي تمتلئ بالحياة.",
  th: "กรุงเทพมหานครเป็นเมืองหลวงของประเทศไทย มีประชากรหลายล้านคน และมีวัดที่สวยงามมากมาย ทุกเช้าผู้คนจะออกไปทำงานและเด็กๆ ก็ไปโรงเรียน ตอนเย็นตลาดนัดจะเต็มไปด้วยอาหารอร่อย",
}

const LEGACY: { name: string; encoding: TextEncoding; text: string; b64: string }[] = [
  { name: "zh:gb18030", encoding: 'gb18030', text: TEXT.zh, b64:
    'tdrSu9XCIL+qyryho8v7w8fU2tXiuPa12Le9yfq77sHLuty24MTqo6zDv8zs1OfJz7a8u+HIpbrTsd+/tL+0oaPO0sPHsrvWqrXAzqrKssO0o6y1q8rHtPO80ra8y7XV4srH0ru49rrDtdi3vaGjuvPAtKOsufq80reiyfrBy7rctPO1xLHku6+jrMjLw8e1xMn6u+7SstPQwcvQwrXE0uLS5aGjy/vLtaO6obDO0tKqyKXJz9Gno6zSqtGnz7C4/LbgtcS2q873oaOhsQ==' },
  { name: "zh_t:big5", encoding: 'big5', text: TEXT.zh_t, b64:
    'ssSkQLO5ILZ9qWyhQ6VMrcymYrNvrdOmYaTopc2soaRGq9ymaKZ+oUGoQ6TRpq2kV7Ojt3ylaKplw+Ss3azdoUOn2q3MpKOqvrlErLCksLvyoUGm/axPpGquYbOju6Gzb6xPpECt06ZupmGk6KFDq+Go06FBsOquYbVvpc2kRqvcpGqqusXcpMahQaRIrcyquqXNrKGkXaazpEa3c6q6t064caFDpUy7oaFHoXWn2q1upWikV77HoUGtbr7Hst+n86ZoqrqqRqbooUOhdg==' },
  { name: "ja:shift_jis", encoding: 'shift_jis', text: TEXT.ja, b64:
    'jOGUeYLNlEyCxYKggumBQpa8kU+CzYLcgr6Ws4KigUKCx4KxgsWQtoLqgr2CqYLGgvGCxoypk5aCqoLCgqmCyoFCib2CxYLglJaIw4KigraC34K2gt+CtYK9j4qCxYNqg4OBW4Nqg4OBW4uDgqKCxIKigr2OloK+gq+CzYtMia+CtYLEgqKC6YFCjOGUeYLNgrGCsYLFjm6C34LEkGyK1ILGgqKCpILggsyC8Iypgr2BQoK1gqmC4IKggsaCxZW3gq2CxoK7guqCzY+RkLaCxoKigqSQbIrUkoaCxYjqlNTg1oirgsiO7ZGwgsWCoILBgr2Cu4Kkgr6BQg==' },
  { name: "ja:euc_jp", encoding: 'euc-jp', text: TEXT.ja, b64:
    'uOPH2qTPx62kx6SipOuho8y+wbCkz6TepMDMtaSkoaOkyaSzpMfAuKTspL+kq6TIpPOkyLirxfakrKTEpKukzKGjsr+kx6Tix/awxaSkpLik4aS4pOGkt6S/veqkx6XLpeOhvKXLpeOhvLXjpKSkxqSkpL+79qTApLGkz7WtsrGkt6TGpKSk66GjuOPH2qTPpLOks6THu8+k4aTGv8201qTIpKSkpqTipM6k8rirpL+ho6S3pKuk4qSipMikx8q5pK+kyKS9pOykz73xwLikyKSkpKa/zbTWw+akx7DsyNbg2LCtpMq878KypMekoqTDpL+kvaSmpMChow==' },
  { name: "ko:cp949", encoding: 'euc-kr', text: TEXT.ko, b64:
    'tOvH0bnOsbnAuiC5zsHWsPjIrbG5wMy02S4gtOvH0bnOsbnAxyDB1rHHwLogsbm5zr+hsNQgwNaw7SwguPC15yCxx7fCwLogsbm5zsC4t866zsXNILOqv8K02S4gsde0wiC/wLTDIL7GxKe/oSDH0LGzv6EgsKG8rSDEo7G4temw+iDH1LKyILD4us64piDH373AtM+02S4gv+y4rrTCIMDMIMOlwLsgwNCw7SC4ucC6ILDNwLsguei/7yC89iDA1r76tNku' },
  { name: "ru:cp1251", encoding: 'windows-1251', text: TEXT.ru, b64:
    'wvHlIPH34PHy6+ji++Ug8eXs/Ogg7+717uboIOTw8+Mg7eAg5PDz4+AsIOrg5uTg/yDt5fH34PHy6+ji4P8g8eXs/P8g7eXx9+Dx8uvo4uAg7+4t8eLu5ezzLiDC8bgg8ezl+ODr7vH8IOIg5O7s5SDO4evu7fHq6PUuIMbl7eAg8+ft4OvgLCD38u4g7PPmIOH76yDiIPHi/+foIPEg4fvi+OX+IOIg6PUg5O7s5SD08ODt9vPm5e3q7v4t4/Pi5fDt4O3y6u7pLg==' },
  { name: "ru:koi8_r", encoding: 'koi8-r', text: TEXT.ru, b64:
    '99PFINPewdPUzMnX2cUg08XN2Mkg0M/Iz9bJIMTS1ccgzsEgxNLVx8EsIMvB1sTB0SDOxdPewdPUzMnXwdEg08XN2NEgzsXT3sHT1MzJ18Eg0M8t09fPxc3VLiD306Mg083F28HMz9PYINcgxM/NxSDvwszPztPLycguIPbFzsEg1drOwczBLCDe1M8gzdXWIMLZzCDXINPX0drJINMgwtnX28XAINcgycggxM/NxSDG0sHOw9XWxc7Lz8Atx9XXxdLOwc7Uy8/KLg==' },
  { name: "fr:cp1252", encoding: 'windows-1252', text: TEXT.fr, b64:
    'SWwg6XRhaXQgdW5lIGZvaXMsIGRhbnMgdW4gY2jidGVhdSB0cuhzIOlsb2lnbuksIHVuZSBwcmluY2Vzc2UgcXVpIHLqdmFpdCBkZSB2b3lhZ2VyLiBFbGxlIHBy6WbpcmFpdCBsZXMgZm9y6nRzIOAgbGEgY291ciwgZXQgY2hhcXVlIG1hdGluIGVsbGUgcyfpY2hhcHBhaXQgcG91ciDpY291dGVyIGxlcyBvaXNlYXV4LiDHYSwgYyfpdGFpdCBz+3Iu' },
  { name: "en_quotes:cp1252", encoding: 'windows-1252', text: TEXT.en_quotes, b64:
    'SGUgc2FpZCCTbm90aGluZ5QgYW5kIGxlZnQglyB0aGF0IHdhcyBhbGwuIEl0knMgZmluZS4gVGhlIGVuZC4=' },
  { name: "el:cp1253", encoding: 'windows-1253', text: TEXT.el, b64:
    'xyDF6+vc5OEg5d/t4ekg7OnhIPf+8eEg9OfyIO3v9Onv4e3h9O/r6ere8iDF9fH+8OfyLiDHIPDx+fTl/e/189wg9OfyIOXf7eHpIOcgweje7eEsIOzp4SDh8Pwg9OnyIOHx9+Hp/PTl8eXyIPD86+Xp8iD07/Ug6vzz7O/1LiDP6SDc7ejx+fDv6SDl5P4g4ePh8O/97SD07yD24ePn9PwsIPTnIOjc6+Hz8+Eg6uHpIPTp8iDs5ePc6+XyIPP15uf03vPl6fIg7N338ekg4fHj3CD07yDi8dzk9S4=' },
  { name: "he:cp1255", encoding: 'windows-1255', text: TEXT.he, b64:
    '6fjl+ezp7SDk6eAg8un4IPL66ffkIO7g5eMsIOXk6eAg5/nl4eQg7ODw+entIPjh6e0g4evsIOTy5eztLiDh4eX3+CDk7Ovw5SDs+eX3IOX38Onw5SDs5+0g6PjpLCD06fjl+iDl4uHp8OQuIODn+CDr6iDp+eHw5SDh4en6IPf05CD36O8g5ePp4fjw5SDy7CDk8fT4IOTn4/kg+ff44PDlIOH54eXyIPny4fgu' },
  { name: "ar:cp1256", encoding: 'windows-1256', text: TEXT.ar, b64:
    'x+Hex+XRySDl7SDax9XjySDj1dEg5sPfyNEg48/k5cehIObK3tog2uHsINbdx90g5OXRIMfh5O3hLiDt0ubRIMfh48/t5Mkg3+Eg2sfjIOPhx+3t5CDH4dPtx80g4+Qg487K4d0gw+TNx8Egx+Hax+HjIOHj1Mflz8kgx+HD5dHH48fKIObH4ePKx83dIObH4cPT5sfeIMfh3s/t48kgx+HK7SDK48rhxiDIx+HN7cfJLg==' },
  { name: "th:cp874", encoding: 'windows-874', text: TEXT.th, b64:
    'ocPYp+C3vsHL0rmkw+C757ngwdfNp8vFx6eizae7w9Dgt8jkt8IgwdW7w9Cq0qHDy8XSwsXp0rmkuSDhxdDB1cfRtLfV6MrHwqfSwcHSocHSwiC32KHgqunSvNnppLmo0M3NoeS7t9On0rnhxdDgtOeh5iCh5+S74sOn4MPVwrkgtc254MLnubXF0rS50bSo0OC158Hku7Tpx8LN0svSw83D6M3C' },
]

const bytesOf = (b64: string) => new Uint8Array(Buffer.from(b64, 'base64'))

for (const f of LEGACY) {
  test(`detects ${f.name} and decodes it exactly`, () => {
    const bytes = bytesOf(f.b64)
    const found = detectEncoding(bytes)
    assert.equal(found.encoding, f.encoding)
    assert.equal(found.bom, 0)
    assert.equal(new TextDecoder(found.encoding).decode(bytes), f.text)
  })

  test(`counts ${f.name} in characters, not bytes`, () => {
    // The page count comes from this; a double-byte encoding would otherwise
    // report twice the pages.
    assert.equal(charCount(bytesOf(f.b64), f.encoding), [...f.text].length)
  })
}

test('a byte-order mark settles the encoding', () => {
  const text = 'Hello, мир'
  const utf8 = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode(text)])
  assert.deepEqual(detectEncoding(utf8), { encoding: 'utf-8', bom: 3 })

  const le = new Uint8Array([0xff, 0xfe, ...Buffer.from(text, 'utf16le')])
  assert.deepEqual(detectEncoding(le), { encoding: 'utf-16le', bom: 2 })
  assert.equal(decodeUtf16(le, true, 2), text)

  const be = Buffer.from(text, 'utf16le')
  be.swap16()
  const withBom = new Uint8Array([0xfe, 0xff, ...be])
  assert.deepEqual(detectEncoding(withBom), { encoding: 'utf-16be', bom: 2 })
  assert.equal(decodeUtf16(withBom, false, 2), text)
})

test('UTF-16 without a byte-order mark is recognised by its NULs', () => {
  const text = TEXT.fr
  const le = new Uint8Array(Buffer.from(text, 'utf16le'))
  assert.deepEqual(detectEncoding(le), { encoding: 'utf-16le', bom: 0 })
  assert.equal(decodeUtf16(le, true), text)

  const be = Buffer.from(text, 'utf16le')
  be.swap16()
  assert.deepEqual(detectEncoding(new Uint8Array(be)), { encoding: 'utf-16be', bom: 0 })
})

test('UTF-16 decoding keeps surrogate pairs and survives a long file', () => {
  const text = 'émoji 😀 '.repeat(5000)
  const le = new Uint8Array(Buffer.from(text, 'utf16le'))
  assert.equal(decodeUtf16(le, true), text)
})

test('UTF-8 is still UTF-8, including a sample cut mid-character', () => {
  const bytes = new TextEncoder().encode('Ж'.repeat(40_000))
  assert.equal(detectEncoding(bytes).encoding, 'utf-8')
  // 64 KB is even, so the sample ends between the two bytes of a character
  // only if the file starts misaligned; force that case.
  const shifted = new Uint8Array([0x41, ...bytes])
  assert.equal(detectEncoding(shifted).encoding, 'utf-8')
})

test('the UTF-8 check is strict', () => {
  assert.ok(isUtf8(new TextEncoder().encode('naïve 日本 😀')))
  assert.ok(!isUtf8(new Uint8Array([0xc0, 0xaf])), 'overlong')
  assert.ok(!isUtf8(new Uint8Array([0xed, 0xa0, 0x80])), 'surrogate')
  assert.ok(!isUtf8(new Uint8Array([0xf4, 0x90, 0x80, 0x80])), 'past U+10FFFF')
  assert.ok(!isUtf8(new Uint8Array([0xe9, 0x6c])), 'a Latin-1 é')
  assert.ok(!isUtf8(new Uint8Array([0x41, 0xe6, 0x97])), 'truncated, not allowed')
  assert.ok(isUtf8(new Uint8Array([0x41, 0xe6, 0x97]), true), 'truncated, allowed for a sample')
})

test('Windows-1252 decodes natively, matching the WHATWG decoder', () => {
  const all = new Uint8Array(256).map((_, i) => i)
  assert.equal(decodeWindows1252(all), new TextDecoder('windows-1252').decode(all))
})

test('a wrong UTF-8 guess is recognisable', () => {
  assert.ok(looksMisdecoded('caf\uFFFD'))
  assert.ok(looksMisdecoded('H\u0000e\u0000'))
  assert.ok(!looksMisdecoded('café — “fine”'))
})

test('plain ASCII never leaves the fast path', () => {
  // No high bytes, no NULs: UTF-8, whatever else it could also be.
  assert.equal(detectEncoding(new TextEncoder().encode('just ascii\n'.repeat(100))).encoding, 'utf-8')
})


/*
 * Markdown and HTML in a legacy encoding are decoded on the native side by
 * iconv-lite (prepare.ts `decodeLegacy`), plain text by the viewer's
 * TextDecoder. Both must give the same text, under prepare.ts's names.
 */
test('iconv-lite decodes every legacy sample exactly as TextDecoder does', () => {
  const iconv = createRequire(import.meta.url)('iconv-lite') as { decode: (b: Buffer, e: string) => string }
  const prepare = readFileSync(new URL('../renderers/webview/prepare.ts', import.meta.url), 'utf8')
  assert.ok(prepare.includes("const ICONV_NAME: Partial<Record<TextEncoding, string>> = { 'euc-kr': 'cp949' }"))
  for (const f of LEGACY) {
    const name = f.encoding === 'euc-kr' ? 'cp949' : f.encoding
    assert.equal(iconv.decode(Buffer.from(f.b64, 'base64'), name), f.text, f.name)
  }
})
