import { usableTitle } from '../looks/text.ts'

/**
 * Titles read out of documents as they were opened, waiting for the reader to
 * close (AUDIT7 U12).
 *
 * Not written to the library at once: replacing the entry of the file on screen
 * hands its renderer a new `file`, and the page reloads (see `markOpened`).
 */
const waiting = new Map<string, string>()

export function noteDocumentTitle(fileId: string, raw: string | undefined): void {
  const title = usableTitle(raw)
  if (title) waiting.set(fileId, title)
}

/** Everything noted since the last call. */
export function takeDocumentTitles(): Record<string, string> {
  const titles = Object.fromEntries(waiting)
  waiting.clear()
  return titles
}
