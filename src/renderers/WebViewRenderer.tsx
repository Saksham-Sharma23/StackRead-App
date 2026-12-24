import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { noteError } from '../ui/crashLog'
import { StyleSheet, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { WebView, type WebViewMessageEvent } from 'react-native-webview'

import { getScroll, setScroll, setProgress, getAnchor, setAnchor } from '../store/scroll'
import { usePageNav } from '../store/pageNav'
import { useSearch } from '../store/search'
import { useReaderSettings, type ReaderSettings } from '../store/readerSettings'
import { useLook, useTheme, type Theme } from '../ui/theme'
import { READER_TOP_H } from '../looks/skin'
import { useAppearance } from '../store/appearance'
import { useReaderTap } from '../store/readerTap'
import { pageColors, pageParts, readingFontFamily } from '../looks/readingFonts'
import { loadReadingFontCss } from '../looks/readingFontLoader'
import { LoadingCover } from '../components/LoadingCover'
import { buildViewerHtml, isDarkColor, type ViewerTheme } from './webview/viewerHtml'
import type { Prepared, PreparedImage } from './webview/prepare'
import { prepareAndCache } from './webview/prepareOnce'
import { strToU8 } from 'fflate'

import { toBase64OffThread } from './webview/offload'
import { createPictureFetcher } from './webview/pictureFetcher'
import { getPrepared, replacePrepared, setPrepared } from './webview/prepareCache'
import { readPrepared, readPreparedAsync, writePrepared } from './webview/diskCache'
import { LIBRARY_DIR } from '../storage/paths'
import { File } from 'expo-file-system'
import { PERF, now, perf } from '../ui/perf'
import type { ReaderBars, RendererProps } from './types'
import { offerExternalLink } from './externalLink'
import { ErrorView } from '../components/ErrorView'
import { PdfPasswordPrompt } from '../components/PdfPasswordPrompt'
import { setFilePassword } from '../store/pdfPasswords'
import { parseViewerMessage } from './webview/viewerMessage'

/**
 * Host for every format the desktop app rendered as HTML: EPUB, HTML, Markdown
 * and plain text.
 *
 * One WebView serves all of them — the format only decides how content is
 * prepared before it is pushed in. That is what makes the remaining formats
 * (DOCX, spreadsheets, CBZ) additive rather than another native integration
 * each: they become new preparation functions feeding the same host.
 *
 * The WebView loads bundled HTML and is denied navigation entirely, so file
 * content can never reach the network.
 */

type Payload = {
  format: string
  content: string
  /** WHATWG label when `content` is base64 bytes for the viewer to decode. */
  encoding?: string
  /** Plain text in a monospace face. */
  mono?: boolean
  /** The document's own stylesheet, installed by the viewer beside the content. */
  css?: string
  mode: string
  /** Content-derived page count; the viewer never computes this from layout. */
  totalPages: number
  scroll: number
  /**
   * Reading position as a character offset, preferred over `scroll`.
   *
   * Both travel: the anchor is accurate across a rotation or font change, and
   * the pixel offset is the fallback for a document with no usable text nodes.
   */
  anchor: number
  settings: ReturnType<typeof viewerSettings>
  /**
   * True when more content follows this payload.
   *
   * The viewer needs to know, because it changes what an unreachable scroll
   * target means: with everything delivered it means layout has not settled and
   * is worth retrying for a few frames, but mid-stream it means the content is
   * simply not here yet and must be parked until it arrives.
   */
  streaming?: boolean
  /** The page asks for its pictures as the reader nears them (`Prepared.fetchImages`). */
  lazyPictures?: boolean
}

/**
 * The subset of reader settings the viewer needs, with the page's colours.
 * The reading fonts are the same in every look; Classic's pages are its own
 * (`pageColors`).
 */
function viewerSettings(s: ReaderSettings, theme: Theme, classic: boolean, fontFamily: string, room: ReaderBars) {
  const p = pageColors(s.theme, classic, theme)
  return {
    fontSize: s.fontSize,
    lineHeight: s.lineHeight,
    margin: s.margin,
    paper: p.page,
    ink: p.ink,
    fontFamily,
    link: p.link,
    code: p.code,
    top: room.top,
    bottom: room.bottom,
  }
}

/**
 * Room left under the end of a document: the bottom bar's own line, so the last
 * words can be read above it. Not the whole stack of the group's dots and the
 * next file's name, which would end every document in an empty third of a screen.
 */
const END_ROOM = 80
/** Between the top bar and the first line. */
const START_GAP = 10

function sameViewerTheme(a: ViewerTheme, b: ViewerTheme): boolean {
  return (Object.keys(a) as (keyof ViewerTheme)[]).every((k) => a[k] === b[k])
}

/**
 * Reads a prepared document from disk and promotes it into the memory cache.
 *
 * Promoting matters: without it a file swiped away from and back to would hit
 * the disk every time, and the pinned window — which exists to make exactly
 * that free — would never hold it. One read, then it behaves like any other
 * warm entry.
 *
 * Returns undefined rather than null so it composes with `getPrepared` under
 * `??`, whose miss value is undefined.
 */
function readPreparedFromDisk(fileId: string, storedName: string): Prepared | undefined {
  const hit = readPrepared(fileId, new File(LIBRARY_DIR, storedName))
  if (!hit) return undefined
  setPrepared(fileId, hit)
  return hit
}

/**
 * The part of a prepared document the viewer reads, and nothing else.
 *
 * The payload used to be `{ ...prepared, … }`, which sent every field
 * through `JSON.stringify`. A comic's or archive listing's `images` carry their
 * bytes as `Uint8Array`, which JSON writes as an object with one key per byte,
 * so a 12 MB comic became a payload string of well over 100 MB. A finished
 * EPUB's `rest`, which is most of the book, also travelled with the first paint
 * and then again batch by batch. Both arrive through their own channels; the
 * page only ever reads the fields below ([AUDIT5 A1](../../AUDIT5.md)).
 */
function viewerFields(
  p: Prepared,
): Pick<Payload, 'format' | 'content' | 'encoding' | 'mono' | 'css' | 'mode' | 'totalPages' | 'lazyPictures'> {
  return {
    format: p.format,
    content: p.content,
    encoding: p.encoding,
    mono: p.mono,
    css: p.css,
    mode: p.mode,
    totalPages: p.totalPages,
    lazyPictures: p.fetchImages !== undefined,
  }
}

/**
 * Whether more of the document's text follows the first paint.
 *
 * A pending `loadRest` counts: an EPUB's first open carries its rest as a
 * thunk, not as batches. The viewer parks a saved place it cannot reach yet
 * only when this says more is coming.
 */
function hasMoreText(p: Prepared): boolean {
  return Boolean(p.rest?.length) || p.loadRest != null
}

/**
 * The prepared document for a file, from memory or disk, or undefined.
 *
 * Extracted because this exact expression appeared twice — in the lazy `payload`
 * initialiser and again in the `active` effect — and the two had drifted in what
 * they did with the result. One function means a future change to the lookup
 * order cannot be applied to only one of them.
 *
 * Both callers need it synchronously: the initialiser so a warm file paints on
 * frame one rather than flashing a spinner, and the effect so a cache hit does
 * not yield to the event loop before rendering.
 */
function readCached(fileId: string, storedName: string): Prepared | undefined {
  return getPrepared(fileId) ?? readPreparedFromDisk(fileId, storedName)
}

/**
 * The navigation guard, at module scope.
 *
 * A constant rather than an inline arrow: it closes over nothing, so there is
 * no reason for it to have a new identity on every render — and it is handed to
 * a native view, where a changed prop is a real update rather than a cheap
 * comparison. The security posture is unchanged; only the identity is.
 */
/**
 * How many times a dead WebView renderer is replaced before giving up.
 *
 * One. The renderer process is killed mostly under memory pressure, and one
 * fresh start usually succeeds. A second death in the same renderer means the
 * document itself is what exhausts it, and restarting again would loop.
 */
const MAX_RENDERER_RESTARTS = 1

/**
 * How long a page must have worked since the last death for the next one not to
 * count as the second (AUDIT7 R11). The count used to last as long as the book
 * was open, so an evening's reading with two unrelated deaths hours apart ended
 * on the error screen. A document that is itself the cause dies again at once.
 */
const RESTART_FORGIVEN_MS = 60_000

function allowOnlyBundledContent(req: { url: string }): boolean {
  return req.url === 'about:blank' || req.url.startsWith('data:')
}

export function WebViewRenderer({ file, active, fullscreen, bars, onScaleChange }: RendererProps) {
  const theme = useTheme()
  const classic = useLook() === 'classic'
  const insets = useSafeAreaInsets()

  const webRef = useRef<WebView>(null)
  /*
   * Seeded from the cache during the very first render, not in an effect.
   *
   * Effects run after the first paint, so reading the cache there guarantees
   * one frame with `payload` null — a spinner flash on every swipe to an
   * already-prepared neighbour, which is precisely what the pinned window
   * exists to eliminate. A lazy initialiser runs before that frame, so a warm
   * file paints its content immediately and never shows a loading state at all.
   */
  // Read before the payload initialiser below, which uses them during the
  // first render — a later declaration would be a temporal dead zone error.
  const fontSize = useReaderSettings((s) => s.fontSize)
  const lineHeight = useReaderSettings((s) => s.lineHeight)
  const margin = useReaderSettings((s) => s.margin)
  const readerTheme = useReaderSettings((s) => s.theme)
  // Two numbers, not an object: the settings below are sent again whenever they change.
  const roomTop = (bars?.top ?? insets.top + READER_TOP_H) + START_GAP
  const roomBottom = insets.bottom + END_ROOM

  /*
   * The reading font (TASKS3 L5).
   *
   * `fontCss` is the loaded @font-face block: null until known, '' for "none".
   * The family is only named in the settings once its faces have arrived, so
   * a document never re-flows twice — once into a fallback, then into the font.
   */
  const readingFont = useAppearance((s) => s.readingFont)
  const [fontCss, setFontCss] = useState<string | null>(readingFont === 'default' ? '' : null)
  useEffect(() => {
    if (readingFont === 'default') {
      setFontCss('')
      return
    }
    let live = true
    void loadReadingFontCss(readingFont).then((css) => {
      if (live) setFontCss(css ?? '')
    })
    return () => {
      live = false
    }
  }, [readingFont])
  const lookFont = fontCss ? readingFontFamily(readingFont) : ''

  /**
   * The cache hit this mount started from, if there was one.
   *
   * Read once into a ref rather than twice: the `payload` initialiser needs it,
   * and so do the delivery refs below, which are declared after it and cannot
   * be written from inside a `useState` initialiser.
   *
   * `useRef` with a lazy-ish guard rather than `useState`, because nothing
   * renders from this and it must be available during the very first render.
   */
  const warmRef = useRef<{ done: boolean; hit: Prepared | undefined }>({
    done: false,
    hit: undefined,
  })
  if (!warmRef.current.done) {
    // Memory first, then disk. Both are synchronous, which is what lets a warm
    // file paint its content on the very first frame instead of showing a
    // spinner for one frame and then replacing it.
    warmRef.current = { done: true, hit: readCached(file.id, file.storedName) }
  }

  const [payload, setPayload] = useState<Payload | null>(() => {
    const cached = warmRef.current.hit
    if (!cached) return null
    return {
      ...viewerFields(cached),
      scroll: getScroll(file.id),
      anchor: getAnchor(file.id),
      settings: viewerSettings({ fontSize, lineHeight, margin, theme: readerTheme }, theme, classic, lookFont, {
        top: roomTop,
        bottom: roomBottom,
      }),
      // The same rule as `apply()` below. Left out, the viewer took the first
      // sections of a cached book for the whole of it, and gave up on a saved
      // place further in instead of waiting for it (AUDIT7 R1).
      streaming: hasMoreText(cached),
    }
  })
  /**
   * The payload embedded in the document, if this mount started warm.
   *
   * Captured at mount — it names the object that went into the HTML, so the push
   * effect below can compare against it by identity and skip a redundant
   * re-render of a document the viewer already has. Dropped, never replaced, when
   * the page has to be started again (`startAgain`): it holds the reading place
   * from when the file was opened.
   *
   * Only a warm mount inlines. A cold one still gets an empty shell and the
   * message path, deliberately: the WebView can be constructing itself while
   * `prepareFile` runs, and rebuilding `source` when the parse lands would
   * throw that overlap away and reload the whole page.
   */
  const [inlinedPayload, setInlinedPayload] = useState(payload)

  /**
   * Whether this renderer is the one on screen, readable from a callback.
   *
   * A ref rather than a dependency: `handleMessage` is handed to a native view,
   * so a new identity is a real prop update on a component that is rendering a
   * document — and `active` flips on every page turn. Assigned during render so
   * a message arriving in the same frame as a swipe sees the current value.
   */
  const activeRef = useRef(active)
  activeRef.current = active

  const [error, setError] = useState<string | null>(null)

  /*
   * Bumped by the error screen's "Try again" (AUDIT5 D6). It is a dependency of
   * the preparation effect, so the open runs again from the start, in a fresh
   * WebView with its restart count cleared.
   */
  const [retry, setRetry] = useState(0)
  /** A protected Word or Excel file waiting for its password (AUDIT5). */
  const [locked, setLocked] = useState<'open' | 'ask' | 'wrong'>('open')

  /**
   * Replaces the page with a fresh one, which must boot before anything is pushed
   * to it (AUDIT6 A4). Left true from the old one, a payload that was ready first
   * was posted to a page not yet listening, and its `boot` then changed nothing.
   *
   * The fresh page gets the document by message, at the place saved now. Its HTML
   * could carry the document as it did at mount, but that copy also carries the
   * place from then, so a page that died after an hour's reading went back to
   * where the hour began (AUDIT7 R11).
   */
  const startAgain = useCallback(() => {
    viewerCurrentRef.current = false
    inlineUntouchedRef.current = false
    setBooted(false)
    setRendered(false)
    setInlinedPayload(null)
    const source = sourceRef.current
    setPayload(
      (p) =>
        p && {
          ...p,
          scroll: getScroll(file.id),
          anchor: getAnchor(file.id),
          settings: settingsRef.current,
          streaming: source ? hasMoreText(source) : p.streaming,
        },
    )
    setWebKey((k) => k + 1)
  }, [file.id])

  const retryOpen = useCallback(() => {
    rendererDeaths.current = 0
    startAgain()
    setError(null)
    setRetry((n) => n + 1)
  }, [startAgain])

  /*
   * Readiness is two distinct states, not one.
   *
   * `booted` means the viewer script is running and can receive a message — it
   * is what gates pushing content in. `rendered` means that content is actually
   * in the DOM and measured, which is what `settings`, `seek` and `seekHref`
   * need: a seek posted before the document exists finds nothing to scroll to
   * and is silently dropped. Collapsing the two is what made a TOC jump or a
   * font change issued immediately after opening a file do nothing at all.
   */
  const [booted, setBooted] = useState(false)
  const [rendered, setRendered] = useState(false)

  /**
   * The viewer's own lifecycle, for the `[perf] viewer` line.
   *
   * A ref rather than state because nothing renders from it and it is written
   * on three messages plus every payload push — as state that would be four
   * extra renders per document, on the component this series is trying to make
   * cheaper.
   *
   * `pushedAt` is the clock all three segments are measured from: it is the
   * moment content exists to be shown, which is what makes `boot` the WebView's
   * own construction cost rather than a number that includes the parse.
   */
  const viewerTrace = useRef({ pushedAt: 0, boot: 0, ready: 0, batches: 0, images: 0 })

  const report = usePageNav((s) => s.report)
  const forget = usePageNav((s) => s.forget)
  const setToc = usePageNav((s) => s.setToc)
  const jump = usePageNav((s) => s.jump[file.id])
  const hrefJump = usePageNav((s) => s.hrefJump[file.id])
  const searchRequest = useSearch((s) => s.request[file.id])
  const searchStep = useSearch((s) => s.step[file.id])


  const settings = useMemo(
    () =>
      viewerSettings({ fontSize, lineHeight, margin, theme: readerTheme }, theme, classic, lookFont, {
        top: roomTop,
        bottom: roomBottom,
      }),
    [fontSize, lineHeight, margin, readerTheme, theme, classic, lookFont, roomTop, roomBottom],
  )

  /*
   * The page's own colours, all of them: see `pageParts`. Behind the WebView and
   * under the loading cover too, so a light page does not open out of a black one.
   */
  const pageTheme: ViewerTheme = useMemo(() => pageParts(readerTheme, classic, theme), [readerTheme, classic, theme])
  const coverTheme = useMemo(
    () => ({ ...theme, ...pageTheme, dark: isDarkColor(pageTheme.bg) }),
    [theme, pageTheme],
  )
  const webViewStyle = useMemo(() => ({ backgroundColor: pageTheme.bg }), [pageTheme.bg])

  const initialScroll = useRef(getScroll(file.id)).current

  /*
   * The page is built from the theme this renderer mounted with, and never
   * rebuilt for a theme change (AUDIT6 A1).
   *
   * A new `html` is a new `source`, which reloads the WebView. The fresh page
   * then said `boot` and `ready` to a component whose `booted` and `rendered`
   * were already true, so nothing re-ran: the document was never sent again
   * and the page came back blank, or as its first chapters only. Switching the
   * phone to dark mode, or changing look from the reader's ⋯ menu, did it.
   * Later themes travel as a `theme` message instead (the effect below).
   */
  const mountTheme = useRef(pageTheme).current
  const html = useMemo(
    () =>
      buildViewerHtml(
        mountTheme,
        initialScroll,
        // Not a dependency: PERF is a module-level constant, so it cannot
        // change for the life of the process.
        PERF,
        /*
         * `?? undefined`, so the call says what it means.
         *
         * A cold mount holds `null` here, and "no cache hit" and "nothing to
         * inline" are the same statement — but only one of them was expressible
         * to a builder that tested for absence. Normalising at the call site
         * makes the intent local rather than something the reader has to
         * reconstruct from the guard at the other end.
         */
        inlinedPayload ?? undefined,
      ),
    [mountTheme, initialScroll, inlinedPayload],
  )

  /*
   * A theme or page colour change restyles the page in place: its colours are
   * CSS variables (`applyTheme` in viewer.js). Sent once the page has booted, and only for a
   * theme other than the one the page was built with.
   */
  const sentTheme = useRef(mountTheme)
  useEffect(() => {
    // A fresh WebView (a restart or a retry) is built from `html`, so it starts
    // in the mount theme again.
    if (!booted) {
      sentTheme.current = mountTheme
      return
    }
    if (!webRef.current || sameViewerTheme(sentTheme.current, pageTheme)) return
    webRef.current.postMessage(JSON.stringify({ type: 'theme', theme: pageTheme }))
    sentTheme.current = pageTheme
  }, [booted, pageTheme])

  /*
   * What the reader's bars cover now. The page is never resized for them: it
   * was, by the height of the status bar, so every tap that showed the bars
   * pushed the text down under the reader's eyes, and each resize laid a long
   * book out again. A page that has just started has 0 for all of them. The side
   * is the phone's own buttons, which are there when it is turned.
   */
  const barTop = fullscreen ? 0 : (bars?.top ?? 0)
  const barBottom = fullscreen ? 0 : (bars?.bottom ?? 0)
  const barSide = fullscreen ? 0 : insets.right
  useEffect(() => {
    if (!booted || !webRef.current) return
    webRef.current.postMessage(JSON.stringify({ type: 'bars', top: barTop, bottom: barBottom, side: barSide }))
  }, [booted, barTop, barBottom, barSide])

  /*
   * Latest settings without making them a load dependency.
   *
   * Declared above the effect that reads it, not below. The read below happens
   * inside an async closure, so a later declaration type-checks and works by
   * accident of effect ordering — but it is a temporal dead zone reference, and
   * it would throw `Cannot access 'settingsRef' before initialization` the day
   * that effect becomes a layout effect or runs any earlier.
   */
  const settingsRef = useRef(settings)
  settingsRef.current = settings

  /**
   * Content batches still to be delivered to the viewer.
   *
   * A ref, not state: these are written once when preparation finishes and
   * drained once by the effect below, and nothing renders them — as state they
   * would cost a re-render per batch for no visible change.
   */
  const restRef = useRef<string[]>([])

  /**
   * Images awaiting delivery to the viewer, drained after `ready`.
   *
   * A ref for the same reason as `restRef`: written once when preparation
   * finishes, drained once, and never rendered.
   */
  const imagesRef = useRef<PreparedImage[]>([])

  /**
   * Phase 2 of an EPUB, still to be run.
   *
   * Held rather than called, and drained once by the streaming effect below —
   * which is the point of R4-1: assembling the rest of the book happens after
   * the first paint is on screen, not before the caller sees anything.
   */
  const loadRestRef = useRef<Prepared['loadRest'] | null>(null)

  /**
   * A TIFF's page stream, still to be opened: pages are drawn one at a time as
   * they are delivered, so they are never all in memory at once.
   */
  const streamImagesRef = useRef<Prepared['streamImages'] | null>(null)

  /*
   * Seed both refs from a warm-cache mount, matching what `apply()` does.
   *
   * The lazy `payload` initialiser above seeds the *content* from cache so a
   * warm file paints on frame one. Without this, a renderer mounted
   * **inactive** from a warm cache (neighbour mounting) takes the initialiser
   * path and never the `active` effect, and would show a book's first screens
   * with no deferred chapters or images queued.
   *
   * Guarded on the same one-shot flag, so a re-render cannot re-seed refs the
   * delivery effects have already drained — that would append the book twice.
   *
   * **`setToc` is deliberately not called here.** It is a store write, and a
   * render-phase initialiser must not write to another component's store; it
   * stays in the effect, which is the only place it can legally run. That is
   * why this seeds refs only and does not try to be a complete `apply()`.
   */
  const seededRef = useRef(false)
  if (!seededRef.current) {
    seededRef.current = true
    const warm = warmRef.current.hit
    if (warm) {
      restRef.current = warm.rest ?? []
      imagesRef.current = warm.images ?? []
      loadRestRef.current = warm.loadRest ?? null
      streamImagesRef.current = warm.streamImages ?? null
    }
  }

  /**
   * The cached document this renderer's content came from, by identity.
   *
   * Held so that when phase 2 finishes, the cache entry can be replaced with the
   * whole book (`replacePrepared`) — but only if it is still this exact object.
   * Updated in `apply()` alongside the delivery refs.
   */
  const sourceRef = useRef<Prepared | undefined>(warmRef.current.hit)

  /**
   * Whether the viewer has rendered the payload most recently applied.
   *
   * `rendered` cannot answer this on its own. When a neighbour becomes active,
   * `apply()` re-seeds the delivery refs and pushes a fresh payload in the same
   * effect flush in which the drain effects below re-run — with `rendered`
   * still true from the old document. Draining then would inject batches the
   * incoming payload is about to replace, and the drain refs are cleared up
   * front, so the book would come back truncated. A ref is updated
   * synchronously by `apply()`, which runs first; state is not.
   */
  const viewerCurrentRef = useRef(false)

  /**
   * True while the viewer holds exactly the inlined island and nothing has been
   * drained into it or pushed over it.
   *
   * `apply()` uses it to avoid re-pushing the same cached document. It always
   * built a new payload object, so a warm mount rendered its island, began
   * draining batches into it, and then had the whole DOM replaced by the
   * identical re-push — losing the batches, since the drain refs are cleared
   * when draining starts. With finished EPUBs now cached with their `rest`
   * (`replacePrepared`), that would have truncated every reopened book.
   */
  const inlineUntouchedRef = useRef(inlinedPayload !== null)

  /*
   * Preparation lives in `webview/prepare`, so every format converges on one
   * code path and adding a format never touches this component.
   *
   * Gated on `active`, and that gate is load-bearing rather than an
   * optimization. Parsing an EPUB means unzipping it, assembling every chapter
   * and base64-encoding its images — hundreds of megabytes for a large book.
   * Doing that for a file the user is not looking at is what made the reader
   * hang when an EPUB was merely *near* the current file. `cancelled` does not
   * help: it discards the result after the work is already done.
   */
  useEffect(() => {
    if (!active) return

    let cancelled = false

    // Settings are read once, not tracked, so changing the font re-styles via a
    // `settings` message instead of re-parsing the file.
    const apply = (prepared: Prepared) => {
      // Deferred batches ride a ref rather than state: they are consumed once by
      // the streaming effect below and never rendered, so putting them in state
      // would re-render the component for data nothing displays.
      restRef.current = prepared.rest ?? []
      imagesRef.current = prepared.images ?? []
      loadRestRef.current = prepared.loadRest ?? null
      streamImagesRef.current = prepared.streamImages ?? null
      sourceRef.current = prepared
      /*
       * Counts captured here, not read at report time.
       *
       * Both refs above are cleared the moment their drain effect starts, which
       * is well before `complete` arrives — so reading them in the reporter
       * would print zeroes for every document that actually streamed.
       */
      viewerTrace.current.batches = restRef.current.length
      viewerTrace.current.images = imagesRef.current.length
      viewerTrace.current.pushedAt = now()

      // The viewer already has this exact document as its island and nothing
      // has touched it: the refs above are all it needs. No re-push, so the
      // drains run against the DOM that will stay.
      if (inlineUntouchedRef.current && prepared === warmRef.current.hit) {
        setToc(file.id, prepared.toc ?? [])
        return
      }
      inlineUntouchedRef.current = false

      // A new payload is about to replace whatever the viewer shows; nothing
      // may be drained into it until the viewer says `ready` for this one.
      viewerCurrentRef.current = false
      /*
       * Clear any error the viewer reported before this content arrived.
       *
       * `setError` is otherwise a one-way latch: it short-circuits the whole
       * render and unmounts the WebView, so a document that prepared perfectly
       * well had nowhere to be delivered and the open was lost permanently.
       * That is what turned a boot-time viewer fault into "reopen the file and
       * it works" rather than a recoverable blip.
       *
       * This cannot loop. A genuinely unrenderable document re-posts `error`
       * from the viewer, but `payload` does not change again, so `apply` does
       * not run a second time and the error stands.
       */
      setError(null)
      setPayload({
        ...viewerFields(prepared),
        /*
         * The place as saved now, not as it was at mount. This also runs when
         * the reader swipes back to a book that stayed mounted beside the one
         * they went to: the page is built again, and the place from when it was
         * first opened threw away everything read since (AUDIT7 R1).
         */
        scroll: getScroll(file.id),
        anchor: getAnchor(file.id),
        settings: settingsRef.current,
        streaming: hasMoreText(prepared),
      })
      setToc(file.id, prepared.toc ?? [])
    }

    /*
     * Synchronous cache hit, deliberately not awaited.
     *
     * Going through the async path even for a hit would yield to the event loop
     * and render one frame with `payload` still null — a spinner flash on every
     * swipe back to a book already in memory, which is the exact jank this
     * cache exists to remove.
     */
    const cached = readCached(file.id, file.storedName)
    if (cached) {
      apply(cached)
      return
    }

    void (async () => {
      try {
        /*
         * A disk entry too large to read during the first render
         * (`SYNC_READ_MAX_BYTES`) is still worth reading — it saves a full
         * re-parse — just not synchronously ([AUDIT4 E3](../../docs/history/AUDIT4.md)).
         * The loading cover is up while it reads.
         */
        const fromDisk = await readPreparedAsync(file.id, new File(LIBRARY_DIR, file.storedName))
        if (fromDisk) {
          setPrepared(file.id, fromDisk)
          if (!cancelled) apply(fromDisk)
          return
        }

        /*
         * Joins a prefetch already parsing this file rather than starting a
         * second parse beside it, and caches the result — in memory and on
         * disk — before returning (`prepareOnce.ts`).
         *
         * Cached *before* the cancellation check, on purpose: if the user
         * swiped away mid-parse this renderer must not call setState, but the
         * parse already cost the same seconds either way, and swiping
         * away-and-back during a slow load should still be a cache hit.
         */
        const prepared = await prepareAndCache(file, 'user')
        if (cancelled) return
        apply(prepared)
      } catch (err) {
        /*
         * A protected Word or Excel file asks for its password instead of
         * failing (AUDIT5). Caught by `code`, the way prepare.ts marks it.
         */
        const code = (err as { code?: unknown }).code
        if (code === 'password-required' || code === 'password-wrong') {
          if (!cancelled) setLocked(code === 'password-wrong' ? 'wrong' : 'ask')
          return
        }
        // A file that will not open is kept for a problem report (AUDIT5).
        noteError(err, `open:${file.format}`)
        if (!cancelled) setError(err instanceof Error ? err.message : String(err))
      }
    })()

    return () => {
      cancelled = true
    }
    // Deliberately not depending on `settings`: a font change must not reload
    // the document.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file, active, setToc, retry])

  useEffect(() => () => forget(file.id), [file.id, forget])

  // Search state is per-file too, and a stale match count outliving its
  // renderer would show the previous document's results.
  useEffect(() => () => useSearch.getState().forget(file.id), [file.id])

  /*
   * Deliver the rest of a progressively-loaded document.
   *
   * Starts only once the viewer reports `rendered`, so the first screens are on
   * screen and interactive before any of this runs — that is the entire point:
   * a long EPUB opens in a moment and grows behind the reader instead of
   * holding a spinner for the whole assembly.
   *
   * Batches go out one at a time, each deferred to the next macrotask. Posting
   * them in a loop would hand the WebView several megabytes in one turn and
   * block its main thread through every append, which would trade a spinner at
   * the start for a freeze in the middle — strictly worse, because by then the
   * reader is already reading.
   *
   * `cancelled` matters here: swiping away mid-stream unmounts this renderer,
   * and posting into a dead WebView throws.
   */
  useEffect(() => {
    /*
     * Only the active renderer drains ([AUDIT4 A5](../../docs/history/AUDIT4.md)).
     *
     * A warm neighbour renders its island and reports `ready` like any other
     * renderer, and this used to assemble the rest of its book and stream every
     * image into it while nobody was looking — three books at once, the exact
     * failure mounting neighbours was claimed to be safe from. Its refs stay
     * seeded and drain when it becomes active.
     *
     * `viewerCurrentRef` keeps a drain from starting against a document that
     * `apply()` is about to replace — see its declaration.
     */
    if (!rendered || !active || !viewerCurrentRef.current) return
    if (!restRef.current.length && !loadRestRef.current) return

    // From here the viewer's DOM is more than the inlined island.
    inlineUntouchedRef.current = false

    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | null = null

    // The cache entry this content came from, to be finished once phase 2 is.
    const source = sourceRef.current

    const queue = restRef.current
    // Cleared up front so a re-render cannot start a second drain over the same
    // batches and append the book twice.
    restRef.current = []

    /*
     * Phase 2 runs **here**, not during preparation.
     *
     * `loadRest` decompresses and assembles the rest of the book. Calling it at
     * this point rather than inside `prepareFile` is the whole of R4-1: the
     * first paint is already on screen and interactive, so the reader is
     * looking at page one while the remainder is built behind them, instead of
     * waiting for the entire book before seeing anything
     * ([AUDIT2 §1.3](../../docs/history/AUDIT2.md)).
     *
     * Taken from the ref and cleared before awaiting, so a re-render cannot
     * start a second assembly over the same archive.
     */
    const pending = loadRestRef.current
    loadRestRef.current = null

    /*
     * Each batch leaves `queue` once it has been handed to the viewer.
     *
     * Indexing instead kept every batch referenced by this effect's closure
     * until unmount — the whole book's text held a second time for the life of
     * the renderer, after the viewer already had it.
     */
    const pump = async () => {
      if (cancelled || !webRef.current) return
      const content = queue[0]
      const last = queue.length === 1

      /*
       * `injectJavaScript` with a base64 argument, not `postMessage`.
       *
       * `postMessage` on Android compiles to `evaluateJavascript` with the
       * payload wrapped in `JSONObject.toString()`, so a batch is JSON-escaped
       * once here and again natively, then handed to V8 as JavaScript *source*
       * ([AUDIT2 §2.1](../../docs/history/AUDIT2.md)). `injectJavaScript` has no wrapper, and
       * base64's alphabet needs no escaping in a string literal — so the batch
       * arrives as one opaque token rather than several hundred kilobytes of
       * escaped markup for a parser to walk.
       *
       * Encoded on the worklet lane: the conversion is a byte loop over the
       * batch, and running it here would be the JS-thread stall the streaming
       * design exists to avoid.
       */
      try {
        /*
         * `strToU8`, not `TextEncoder`.
         *
         * React Native does not provide `TextEncoder` — it is not in RN's
         * polyfills and Hermes has no built-in — so it would have thrown at
         * runtime, been swallowed by the catch below, and silently truncated
         * every streamed book. fflate is already a dependency and already the
         * UTF-8 encoder used on the export path.
         */
        const b64 = await toBase64OffThread(strToU8(content))
        if (cancelled || !webRef.current) return
        // The trailing `true;` is required, not cosmetic: the injected source
        // is evaluated as an expression, and returning a large value from it
        // stalls the call on some Android versions.
        webRef.current.injectJavaScript(`window.__srAppend('${b64}',${last});true;`)
      } catch {
        // A batch that will not encode must not strand the rest of the book,
        // nor, if it was the last, leave the viewer waiting for the end.
        if (last && !cancelled) webRef.current?.injectJavaScript('window.__srEnd&&window.__srEnd();true;')
      }

      queue.shift()
      if (queue.length && !cancelled) timer = setTimeout(() => void pump(), 0)
    }

    /*
     * Assemble first if there is anything left to assemble, then pump.
     *
     * `loadRest` decompresses and assembles the remainder of the book, so this
     * is the seconds of work that used to happen before the reader saw
     * anything. It also returns the **exact** page count, which supersedes the
     * provisional one the first paint carried.
     */
    const start = async () => {
      if (pending) {
        try {
          const done = await pending()

          /*
           * Finish the cache entry, even if this renderer has since gone.
           *
           * The entry held a first paint and a thunk; it becomes the whole
           * book. A later mount then streams `rest` directly instead of
           * reaching back into the archive, the budget measures the text the
           * entry really holds, and a book with no images becomes
           * disk-cacheable ([AUDIT4 A4](../../docs/history/AUDIT4.md)). `replacePrepared`
           * does nothing if the entry was evicted or re-parsed meanwhile.
           */
          if (source) {
            const finished: Prepared = {
              ...source,
              rest: [...(source.rest ?? []), ...done.rest],
              totalPages: done.totalPages > 0 ? done.totalPages : source.totalPages,
              loadRest: undefined,
              // Only the pictures can still need the archive.
              retainedBytes: source.fetchImages ? source.retainedBytes : undefined,
            }
            if (replacePrepared(file.id, source, finished)) {
              sourceRef.current = finished
              writePrepared(file.id, new File(LIBRARY_DIR, file.storedName), finished)
            }
          }

          if (cancelled) return
          queue.push(...done.rest)

          /*
           * Correct the page count.
           *
           * The first paint carried an estimate derived from the archive's
           * uncompressed byte sizes, because phase 2 had not counted the text
           * yet. A book that declares its own `page-list` was exact from the
           * first frame and gets the same number back here, so this is a no-op
           * for it rather than a visible correction.
           */
          if (webRef.current && done.totalPages > 0) {
            webRef.current.injectJavaScript(
              `window.__srPages(${done.totalPages});true;`,
            )
          }
        } catch {
          // The first paint is already on screen and readable. A failure here
          // costs the rest of the book, not the whole open. The viewer is not
          // told it has everything, so a saved place further in stays saved.
          if (!queue.length) return
        }
      }

      if (cancelled) return
      if (!queue.length) {
        // Assembled, and there was nothing more: the first paint was the book.
        webRef.current?.injectJavaScript('window.__srEnd&&window.__srEnd();true;')
        return
      }
      timer = setTimeout(() => void pump(), 0)
    }

    void start()

    return () => {
      cancelled = true
      if (timer) clearTimeout(timer)
    }
    // `file` is fixed for the life of a renderer; listed for the cache writes.
  }, [rendered, active, file.id, file.storedName])

  /*
   * Deliver images after the document is on screen.
   *
   * Text first, pictures after: the reader can start on the opening page while
   * illustrations fill in behind them, which is the same trade the chapter
   * streaming above makes.
   *
   * Each image is encoded on the worklet runtime, one at a time, and posted on
   * its own macrotask. Two reasons for the drip rather than a batch:
   *
   *  - Encoding is the expensive half, and doing it lazily means a book whose
   *    reader closes it after two pages never pays for the images they did not
   *    reach.
   *  - Each `postMessage` is a string crossing the bridge. Posting sixty at
   *    once would queue tens of megabytes of strings simultaneously — the exact
   *    memory spike this whole change exists to remove.
   */
  useEffect(() => {
    // Active only, and only against the current payload: see the text drain.
    if (!rendered || !active || !viewerCurrentRef.current) return
    if (!imagesRef.current.length && !streamImagesRef.current) return

    inlineUntouchedRef.current = false

    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | null = null

    const queue = imagesRef.current
    // Cleared up front so a re-render cannot start a second drain.
    imagesRef.current = []

    // A TIFF's pages, drawn as the queue runs dry. Taken and cleared, so a
    // re-render cannot open a second pass.
    const openStream = streamImagesRef.current
    streamImagesRef.current = null
    let stream = openStream ? openStream() : null

    /*
     * Each image leaves `queue` once posted, so its bytes can be collected.
     * Indexing kept every decoded image alive in this closure until unmount —
     * up to the whole image budget, held after the viewer had its own copy.
     */
    const pump = async () => {
      if (cancelled || !webRef.current) return

      if (!queue.length && stream) {
        let batch: PreparedImage[] | null = null
        try {
          batch = await stream.next()
        } catch {
          // An archive that stopped reading ends the pass; the pages already
          // delivered stay, the rest stay empty.
        }
        if (cancelled) return
        if (batch) queue.push(...batch)
        else stream = null
      }

      const image = queue[0]
      if (image) {
        try {
          const data = await toBase64OffThread(image.bytes)
          if (cancelled || !webRef.current) return
          webRef.current.postMessage(
            JSON.stringify({ type: 'image', token: image.token, mime: image.mime, data }),
          )
        } catch {
          // A single image that will not encode is not worth failing the book
          // for; its element simply stays empty.
        }
        queue.shift()
      }

      if ((queue.length || stream) && !cancelled) timer = setTimeout(() => void pump(), 0)
    }

    timer = setTimeout(() => void pump(), 0)

    return () => {
      cancelled = true
      if (timer) clearTimeout(timer)
    }
  }, [rendered, active])

  /*
   * An EPUB's and a comic's pictures, fetched as the page asks (AUDIT7 R2, R5).
   * Only for the page on screen: a neighbour's requests are ignored, and it is
   * told to ask again when it is swiped to.
   */
  const [pictures] = useState(() =>
    createPictureFetcher(
      () => sourceRef.current?.fetchImages,
      toBase64OffThread,
      (message) => webRef.current?.postMessage(JSON.stringify(message)),
    ),
  )

  useEffect(() => {
    if (!rendered || !active || !viewerCurrentRef.current) return
    if (!sourceRef.current?.fetchImages) return
    inlineUntouchedRef.current = false
    pictures.resume()
    webRef.current?.injectJavaScript('window.__srPictures&&window.__srPictures();true;')
    return () => pictures.pause()
  }, [rendered, active, pictures])

  /*
   * The reading font's faces, sent once per font per page load (TASKS3 L5).
   *
   * Declared before the settings push below so that, on the commit where a font
   * arrives, its @font-face is installed before the settings that name it.
   * Tracks what this page already has, so Classic — where `fontCss` is always
   * '' — never sends anything, and a reload (which empties the page) resends.
   */
  const sentFont = useRef('')
  useEffect(() => {
    if (!rendered) {
      sentFont.current = ''
      return
    }
    if (!webRef.current || fontCss === null || fontCss === sentFont.current) return
    webRef.current.postMessage(JSON.stringify({ type: 'font', css: fontCss }))
    sentFont.current = fontCss
  }, [rendered, fontCss])

  /*
   * A tap the reader recognised, passed to the page on screen.
   *
   * The reader's tap gesture takes the touch from the WebView as the finger
   * lifts, so the page never sees the lift and would turn every tap into a
   * long press — a selected word. Told it was a tap, the page refuses that one
   * long press ("taps are not long presses" in viewerHtml.ts). Only the active
   * renderer: a neighbour off screen has no touch to refuse.
   */
  const tapCount = useReaderTap((s) => s.n)
  useEffect(() => {
    if (!tapCount || !active || !rendered || !webRef.current) return
    // Where it landed: the page fills the pager, so its coordinates are the
    // pager's. The page clicks whatever there acts on a click and answers with
    // 'tapResult' (store/readerTap).
    const { x, y } = useReaderTap.getState()
    webRef.current.postMessage(JSON.stringify({ type: 'tap', id: tapCount, x, y }))
  }, [tapCount, active, rendered])

  // The page on screen answers taps; a neighbour off screen does not.
  useEffect(() => {
    if (!active || !rendered) return
    const id = file.id
    useReaderTap.getState().setAnswerer(id)
    return () => useReaderTap.getState().clearAnswerer(id)
  }, [active, rendered, file.id])

  // Typography changes are pushed as a style-only update.
  useEffect(() => {
    if (!rendered || !webRef.current) return
    webRef.current.postMessage(JSON.stringify({ type: 'settings', settings }))
  }, [rendered, settings])

  /*
   * Each jump is delivered once. `rendered` drops and returns whenever the page
   * is built again, such as on swiping back to a book, and re-sending the last
   * jump then took the reader back to it from wherever they had read on to
   * (AUDIT7 R1).
   */
  const sentHrefJump = useRef<typeof hrefJump>(undefined)
  const sentJump = useRef<typeof jump>(undefined)

  // Chapter selection from the TOC sheet.
  useEffect(() => {
    if (!rendered || !hrefJump || hrefJump === sentHrefJump.current || !webRef.current) return
    sentHrefJump.current = hrefJump
    webRef.current.postMessage(JSON.stringify({ type: 'seekHref', href: hrefJump.href }))
  }, [rendered, hrefJump])

  // Push content in once both the page and the payload are ready.
  const pushContent = useCallback(() => {
    if (!payload || !webRef.current) return
    webRef.current.postMessage(JSON.stringify(payload))
  }, [payload])

  useEffect(() => {
    if (!booted || !payload) return
    /*
     * Already in the document — do not push it again.
     *
     * A warm mount embeds the first paint as a JSON island, so the viewer has
     * rendered it before `boot` even reaches us. Pushing the identical payload
     * would re-render the whole document a second time, which is slower than
     * the message path this replaces rather than faster.
     *
     * Compared by identity against the exact object that was inlined, so a
     * *later* payload — a re-parse, a restored file — still pushes normally.
     */
    if (payload === inlinedPayload) return
    // A new payload means the viewer is about to replace its document, so the
    // rendered flag drops until the viewer says `ready` again — otherwise a
    // seek could be posted against the outgoing document. Gated on `payload`
    // too, so this does not churn state before there is anything to push.
    setRendered(false)
    pushContent()
  }, [booted, payload, pushContent])

  /*
   * Run a search, or clear one.
   *
   * Gated on `rendered` for the same reason a seek is: a query posted before
   * the document is in the DOM has nothing to walk, and would silently return
   * no matches for a book that contains them.
   *
   * An empty query is not skipped — it is how the search bar closes, and the
   * viewer reads it as "drop the highlights".
   */
  useEffect(() => {
    if (!rendered || !searchRequest || !webRef.current) return
    webRef.current.postMessage(
      JSON.stringify({ type: 'search', query: searchRequest.query, closed: searchRequest.closed }),
    )
  }, [rendered, searchRequest])

  // Next/previous match, and back to where the reader was. Nonce'd, so pressing
  // next twice on a single-match document delivers twice rather than being
  // deduplicated into one; and each once, like the jumps above.
  const sentStep = useRef(searchStep)
  useEffect(() => {
    if (!rendered || !searchStep || searchStep === sentStep.current || !webRef.current) return
    sentStep.current = searchStep
    const type = searchStep.delta === 0 ? 'searchBack' : searchStep.delta > 0 ? 'searchNext' : 'searchPrev'
    webRef.current.postMessage(JSON.stringify({ type }))
  }, [rendered, searchStep])

  // Serve seek requests from the scrollbar. Nonce'd in the store, so dragging
  // to the same page twice still delivers.
  useEffect(() => {
    if (!rendered || !jump || jump === sentJump.current || !webRef.current) return
    sentJump.current = jump
    webRef.current.postMessage(JSON.stringify({ type: 'seek', page: jump.page }))
  }, [rendered, jump])

  /**
   * Emits the `[perf] viewer` line once per document.
   *
   * Guarded on `pushedAt`, which `apply()` sets and this clears: a streamed
   * document reaches both `ready` and `complete`, and without the guard a book
   * would report twice with the second line describing nothing new.
   */
  const reportViewer = useCallback(() => {
    const t = viewerTrace.current
    if (!t.pushedAt) return
    const complete = now() - t.pushedAt
    t.pushedAt = 0
    perf(
      `viewer    ${file.format} boot ${t.boot}ms → ready ${t.ready}ms → complete ${complete}ms` +
        ` (${t.batches} batches, ${t.images} images)`,
    )
  }, [file.format])

  /*
   * The WebView's renderer process died ([AUDIT4 A9](../../docs/history/AUDIT4.md)).
   *
   * Android kills it first under memory pressure, and it can crash on its own.
   * `react-native-webview` stops that from killing the app, but the WebView
   * object is dead from then on — Android's contract is that it must be
   * replaced — and nothing here noticed: the pumps kept calling
   * `injectJavaScript`/`postMessage` on it and the page stayed blank.
   *
   * So: stop everything that talks to it, re-seed delivery from the cached
   * document, and mount a fresh WebView. The boot handshake pushes the payload
   * and the drains re-run on `ready`. A second death soon after shows the error
   * view.
   */
  const [webKey, setWebKey] = useState(0)
  const rendererDeaths = useRef(0)
  const lastDeath = useRef(0)

  const handleRenderProcessGone = useCallback(() => {
    const at = Date.now()
    if (at - lastDeath.current > RESTART_FORGIVEN_MS) rendererDeaths.current = 0
    lastDeath.current = at
    rendererDeaths.current += 1

    startAgain()

    if (rendererDeaths.current > MAX_RENDERER_RESTARTS) {
      setError('The page renderer stopped working while showing this file.')
      return
    }

    const source = sourceRef.current
    if (source) {
      restRef.current = source.rest ?? []
      imagesRef.current = source.images ?? []
      loadRestRef.current = source.loadRest ?? null
      streamImagesRef.current = source.streamImages ?? null
    }
  }, [startAgain])

  const handleMessage = useCallback(
    (e: WebViewMessageEvent) => {
      /*
       * Normalised before anything reads it ([AUDIT4 D5](../../docs/history/AUDIT4.md)):
       * numbers finite and in range, strings capped, oversized messages
       * dropped. The checks below can then stay simple presence tests.
       */
      const msg = parseViewerMessage(e.nativeEvent.data)
      if (!msg) return

      if (msg.type === 'boot') {
        // The script is alive and listening; content can be pushed in.
        viewerTrace.current.boot = now() - viewerTrace.current.pushedAt
        setBooted(true)
      } else if (msg.type === 'ready') {
        // Content is in the DOM and measured. Only now can a seek or a style
        // update land on something.
        viewerTrace.current.ready = now() - viewerTrace.current.pushedAt
        // Set before the state update, so the drain effects it triggers see it.
        viewerCurrentRef.current = true
        setRendered(true)
        // Reported here as well as on `complete`, because a document with
        // nothing deferred never sends `complete` at all — and those are most
        // documents. Without this the line would only ever appear for EPUBs.
        if (!viewerTrace.current.batches) reportViewer()
      } else if (msg.type === 'complete') {
        // Every deferred batch has landed. Nothing else to do — the viewer
        // reports its own position as it appends — but it is the end of the
        // streamed document and therefore where its timing line belongs.
        reportViewer()
      } else if (msg.type === 'perf') {
        // A long `measure()` inside the viewer. Forwarded rather than handled:
        // the viewer has no console anyone reads, so the only way this reaches
        // Metro is through the bridge.
        perf(`longtask  measure() ${msg.ms ?? 0}ms over ${msg.anchors ?? 0} anchors`)
      } else if (msg.type === 'wantImages') {
        if (msg.tokens) pictures.want(msg.tokens)
      } else if (msg.type === 'tapResult') {
        if (typeof msg.id === 'number') useReaderTap.getState().answer(msg.id, msg.handled === true)
      } else if (msg.type === 'scale') {
        // Pinch zoom. The pager watches this to stop a pan on a zoomed page
        // from flipping to the next file.
        if (typeof msg.scale === 'number') onScaleChange?.(msg.scale)
      } else if (msg.type === 'pos') {
        /*
         * Persisted only for the file the user is actually reading.
         *
         * A neighbour is mounted now (R5), and a neighbour with a warm cache
         * renders its document and reports a position like any other — so
         * without this guard, merely being *next to* the current file would
         * write that file's scroll offset and progress to MMKV. The restore is
         * not pixel-exact, so the value written back is not always the value
         * read, and a book nobody opened would drift a little further from
         * where its reader left it on every swipe past it.
         *
         * `report` is deliberately outside the guard: it is memory-only, keyed
         * per file id, and having a neighbour's page count ready is part of why
         * it is mounted at all.
         */
        // `held`: a long book is still loading toward the saved place, and this
        // is only where the page waits meanwhile. Saving it lost the place.
        if (activeRef.current && !msg.held) {
          if (typeof msg.scrollY === 'number') setScroll(file.id, msg.scrollY)
          if (typeof msg.percent === 'number') setProgress(file.id, msg.percent)
        }
        if (typeof msg.current === 'number' && typeof msg.total === 'number') {
          report(file.id, msg.current, msg.total, {
            label: msg.label,
            percent: msg.percent,
          })
        }
      } else if (msg.type === 'anchor') {
        // Debounced on the viewer side, so this arrives after a scroll settles
        // rather than per frame. Gated for the same reason as the offset above:
        // a neighbour must not rewrite a reading position nobody moved.
        if (activeRef.current && typeof msg.offset === 'number') setAnchor(file.id, msg.offset)
      } else if (msg.type === 'search') {
        // Reported through `getState()` rather than a bound action, so
        // publishing a result cannot re-render this renderer.
        useSearch.getState().report(file.id, {
          query: msg.query ?? '',
          total: msg.total ?? 0,
          current: msg.current ?? 0,
          truncated: msg.truncated,
          pending: msg.pending,
          away: msg.away,
          failed: msg.failed,
        })
      } else if (msg.type === 'warn') {
        // A partial failure — one image, one batch. The document is still on
        // screen and readable, so this is logged, never shown (AUDIT4 B4).
        if (__DEV__) console.warn(`[viewer] ${String(msg.message ?? '').slice(0, 300)}`)
      } else if (msg.type === 'link') {
        // An external link in the document. Only the file on screen may ask.
        if (activeRef.current && typeof msg.href === 'string') offerExternalLink(msg.href)
      } else if (msg.type === 'error') {
        setError(msg.message ?? 'Could not display this file')
      }
    },
    [file.id, report, onScaleChange, reportViewer],
  )

  if (locked !== 'open') {
    return (
      <PdfPasswordPrompt
        theme={theme}
        title="This document is password-protected"
        wrong={locked === 'wrong'}
        focus={active}
        onSubmit={(password) => {
          // Kept for the session only (store/pdfPasswords.ts); unlocking can
          // take a few seconds on a phone, under the loading cover.
          setFilePassword(file.id, password)
          setLocked('open')
          retryOpen()
        }}
      />
    )
  }

  if (error) {
    return <ErrorView theme={theme} file={file} message={error} onRetry={retryOpen} />
  }

  return (
    <View style={[styles.fill, { backgroundColor: pageTheme.bg }]}>
      <WebView
        key={webKey}
        ref={webRef}
        source={{ html }}
        originWhitelist={['about:blank']}
        onMessage={handleMessage}
        onRenderProcessGone={handleRenderProcessGone}
        // iOS equivalent: WKWebView's content process terminated.
        onContentProcessDidTerminate={handleRenderProcessGone}
        // The viewer is self-contained: no navigation, no network, no file access.
        // This is the analogue of the desktop app's `will-navigate` guard.
        onShouldStartLoadWithRequest={allowOnlyBundledContent}
        setSupportMultipleWindows={false}
        javaScriptEnabled
        domStorageEnabled={false}
        allowFileAccess={false}
        allowFileAccessFromFileURLs={false}
        allowUniversalAccessFromFileURLs={false}
        // A hardware layer for the file on screen only: the pager keeps a
        // WebView neighbour mounted either side (HorizontalPager), and those
        // need no GPU layer of their own until they become the current file.
        androidLayerType={active ? 'hardware' : 'none'}
        overScrollMode="never"
        showsVerticalScrollIndicator={false}
        // Memoised rather than inline: a new style object on every render is a
        // prop update pushed to a native view that is rendering a document.
        style={webViewStyle}
        containerStyle={styles.fill}
      />

      {/*
        Held until the viewer reports `ready`, not merely until `payload` is
        set. Between those two the document has been posted but is not yet in
        the DOM and measured, so uncovering at `payload` shows a blank white
        page — the one frame this whole component exists to avoid.
      */}
      {!rendered && active && <LoadingCover theme={coverTheme} thumbhash={file.thumbhash} />}
    </View>
  )
}

const styles = StyleSheet.create({
  fill: { flex: 1, width: '100%' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 28, gap: 8 },
  errTitle: { fontSize: 16, fontWeight: '600' },
  errBody: { fontSize: 13, textAlign: 'center' },
})
