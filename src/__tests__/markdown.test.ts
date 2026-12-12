import { test } from 'node:test'
import assert from 'node:assert/strict'

import { markdownToHtml } from '../renderers/webview/markdown.ts'
import { sanitizeHtml } from '../renderers/webview/sanitize.ts'

/*
 * AUDIT5 A2 — Markdown rendered at prepare time.
 *
 * The renderer it replaced made every source line its own paragraph. These pin
 * the block structure people actually write, and the safety properties the
 * old renderer had (escaping, scheme checks), now in a module that runs
 * before the native sanitiser.
 */

const md = (src: string) => markdownToHtml(src)

test('a hard-wrapped paragraph is one paragraph', () => {
  const html = md('This paragraph is\nwrapped across\nthree lines.\n\nAnd a second.')
  assert.equal((html.match(/<p>/g) ?? []).length, 2)
  assert.match(html, /<p>This paragraph is\nwrapped across\nthree lines\.<\/p>/)
})

test('two trailing spaces or a backslash make a hard break', () => {
  assert.match(md('one  \ntwo'), /one<br>two/)
  assert.match(md('one\\\ntwo'), /one<br>two/)
})

test('a quote spanning lines is one quote, lazy lines included', () => {
  const html = md('> first\nlazy\n> third')
  assert.equal((html.match(/<blockquote>/g) ?? []).length, 1)
  assert.match(html, /<blockquote>\n<p>first\nlazy\nthird<\/p>\n<\/blockquote>/)
})

test('lists nest by indentation and continue across lines', () => {
  const html = md('- one\n  continued\n- two\n  - nested\n  - nested too\n- three')
  assert.match(html, /<li>one\ncontinued<\/li>/)
  assert.match(html, /<li>two\n<ul>\n<li>nested<\/li>\n<li>nested too<\/li>\n<\/ul><\/li>/)
  assert.equal((html.match(/<ul>/g) ?? []).length, 2)
})

test('two-space nesting under a numbered item still nests', () => {
  const html = md('1. one\n  - child\n2. two')
  assert.match(html, /<ol>\n<li>one\n<ul>\n<li>child<\/li>\n<\/ul><\/li>\n<li>two<\/li>\n<\/ol>/)
})

test('an ordered list keeps its start, and does not interrupt prose unless it starts at 1', () => {
  assert.match(md('3. three\n4. four'), /<ol start="3">/)
  const prose = md('It happened in\n1984. Then it stopped.')
  assert.doesNotMatch(prose, /<ol/)
})

test('a blank line between items makes paragraphs; a tight list has none', () => {
  assert.doesNotMatch(md('- a\n- b'), /<p>/)
  assert.match(md('- a\n\n- b'), /<li><p>a<\/p><\/li>/)
})

test('task list items', () => {
  const html = md('- [x] done\n- [ ] open')
  assert.match(html, /<li class="sr-task">☑ done<\/li>/)
  assert.match(html, /<li class="sr-task">☐ open<\/li>/)
})

test('pipe tables, with alignment and escaped pipes', () => {
  const html = md('| A | B | C |\n|:--|--:|:-:|\n| 1 | 2 \\| 3 | x |\n\nafter')
  assert.match(html, /<div class="sr-scroll-x"><table class="sr-md">/)
  assert.match(html, /<th style="text-align:left">A<\/th><th style="text-align:right">B<\/th><th style="text-align:center">C<\/th>/)
  assert.match(html, /<td style="text-align:right">2 \| 3<\/td>/)
  assert.match(html, /<p>after<\/p>/, 'the paragraph after the table is not swallowed')
})

test('a delimiter row without pipes is a setext heading, not a table', () => {
  assert.match(md('a | b\n---'), /<h2 id="md-a--b">a \| b<\/h2>/)
})

test('every emphasis form, and underscores inside words survive', () => {
  const html = md('*a* _b_ **c** __d__ ***e*** ~~f~~ snake_case_name')
  assert.match(html, /<em>a<\/em> <em>b<\/em> <strong>c<\/strong> <strong>d<\/strong> <strong><em>e<\/em><\/strong> <del>f<\/del> snake_case_name/)
})

test('emphasis never reaches inside a code span', () => {
  // The old renderer bolded this.
  assert.match(md('`a**b**c`'), /<code>a\*\*b\*\*c<\/code>/)
})

test('setext and ATX headings, with prefixed, de-duplicated ids', () => {
  const html = md('Title\n=====\n\n## Sub ##\n\n## Sub\n\n# Paper')
  assert.match(html, /<h1 id="md-title">Title<\/h1>/)
  assert.match(html, /<h2 id="md-sub">Sub<\/h2>/)
  assert.match(html, /<h2 id="md-sub-1">Sub<\/h2>/)
  // Never the viewer's own container id.
  assert.match(html, /<h1 id="md-paper">Paper<\/h1>/)
  assert.doesNotMatch(html, /id="paper"/)
})

test('in-document links point at the prefixed ids', () => {
  assert.match(md('[go](#Title)'), /href="#md-title"/)
})

test('fenced and indented code are escaped, never rendered', () => {
  const fenced = md('```js\nconst a = 1 < 2 && **b**\n```')
  assert.match(fenced, /<pre><code class="language-js">const a = 1 &lt; 2 &amp;&amp; \*\*b\*\*<\/code><\/pre>/)
  assert.match(md('    indented\n    code'), /<pre><code>indented\ncode<\/code><\/pre>/)
})

test('reference links, autolinks and bare URLs', () => {
  const html = md('[text][r] <https://a.example> and www.b.example. and https://c.example/x).\n\n[r]: https://r.example')
  assert.match(html, /<a href="https:\/\/r\.example">text<\/a>/)
  assert.match(html, /<a href="https:\/\/a\.example">https:\/\/a\.example<\/a>/)
  assert.match(html, /<a href="http:\/\/www\.b\.example">www\.b\.example<\/a>\./, 'trailing punctuation stays outside')
  assert.match(html, /<a href="https:\/\/c\.example\/x">https:\/\/c\.example\/x<\/a>\)/)
  assert.doesNotMatch(html, /\[r\]:/, 'definitions are not shown')
})

test('a link destination may hold balanced parentheses', () => {
  assert.match(md('[w](https://en.wikipedia.org/wiki/A_(b))'), /href="https:\/\/en\.wikipedia\.org\/wiki\/A_\(b\)"/)
})

test('images load only from data: URLs; otherwise the alt text shows', () => {
  assert.match(md('![a cat](img/cat.png)'), /<span class="sr-md-img">a cat<\/span>/)
  assert.doesNotMatch(md('![a cat](img/cat.png)'), /<img/)
  assert.match(md('![dot](data:image/png;base64,AAAA)'), /<img alt="dot" src="data:image\/png;base64,AAAA">/)
})

test('raw HTML is shown, not interpreted', () => {
  const html = md('<script>alert(1)</script> and <b>bold</b>')
  assert.doesNotMatch(html, /<script|<b>/)
  assert.match(html, /&lt;script&gt;/)
})

/*
 * Carried over from viewerHtml.test.ts, where these guarded the viewer's own
 * renderer. The property is the same: the link rewriter builds a real href out
 * of text that was escaped, so the scheme has to be checked where the
 * attribute is made.
 */
test('markdown link targets cannot carry an executable scheme', () => {
  for (const payload of [
    '[x](javascript:alert(1))',
    '[x](JaVaScRiPt:alert(1))',
    '![x](javascript:alert(1))',
    '[x](java&#115;cript:alert(1))',
    '[x](&#x6a;avascript:alert(1))',
    '[x](vbscript:msgbox)',
    '[x](data:text/html,<script>alert(1)</script>)',
    '<javascript:alert(1)>',
    '[x][r]\n\n[r]: javascript:alert(1)',
  ]) {
    const html = md(payload).toLowerCase()
    assert.doesNotMatch(html, /href="(?:javascript|vbscript|data)/, `executable scheme survived: ${payload}`)
  }
})

test('ordinary markdown links still work', () => {
  assert.match(md('[ok](https://example.com/a)'), /href="https:\/\/example\.com\/a"/)
  assert.match(md('[ok](mailto:a@b.example)'), /href="mailto:a@b\.example"/)
  assert.match(md('[ok](other.md)'), /href="other\.md"/)
})

test('the native sanitiser leaves ordinary output intact', () => {
  // Both passes run on this output; a sanitiser that stripped the alignment
  // or the task-list class would quietly undo the rendering.
  const html = md('| A |\n|:-:|\n| 1 |\n\n- [x] done\n\n# Head')
  assert.equal(sanitizeHtml(html), html)
})

test('CRLF line endings and tabs are normalised', () => {
  assert.match(md('a\r\nb\r\n\r\n-\titem'), /<p>a\nb<\/p>\n<ul>\n<li>item<\/li>\n<\/ul>/)
})
