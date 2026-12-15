/**
 * Markdown → HTML, at prepare time.
 *
 * ## Why this replaced the viewer's renderer
 *
 * The viewer had a line-by-line renderer that made every source line its own
 * `<p>` ([AUDIT5 A2](../../../AUDIT5.md)). Most Markdown is hard-wrapped at
 * ~80 columns (every README and most notes), so a paragraph came out as a
 * stack of one-line paragraphs with paragraph spacing between them. It had no
 * tables, no nested lists, no `_em_`/`__strong__`, and quotes split per line.
 *
 * This one follows CommonMark's block structure closely enough for ordinary
 * documents, plus the GitHub extensions people expect (tables, task lists,
 * strikethrough, bare-URL links). It runs on the native side, so its output
 * goes through **both** sanitiser passes like any other HTML: `sanitizeHtml`
 * in `prepare.ts`, then the viewer's DOM pass at render. The old renderer ran
 * inside the viewer and its output skipped the native pass.
 *
 * ## What it deliberately does not do
 *
 * - **Raw HTML is shown as text, not interpreted.** Unchanged from before:
 *   sanitised HTML would be safe, but a Markdown file is something a person
 *   wrote to be read as text, and README markup shown as written is better than
 *   half-rendered.
 * - **Images load only from `data:` URLs.** The viewer's CSP allows nothing
 *   else, so a relative or remote image would be a broken icon. Its alt text is
 *   shown instead.
 * - Footnotes, definition lists, math and HTML entities beyond the escaping
 *   below are not supported.
 *
 * No imports, so the tests run it directly.
 */

interface LinkRef {
  href: string
}

interface Ctx {
  refs: Map<string, LinkRef>
  /** Heading slugs already used, for GitHub-style `-1`, `-2` suffixes. */
  slugs: Map<string, number>
}

/**
 * Prefix for heading ids, and for in-document links to them.
 *
 * Without it a heading called "Paper" would get `id="paper"`, the id of the
 * viewer's own container, and the page's `#paper` styles would apply to it.
 */
const ID_PREFIX = 'md-'

/**
 * YAML front matter: a `---` line first, a closing `---` or `...` line, and
 * metadata between (Jekyll, Hugo, Obsidian, most static-site notes). It is
 * not part of the document; read as Markdown it became a rule and then a
 * setext heading reading "title: …" (seen on a device). Only at the very top,
 * and only when it closes, so a document that merely opens with a rule keeps it.
 */
const FRONT_MATTER = /^---[ ]*\n([\s\S]*?)\n(?:---|\.\.\.)[ ]*(?:\n|$)/

/** At least one `key:` line, so rule–paragraph–rule at the top stays Markdown. */
function stripFrontMatter(text: string): string {
  const m = FRONT_MATTER.exec(text)
  return m && /^[ ]*[\w"'-][\w"' .-]*:(?:[ ]|$)/m.test(m[1]) ? text.slice(m[0].length) : text
}

export function markdownToHtml(src: string): string {
  const text = src
    .replace(/\r\n?/g, '\n')
    .replace(/^\uFEFF/, '')
    // NUL is the placeholder delimiter in `inline`; real text never has one.
    .replace(/\u0000/g, '�')
    // Tabs as four spaces, so indentation is one unit to measure.
    .replace(/\t/g, '    ')

  const ctx: Ctx = { refs: new Map(), slugs: new Map() }
  const lines = collectRefs(stripFrontMatter(text).split('\n'), ctx.refs)
  return renderBlocks(lines, ctx, false)
}

// ------------------------------------------------------------------ blocks --

const FENCE_OPEN = /^( {0,3})(`{3,}|~{3,})(.*)$/
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})[ ]*$/
const ATX = /^ {0,3}(#{1,6})(?:[ ]+(.*?))?(?:[ ]+#+)?[ ]*$/
const HR = /^ {0,3}(?:(?:\*[ ]*){3,}|(?:-[ ]*){3,}|(?:_[ ]*){3,})$/
const QUOTE = /^ {0,3}> ?(.*)$/
const REF_DEF = /^ {0,3}\[([^\]^][^\]]*)\]:[ ]*<?([^\s>]+)>?(?:[ ]+(?:"[^"]*"|'[^']*'|\([^)]*\)))?[ ]*$/

interface Marker {
  indent: number
  ordered: boolean
  start: number
  /** `-`, `*`, `+`, or the `.`/`)` after a number. Items of one list share it. */
  delim: string
  /** Columns from the line start to the item's content. */
  width: number
  rest: string
}

/** A list item's marker, at any indentation; callers bound the indent. */
function listMarker(line: string): Marker | null {
  const m = /^( *)([-*+]|\d{1,9}[.)])( +|$)(.*)$/.exec(line)
  if (!m) return null
  const spaces = m[3].length
  // Five or more spaces after the marker start indented code inside the item;
  // the content then begins one space in (CommonMark 5.2).
  const pad = spaces === 0 || spaces > 4 ? 1 : spaces
  const ordered = m[2][0] >= '0' && m[2][0] <= '9'
  return {
    indent: m[1].length,
    ordered,
    start: ordered ? parseInt(m[2], 10) : 1,
    delim: ordered ? m[2].slice(-1) : m[2],
    width: m[1].length + m[2].length + pad,
    rest: spaces > 4 ? ' '.repeat(spaces - 1) + m[4] : m[4],
  }
}

function isFenceOpen(line: string): boolean {
  const f = FENCE_OPEN.exec(line)
  // A backtick fence's info string may not contain a backtick.
  return !!f && !(f[2][0] === '`' && f[3].includes('`'))
}

/** Whether a line starts a block that ends a paragraph or a lazy continuation. */
function startsBlock(line: string): boolean {
  if (isFenceOpen(line) || ATX.test(line) || HR.test(line) || QUOTE.test(line)) return true
  const m = listMarker(line)
  return !!m && m.indent <= 3
}

/** Pulls `[label]: url` definitions out, outside code fences. */
function collectRefs(lines: string[], refs: Map<string, LinkRef>): string[] {
  const kept: string[] = []
  let fence: string | null = null
  for (const line of lines) {
    if (fence) {
      const close = FENCE_CLOSE.exec(line)
      if (close && close[1][0] === fence[0] && close[1].length >= fence.length) fence = null
      kept.push(line)
      continue
    }
    if (isFenceOpen(line)) {
      fence = FENCE_OPEN.exec(line)![2]
      kept.push(line)
      continue
    }
    const def = REF_DEF.exec(line)
    if (def) {
      const label = normalizeLabel(def[1])
      // The first definition of a label wins.
      if (!refs.has(label)) refs.set(label, { href: def[2] })
      continue
    }
    kept.push(line)
  }
  return kept
}

function normalizeLabel(label: string): string {
  return label.trim().replace(/\s+/g, ' ').toLowerCase()
}

/**
 * Renders a run of lines as blocks.
 *
 * `tight` is for the items of a tight list, whose paragraphs are bare text
 * rather than `<p>` elements.
 */
function renderBlocks(lines: string[], ctx: Ctx, tight: boolean): string {
  const out: string[] = []
  let para: string[] = []

  const flush = () => {
    if (!para.length) return
    const body = inline(para.join('\n'), ctx)
    out.push(tight ? body : `<p>${body}</p>`)
    para = []
  }

  let i = 0
  while (i < lines.length) {
    const line = lines[i]

    if (!line.trim()) {
      flush()
      i++
      continue
    }

    // Fenced code.
    if (isFenceOpen(line)) {
      flush()
      const open = FENCE_OPEN.exec(line)!
      const indent = open[1].length
      const marker = open[2]
      const info = open[3].trim().split(/\s+/)[0] ?? ''
      const body: string[] = []
      i++
      while (i < lines.length) {
        const close = FENCE_CLOSE.exec(lines[i])
        if (close && close[1][0] === marker[0] && close[1].length >= marker.length) {
          i++
          break
        }
        // Content loses up to the fence's own indentation, no more.
        body.push(lines[i].replace(new RegExp(`^ {0,${indent}}`), ''))
        i++
      }
      const lang = /^[\w+#.-]+$/.test(info) ? ` class="language-${info}"` : ''
      out.push(`<pre><code${lang}>${escapeHtml(body.join('\n'))}</code></pre>`)
      continue
    }

    // Indented code. Cannot interrupt a paragraph: there, an indented line is
    // a continuation.
    if (!para.length && /^ {4}/.test(line)) {
      const body: string[] = []
      while (i < lines.length && (/^ {4}/.test(lines[i]) || !lines[i].trim())) {
        body.push(lines[i].slice(4))
        i++
      }
      while (body.length && !body[body.length - 1].trim()) body.pop()
      out.push(`<pre><code>${escapeHtml(body.join('\n'))}</code></pre>`)
      continue
    }

    const atx = ATX.exec(line)
    if (atx) {
      flush()
      out.push(heading(atx[1].length, atx[2] ?? '', ctx))
      i++
      continue
    }

    // Setext underlines, checked before the thematic break: `---` under a
    // paragraph makes it a heading, not a rule.
    if (para.length && /^ {0,3}=+[ ]*$/.test(line)) {
      const title = para.join('\n')
      para = []
      out.push(heading(1, title, ctx))
      i++
      continue
    }
    if (para.length && /^ {0,3}-+[ ]*$/.test(line)) {
      const title = para.join('\n')
      para = []
      out.push(heading(2, title, ctx))
      i++
      continue
    }

    if (HR.test(line)) {
      flush()
      out.push('<hr>')
      i++
      continue
    }

    if (line.includes('|')) {
      const table = parseTable(lines, i, ctx)
      if (table) {
        flush()
        out.push(table.html)
        i = table.next
        continue
      }
    }

    if (QUOTE.test(line)) {
      flush()
      const inner: string[] = []
      while (i < lines.length) {
        const l = lines[i]
        const q = QUOTE.exec(l)
        if (q) {
          inner.push(q[1])
          i++
          continue
        }
        // A lazy continuation: a plain line carrying on the quote's paragraph.
        const last = inner[inner.length - 1]
        if (l.trim() && last !== undefined && last.trim() && !startsBlock(l)) {
          inner.push(l)
          i++
          continue
        }
        break
      }
      out.push(`<blockquote>\n${renderBlocks(inner, ctx, false)}\n</blockquote>`)
      continue
    }

    const marker = listMarker(line)
    // An ordered list may interrupt a paragraph only when it starts at 1, so
    // "the year\n1984. was…" stays prose.
    if (marker && marker.indent <= 3 && !(para.length && marker.ordered && marker.start !== 1)) {
      flush()
      const list = parseList(lines, i, ctx)
      out.push(list.html)
      i = list.next
      continue
    }

    para.push(line.replace(/^ +/, ''))
    i++
  }

  flush()
  return out.join('\n')
}

function heading(level: number, raw: string, ctx: Ctx): string {
  const html = inline(raw.trim(), ctx)
  const base = slugify(textOf(html)) || 'section'
  const seen = ctx.slugs.get(base) ?? 0
  ctx.slugs.set(base, seen + 1)
  const id = seen ? `${base}-${seen}` : base
  return `<h${level} id="${ID_PREFIX}${escapeHtml(id)}">${html}</h${level}>`
}

/**
 * GitHub's anchor rule, near enough: lowercase, ASCII punctuation other than
 * `-` and `_` removed, spaces to hyphens. Letters of any script are kept.
 */
function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[!-,./:-@[-^`{-~]/g, '')
    .trim()
    .replace(/\s/g, '-')
}

function textOf(html: string): string {
  return html
    .replace(/<[^>]*>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
}

function parseList(lines: string[], start: number, ctx: Ctx): { html: string; next: number } {
  const first = listMarker(lines[start])!
  const items: { lines: string[]; task: boolean | null }[] = []
  let loose = false
  let i = start

  while (i < lines.length) {
    const m = listMarker(lines[i])
    if (!m || m.indent > 3 || m.ordered !== first.ordered || m.delim !== first.delim) break
    // `- - -` is a rule, not an item.
    if (HR.test(lines[i])) break

    const body: string[] = [m.rest]
    i++
    let blank = false
    while (i < lines.length) {
      const l = lines[i]
      if (!l.trim()) {
        blank = true
        body.push('')
        i++
        continue
      }
      const indent = l.length - l.replace(/^ +/, '').length
      if (indent >= m.width) {
        body.push(l.slice(m.width))
        blank = false
        i++
        continue
      }
      // A marker indented past this item's own one but short of its content:
      // a child list written with two-space nesting under "1. ", which
      // CommonMark would not nest. Nesting it is what the author meant.
      if (!blank && indent > m.indent && listMarker(l)) {
        body.push(l.slice(indent))
        i++
        continue
      }
      if (blank || startsBlock(l)) break
      // A lazy continuation of the item's paragraph.
      body.push(l.replace(/^ +/, ''))
      i++
    }

    // Blank lines at the end of an item belong between items.
    let trailing = 0
    while (body.length > 1 && !body[body.length - 1].trim()) {
      body.pop()
      trailing++
    }
    const next = i < lines.length ? listMarker(lines[i]) : null
    if (trailing && next && next.indent <= 3 && next.ordered === first.ordered && next.delim === first.delim) {
      loose = true
    }
    // A blank line between two of the item's own blocks also makes it loose.
    if (body.some((l, k) => k > 0 && !l.trim())) loose = true

    let task: boolean | null = null
    const t = /^\[([ xX])\][ ]+(.*)$/.exec(body[0])
    if (t) {
      task = t[1] !== ' '
      body[0] = t[2]
    }
    items.push({ lines: body, task })
  }

  const tag = first.ordered ? 'ol' : 'ul'
  const startAttr = first.ordered && first.start !== 1 ? ` start="${first.start}"` : ''
  const html = items
    .map((item) => {
      let inner = renderBlocks(item.lines, ctx, !loose)
      if (item.task === null) return `<li>${inner}</li>`
      const box = item.task ? '☑ ' : '☐ '
      inner = inner.startsWith('<p>') ? `<p>${box}${inner.slice(3)}` : box + inner
      return `<li class="sr-task">${inner}</li>`
    })
    .join('\n')
  return { html: `<${tag}${startAttr}>\n${html}\n</${tag}>`, next: i }
}

/** Splits a table row on unescaped pipes; `\|` is a literal pipe in a cell. */
function splitRow(line: string): string[] {
  let s = line.trim()
  if (s.startsWith('|')) s = s.slice(1)
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1)
  const cells: string[] = []
  let cur = ''
  for (let k = 0; k < s.length; k++) {
    const ch = s[k]
    if (ch === '\\' && s[k + 1] === '|') {
      cur += '|'
      k++
    } else if (ch === '|') {
      cells.push(cur)
      cur = ''
    } else {
      cur += ch
    }
  }
  cells.push(cur)
  return cells
}

/** A GitHub table whose header row is `lines[i]`, or null. */
function parseTable(lines: string[], i: number, ctx: Ctx): { html: string; next: number } | null {
  const delimLine = lines[i + 1]
  if (delimLine === undefined || !delimLine.includes('|')) return null
  const head = splitRow(lines[i])
  const delim = splitRow(delimLine)
  if (head.length !== delim.length) return null
  if (!delim.every((c) => /^ *:?-+:? *$/.test(c))) return null

  const align = delim.map((c) => {
    const d = c.trim()
    const left = d.startsWith(':')
    const right = d.endsWith(':')
    return left && right ? 'center' : right ? 'right' : left ? 'left' : ''
  })

  const rows: string[][] = []
  let j = i + 2
  // Rows must carry a pipe, so a paragraph that follows without a blank line
  // is not swallowed into the table.
  while (j < lines.length && lines[j].trim() && lines[j].includes('|') && !startsBlock(lines[j])) {
    rows.push(splitRow(lines[j]))
    j++
  }

  // `style`, not `align`: the viewer's own `th, td { text-align: left }` rule
  // outranks a presentational attribute. Both sanitisers keep `text-align`.
  const cell = (tag: string, text: string, k: number) =>
    `<${tag}${align[k] ? ` style="text-align:${align[k]}"` : ''}>${inline(text.trim(), ctx)}</${tag}>`
  const thead = `<thead><tr>${head.map((c, k) => cell('th', c, k)).join('')}</tr></thead>`
  const tbody = rows.length
    ? `<tbody>${rows.map((r) => `<tr>${head.map((_, k) => cell('td', r[k] ?? '', k)).join('')}</tr>`).join('\n')}</tbody>`
    : ''
  return { html: `<div class="sr-scroll-x"><table class="sr-md">${thead}${tbody}</table></div>`, next: j }
}

// ------------------------------------------------------------------ inline --

/**
 * Inline Markdown in one block's text.
 *
 * Works by placeholders. Code spans, escapes, links and images are rendered
 * first and parked as `\0n\0` tokens. Then the remaining text is HTML-escaped
 * and given its emphasis, and the tokens are put back. So emphasis can never
 * reach inside a code span or an attribute, which the old renderer allowed:
 * it bolded `**` inside backticks.
 */
function inline(src: string, ctx: Ctx): string {
  const slots: string[] = []
  const hold = (html: string) => `\u0000${slots.push(html) - 1}\u0000`
  let s = src

  // Code spans: a run of backticks closed by a run of the same length.
  s = s.replace(/(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g, (_m, _ticks: string, code: string) => {
    const flat = code.replace(/\n/g, ' ')
    const body = flat.length > 2 && flat.startsWith(' ') && flat.endsWith(' ') && flat.trim() ? flat.slice(1, -1) : flat
    return hold(`<code>${escapeHtml(body)}</code>`)
  })

  // Hard line breaks: two spaces or a backslash before the newline.
  s = s.replace(/(?: {2,}|\\)\n/g, () => hold('<br>'))

  // Backslash escapes of ASCII punctuation.
  s = s.replace(/\\([!-/:-@[-`{-~])/g, (_m, c: string) => hold(escapeHtml(c)))

  // Autolinks.
  s = s.replace(/<((?:https?|ftp):\/\/[^\s<>]+|mailto:[^\s<>]+)>/gi, (_m, url: string) =>
    hold(anchor(url, escapeHtml(url))),
  )
  s = s.replace(/<([\w.+-]+@[\w-]+(?:\.[\w-]+)+)>/g, (_m, mail: string) =>
    hold(anchor(`mailto:${mail}`, escapeHtml(mail))),
  )

  // Images, then links. The destination allows one level of balanced
  // parentheses, which Wikipedia URLs need.
  const DEST = String.raw`<[^>\n]*>|[^\s()]*(?:\([^\s()]*\)[^\s()]*)*`
  const TITLE = String.raw`(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?`
  const TEXT = String.raw`(?:[^\[\]]|\[[^\[\]]*\])*`
  s = s.replace(new RegExp(String.raw`!\[(${TEXT})\]\(\s*(${DEST})${TITLE}\s*\)`, 'g'), (_m, alt: string, url: string) =>
    hold(image(alt, unbracket(url))),
  )
  s = s.replace(new RegExp(String.raw`\[(${TEXT})\]\(\s*(${DEST})${TITLE}\s*\)`, 'g'), (_m, text: string, url: string) =>
    hold(anchor(unbracket(url), emphasis(escapeHtml(text)))),
  )

  // Reference links: [text][label], [label][], and [label] when defined.
  s = s.replace(new RegExp(String.raw`(!?)\[(${TEXT})\]\[([^\]]*)\]`, 'g'), (whole, bang: string, text: string, label: string) => {
    const ref = ctx.refs.get(normalizeLabel(label || text))
    if (!ref) return whole
    return hold(bang ? image(text, ref.href) : anchor(ref.href, emphasis(escapeHtml(text))))
  })
  s = s.replace(new RegExp(String.raw`(!?)\[(${TEXT})\](?![(:])`, 'g'), (whole, bang: string, text: string) => {
    const ref = ctx.refs.get(normalizeLabel(text))
    if (!ref) return whole
    return hold(bang ? image(text, ref.href) : anchor(ref.href, emphasis(escapeHtml(text))))
  })

  // Bare URLs, GitHub-style. Trailing punctuation stays outside the link.
  s = s.replace(
    /(^|[\s(*_~])((?:https?:\/\/|www\.)[^\s<\u0000]*[^\s<\u0000.,:;"')\]!?*_~])/g,
    (_m, before: string, url: string) =>
      before + hold(anchor(url.startsWith('www.') ? `http://${url}` : url, escapeHtml(url))),
  )

  s = emphasis(escapeHtml(s))
  return restore(s, slots)
}

function emphasis(s: string): string {
  return (
    s
      .replace(/(\*\*\*|___)(?=\S)([\s\S]*?\S)\1/g, '<strong><em>$2</em></strong>')
      .replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, '<strong>$1</strong>')
      // Underscores only at word boundaries, so snake_case_names survive.
      .replace(/(^|[^\w])__(?=\S)([\s\S]*?\S)__(?!\w)/g, '$1<strong>$2</strong>')
      .replace(/(^|[^*])\*(?=[^\s*])([\s\S]*?[^\s*])\*(?!\*)/g, '$1<em>$2</em>')
      .replace(/(^|[^\w])_(?=[^\s_])([\s\S]*?[^\s_])_(?!\w)/g, '$1<em>$2</em>')
      .replace(/~~(?=\S)([\s\S]*?\S)~~/g, '<del>$1</del>')
  )
}

/** Puts parked HTML back; a slot can hold slots (a code span in link text). */
function restore(s: string, slots: string[]): string {
  let out = s
  for (let pass = 0; pass <= slots.length && out.includes('\u0000'); pass++) {
    out = out.replace(/\u0000(\d+)\u0000/g, (_m, n: string) => slots[Number(n)] ?? '')
  }
  return out
}

function unbracket(url: string): string {
  return url.startsWith('<') && url.endsWith('>') ? url.slice(1, -1) : url
}

/**
 * A link, or the bare text when its destination is executable.
 *
 * The scheme is read after undoing entity and control-character tricks, the
 * same probe the old renderer's `safeUrl` used. Fragment links are pointed at
 * the prefixed heading ids.
 */
function anchor(url: string, inner: string): string {
  if (isUnsafeUrl(url)) return inner
  const href = url.startsWith('#') ? `#${ID_PREFIX}${url.slice(1).toLowerCase()}` : url
  return `<a href="${escapeHtml(href)}">${inner}</a>`
}

function image(alt: string, url: string): string {
  if (/^data:image\/(?:png|jpe?g|gif|webp|avif|bmp);/i.test(url)) {
    return `<img alt="${escapeHtml(alt)}" src="${escapeHtml(url)}">`
  }
  return alt.trim() ? `<span class="sr-md-img">${escapeHtml(alt)}</span>` : ''
}

function isUnsafeUrl(url: string): boolean {
  const probe = url
    .replace(/&#x([0-9a-f]+);?/gi, (_m, h: string) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&#(\d+);?/g, (_m, d: string) => String.fromCharCode(Number(d)))
    .replace(/&colon;/gi, ':')
    .replace(/[\u0000- ]/g, '')
    .toLowerCase()
  return /^(?:javascript|vbscript|data|file):/.test(probe)
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}
