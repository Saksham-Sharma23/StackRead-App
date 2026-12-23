import { useEffect, useRef, useState } from 'react'

import type { FileEntry } from '../types'
import { fileUri } from '../storage/paths'
import { useSearch } from '../store/search'
import { noteError } from '../ui/crashLog'
import { usePageNav } from '../store/pageNav'
import { extractText, isAvailable, pageText, search } from '../../modules/pdf-text/src'
import { getPdfPassword } from '../store/pdfPasswords'
import type { SearchHit } from '../search/types'
import type { SearchHold } from './searchHold'

/**
 * Drives find-in-document for the PDF renderer.
 *
 * ## Why this is a hook rather than viewer code
 *
 * The WebView owns a DOM, so its search lives inside the viewer: it finds the
 * matches, paints them, and navigates between them without the native side ever
 * holding a list. A PDF has no DOM. The matches come back from pdfium as data,
 * so *something on the JS side* has to hold them and decide which one is
 * current — which is this.
 *
 * The two halves therefore look different, and deliberately converge on the
 * same two things: the shared hit shape from `search/types.ts`, and the same
 * `useSearch` store the viewer reports into. From the search bar's point of
 * view there is one feature.
 *
 * ## Why navigation is "jump to the page"
 *
 * pdfium gives per-match rectangles in page coordinates, and drawing them would
 * mean an overlay tracking the PDF view's own scroll, zoom and page geometry —
 * a second coordinate system to keep in sync with a native view that owns its
 * layout. The rects are carried on the hits regardless, so that overlay can be
 * built later without changing anything here; for now stepping through matches
 * moves the reader to the right page, which is the part that makes search
 * useful at all.
 */
/** The matches on show and which one is current, for drawing them (AUDIT5). */
export interface PdfMatches {
  hits: readonly SearchHit[]
  /** Index into `hits`; -1 when there are none. */
  current: number
}

/** The first hit at or after a page, or the first of all: never one far behind. */
export function firstHitFrom(hits: readonly SearchHit[], page: number): number {
  const at = hits.findIndex((hit) => (hit.page ?? 0) >= page)
  return Math.max(0, at)
}

/**
 * Whether a PDF has any text at all. A scan is pictures of pages: every search of
 * it finds nothing, and "none" alone says the word is not there when nobody
 * looked. Page 1 answers for nearly every document that has text.
 */
export async function pdfHasText(uri: string, password?: string): Promise<boolean> {
  if ((await pageText(uri, 1, password)).trim() !== '') return true
  return (await extractText(uri, password)).text.trim() !== ''
}

const NO_MATCHES: PdfMatches = { hits: [], current: -1 }

export function usePdfSearch(
  file: FileEntry,
  active: boolean,
  /** Set while the page is where Find put it, so that place is not saved. */
  hold: { current: SearchHold | null },
): PdfMatches {
  const request = useSearch((s) => s.request[file.id])
  const step = useSearch((s) => s.step[file.id])

  /** Hits for the query currently displayed, held here rather than in the store. */
  const hits = useRef<SearchHit[]>([])
  const index = useRef(0)
  /**
   * The query those hits are for.
   *
   * Kept beside them because a status report has to name its query — the store
   * uses it to tell a fresh result from a stale one — and reading it back out
   * of the store at report time would be circular.
   */
  const activeQuery = useRef('')
  const truncated = useRef(false)
  /** Whether this file has text to search, once a search that found nothing has asked. */
  const hasText = useRef<boolean | null>(null)
  /** The page being read when the search began, and whether a match has left it. */
  const start = useRef(1)
  const away = useRef(false)

  /** Moves the page for Find, not for the reader. */
  const goTo = useRef((page: number) => {
    if (hold.current) hold.current.landed = null
    usePageNav.getState().requestJump(file.id, page)
  }).current

  /*
   * Guards against a slow search landing after the query moved on.
   *
   * A search runs over the whole document, so on a long PDF it can easily
   * outlive the query that started it — the reader types another character, or
   * closes the bar. Without this the stale result would overwrite the current
   * one and the count would flicker backwards.
   */
  const generation = useRef(0)

  /*
   * What the page draws (AUDIT5: highlighted matches). State, unlike the refs
   * above, because the highlights are rendered: they change only when a search
   * lands, is cleared or steps, so this re-renders the renderer that often and
   * no more.
   */
  const [matches, setMatches] = useState<PdfMatches>(NO_MATCHES)

  useEffect(() => {
    if (!active || !request) return

    const mine = ++generation.current
    const query = request.query

    if (!query) {
      hits.current = []
      index.current = 0
      activeQuery.current = ''
      setMatches(NO_MATCHES)
      if (request.closed && hold.current) {
        // Until they move from here, if a match brought them here.
        if (away.current) hold.current.open = false
        else hold.current = null
      }
      useSearch.getState().report(file.id, { query: '', total: 0, current: 0, away: !request.closed && away.current })
      return
    }

    /*
     * The first letters typed: this is where they are reading. A search begun
     * again before they moved from the last one's match still belongs to the
     * place that one was begun from.
     */
    if (!hold.current) {
      start.current = usePageNav.getState().byFile[file.id]?.current ?? 1
      away.current = false
      hold.current = { open: true, landed: null }
    } else {
      hold.current.open = true
    }

    if (!isAvailable()) {
      // The dev client predates the native module, or this is iOS. Said rather
      // than left silent, or the bar would appear to still be working.
      useSearch.getState().report(file.id, { query, total: 0, current: 0, failed: true })
      return
    }

    // A long document takes seconds, which looked the same as finding nothing.
    useSearch.getState().report(file.id, { query, total: 0, current: 0, pending: true, away: away.current })

    let cancelled = false

    void (async () => {
      try {
        // A protected PDF is searched with the password that opened it (AUDIT5 A16).
        const result = await search(fileUri(file.storedName), file.id, { text: query }, getPdfPassword(file.id))
        if (cancelled || mine !== generation.current) return
        if (result.hits.length > 0) hasText.current = true
        else if (hasText.current === null) {
          const found = await pdfHasText(fileUri(file.storedName), getPdfPassword(file.id)).catch(() => true)
          if (cancelled || mine !== generation.current) return
          hasText.current = found
        }

        // From where they were, not from page 1 (AUDIT7 R6).
        const at = firstHitFrom(result.hits, start.current)
        hits.current = result.hits
        index.current = at
        activeQuery.current = query
        truncated.current = result.truncated
        setMatches(result.hits.length ? { hits: result.hits, current: at } : NO_MATCHES)

        const page = result.hits[at]?.page
        if (page) {
          away.current = true
          goTo(page)
        }

        useSearch.getState().report(file.id, {
          query,
          total: result.hits.length,
          current: result.hits.length ? at + 1 : 0,
          truncated: result.truncated,
          away: away.current,
          textless: hasText.current === false,
        })
      } catch (e) {
        /*
         * Said as what it is (AUDIT7 R10). It used to be reported as no matches,
         * on the thought that a scan with no text ends here; it does not, it is
         * searched and has none. This is a document that could not be read, and
         * "none" told the reader their word was not in it.
         */
        noteError(e, 'search:pdf')
        if (!cancelled && mine === generation.current) {
          hits.current = []
          setMatches(NO_MATCHES)
          useSearch.getState().report(file.id, { query, total: 0, current: 0, failed: true, away: away.current })
        }
      }
    })()

    return () => {
      cancelled = true
    }
  }, [active, request, file.id, file.storedName, hold, goTo])

  /*
   * Next, previous, and back to where the reader was. Each once: this effect also
   * runs when the file becomes the one on screen again, and the last press of an
   * arrow must not count twice.
   */
  const taken = useRef(step)
  useEffect(() => {
    if (!active || !step || step === taken.current) return
    taken.current = step

    const count = hits.current.length
    if (step.delta === 0) {
      away.current = false
      goTo(start.current)
      useSearch.getState().report(file.id, {
        query: activeQuery.current,
        total: count,
        current: count ? index.current + 1 : 0,
        truncated: truncated.current,
      })
      return
    }
    if (!count) return

    // Wraps in both directions, as the viewer's does.
    const next = ((index.current + step.delta) % count + count) % count
    index.current = next

    const hit = hits.current[next]
    away.current = true
    if (hit?.page) goTo(hit.page)
    setMatches({ hits: hits.current, current: next })

    useSearch.getState().report(file.id, {
      query: activeQuery.current,
      total: count,
      current: next + 1,
      truncated: truncated.current,
      away: true,
    })
  }, [active, step, file.id, goTo])

  // A closed search bar clears its highlights with its count.
  const open = useSearch((s) => s.open)
  useEffect(() => {
    if (!open) setMatches(NO_MATCHES)
  }, [open])

  return matches
}
