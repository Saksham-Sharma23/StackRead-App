/**
 * Finding and removing elements in untrusted HTML, in one forward pass.
 *
 * These were regexes such as `<script\b[\s\S]*?<\/script\s*>`. A regex with no
 * match does not fail once: it searches to the end of the document from *every*
 * opening tag. A 320 KB file of `<iframe ` and nothing else took 23 seconds on
 * a PC, on the JS thread, so it froze the app — and prefetch could do that to
 * someone reading the file next to it (AUDIT7 S1).
 *
 * Everything here remembers that a closing tag was not found and never looks for
 * it again, so the work grows with the length of the document and nothing else.
 * Markup from a file goes through these rather than a new `[\s\S]*?` pattern.
 *
 * No imports, so the tests run it directly.
 */

/**
 * Replaces each `<name …>…</name>`, for any of `names`, with what `replace`
 * returns. Lazy, as the regexes were: an element ends at the first closing tag
 * of its own name. One that is never closed is left as it is.
 */
export function replaceElements(
  html: string,
  names: readonly string[],
  replace: (whole: string, name: string) => string,
): string {
  const open = new RegExp(`<(${names.join('|')})\\b`, 'gi')
  const closers = new Map<string, RegExp>()
  const unclosed = new Set<string>()
  let out = ''
  let done = 0

  for (let m = open.exec(html); m; m = open.exec(html)) {
    const name = m[1].toLowerCase()
    let close = closers.get(name)
    if (!close) closers.set(name, (close = new RegExp(`</${name}\\s*>`, 'gi')))
    // Known to have no closing tag from here on.
    if (unclosed.has(name)) continue
    close.lastIndex = open.lastIndex
    if (!close.exec(html)) {
      unclosed.add(name)
      continue
    }
    out += html.slice(done, m.index) + replace(html.slice(m.index, close.lastIndex), name)
    done = open.lastIndex = close.lastIndex
  }
  return done ? out + html.slice(done) : html
}

/** Removes opening and closing tags of `names`, leaving whatever is between them. */
export function removeTags(html: string, names: readonly string[]): string {
  const tag = new RegExp(`</?(?:${names.join('|')})\\b`, 'gi')
  let out = ''
  let done = 0
  for (let m = tag.exec(html); m; m = tag.exec(html)) {
    const end = html.indexOf('>', tag.lastIndex)
    // No `>` after this one, so none after any later one either.
    if (end < 0) break
    out += html.slice(done, m.index)
    done = tag.lastIndex = end + 1
  }
  return done ? out + html.slice(done) : html
}

/** Removes `<!-- … -->`. One that is never closed is left as it is. */
export function removeComments(html: string): string {
  let out = ''
  let done = 0
  for (let at = html.indexOf('<!--'); at >= 0; at = html.indexOf('<!--', done)) {
    const end = html.indexOf('-->', at + 4)
    if (end < 0) break
    out += html.slice(done, at)
    done = end + 3
  }
  return done ? out + html.slice(done) : html
}

/** Replaces every tag with `by`, leaving the text. A `<` that starts no tag stays. */
export function stripTags(html: string, by = ''): string {
  let out = ''
  let done = 0
  let from = 0
  for (let at = html.indexOf('<'); at >= 0; at = html.indexOf('<', from)) {
    const end = html.indexOf('>', at + 1)
    if (end < 0) break
    from = end + 1
    // `<>` is text to a browser.
    if (end === at + 1) continue
    out += html.slice(done, at) + by
    done = from
  }
  return done ? out + html.slice(done) : html
}

/** Every `<name …>` start tag, in order. `name` may be a pattern. */
export function startTags(html: string, name: string): { tag: string; at: number }[] {
  const tags: { tag: string; at: number }[] = []
  const open = new RegExp(`<${name}\\b`, 'gi')
  for (let m = open.exec(html); m; m = open.exec(html)) {
    const end = html.indexOf('>', open.lastIndex)
    if (end < 0) break
    tags.push({ tag: html.slice(m.index, end + 1), at: m.index })
    open.lastIndex = end + 1
  }
  return tags
}

/** The first `<name …>` that `pattern` matches, as that match. The pattern sees one tag. */
export function matchTag(html: string, name: string, pattern: RegExp): RegExpExecArray | null {
  for (const { tag } of startTags(html, name)) {
    const found = pattern.exec(tag)
    if (found) return found
  }
  return null
}

/**
 * What is inside a page's `<body>`, or null if it has none.
 *
 * `last` ends it at the last `</body>`, for mail: a forwarded message can hold
 * several whole pages one after another.
 */
export function bodyOf(html: string, ends: 'first' | 'last' = 'first'): string | null {
  const open = /<body\b/i.exec(html)
  const start = open ? html.indexOf('>', open.index) : -1
  if (start < 0) return null
  const close = /<\/body\s*>/gi
  close.lastIndex = start + 1
  let end = -1
  for (let m = close.exec(html); m; m = close.exec(html)) {
    end = m.index
    if (ends === 'first') break
  }
  return end < 0 ? null : html.slice(start + 1, end)
}
