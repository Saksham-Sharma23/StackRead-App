/* The error screen's words (AUDIT5 D6). No imports, so the tests run it directly. */

/**
 * Plain words for the failures people actually meet. Messages written for
 * people by this app (size limits, protected Office files) pass through; a
 * library's own text is replaced, since "end of central directory" helps no one.
 */
export function describe(raw: string): { title: string; body: string } {
  const message = raw.replace(/^(Error|TypeError|RangeError):\s*/i, '').trim()
  if (/missing/i.test(message)) {
    return {
      title: 'This file is missing',
      body: 'StackRead’s copy of it is gone. Remove it from the library, then add the original again.',
    }
  }
  if (/too large/i.test(message)) return { title: 'This file is too large to open', body: message }
  if (/password-protected/i.test(message)) return { title: 'This file is password-protected', body: message }
  if (/renderer stopped|stopped working/i.test(message)) {
    return {
      title: 'The page stopped responding',
      body: 'This document needed more memory than the viewer had. Trying again often works; if not, open it in another app.',
    }
  }
  if (/^(This|StackRead|No pages|Comic pages)/.test(message)) return { title: 'Couldn’t open this file', body: message }
  return {
    title: 'Couldn’t open this file',
    body: 'It may be damaged, or saved in a way StackRead can’t read yet. Another app may still open it.',
  }
}
