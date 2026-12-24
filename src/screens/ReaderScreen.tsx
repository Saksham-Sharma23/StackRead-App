import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { BackHandler, StyleSheet, View, useWindowDimensions } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import Animated, { useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated'

import type { FileEntry } from '../types'
import { useGroupCounts, useGroupFiles, useGroupsSorted, visibleGroupIds } from '../store/selectors'
import { useLibrary } from '../store/library'
import { flushLibrarySave } from '../storage/library'
import { prefetchAround, cancelPrefetch } from '../renderers/webview/prefetch'
import { HorizontalPager } from '../components/HorizontalPager'
import { ScrollPageIndicator } from '../components/ScrollPageIndicator'
import { ReaderGlass } from '../components/ReaderGlass'
import { TocSheet } from '../components/TocSheet'
import { PdfTextSheet } from '../components/PdfTextSheet'
import { fileUri } from '../storage/paths'
import { CLASSIC_READER } from '../looks/classicReader'
import { READER_TOP_H } from '../looks/skin'
import { DisplaySheet, GroupSheet, JumpSheet } from '../looks/sheets'
import { PopoverMenu, type MenuItem } from '../components/PopoverMenu'
import { usePageNav } from '../store/pageNav'
import { useSearch } from '../store/search'
import { SearchBar } from '../components/SearchBar'
import { isAvailable as pdfSearchIsAvailable } from '../../modules/pdf-text/src'
import { getPdfPassword } from '../store/pdfPasswords'
import type { TocEntry } from '../renderers/webview/pagination'
import { useTheme } from '../ui/theme'
import { useSkin } from '../looks/registry'
import { AppearanceScreen } from './AppearanceScreen'
import { useLastRead } from '../store/lastRead'
import { useReadingPrefs } from '../store/readingPrefs'
import { getLastInGroup, setLastInGroup } from '../store/lastInGroup'
import { TextPromptSheet } from '../components/TextPromptSheet'
import { useReaderTap } from '../store/readerTap'
import { Spring } from '../ui/motion'
import { useFullscreen } from '../ui/useFullscreen'
import { useScreenReader } from '../ui/useScreenReader'
import { takeDocumentTitles } from '../store/documentTitles'
import { loadIconsNow } from '../ui/icons'

/**
 * Full-screen reader.
 *
 * Vertical scroll reads the file; horizontal swipe moves through the group.
 * Chrome (top bar + dots) auto-hides so the document owns the screen, and comes
 * back on tap.
 */

interface Props {
  initialFile: FileEntry
  onClose: () => void
}

/**
 * What is layered over the document, if anything.
 *
 * `'menu'` is a member for one reason worth stating: three separate behaviours
 * already key off `sheet !== 'none'` — chrome auto-hide pauses, Android back is
 * consumed, and immersive mode stays off. Making the overflow menu a `Sheet`
 * value gets all three correct by construction, where a second boolean beside
 * this one would have had to be added to each of them by hand.
 */
type Sheet = 'none' | 'file' | 'group' | 'toc' | 'display' | 'menu' | 'look' | 'text' | 'goto'

/*
 * The reader is a lazy chunk, loaded when a file opens — so the icon set can
 * load now rather than after the next idle moment, and the bar never shows its
 * text stand-ins (ui/icons.ts). A no-op on a build without react-native-svg.
 */
loadIconsNow()

/** Formats that are pictures only, with no text for find-in-document. */
const PICTURE_FORMATS: ReadonlySet<FileEntry['format']> = new Set(['image', 'comic', 'tiff'])

/** Shared empty list, so "no chapters" is always the same reference. */
const EMPTY_TOC: TocEntry[] = []

/**
 * How long the reader waits before hiding its own chrome.
 *
 * Long enough to read the file name and reach the chapters button without the
 * bar disappearing mid-reach; short enough that settling into the document
 * happens on its own rather than needing a second tap. Two and a half seconds
 * is roughly where Drive and Books sit, and the value is far more forgiving
 * than it looks: hiding is reversible with one tap, so being slightly too eager
 * costs a tap, while being too slow costs the immersive mode entirely.
 */
const CHROME_IDLE_MS = 2500

/** The keep-awake lock this screen holds while open (AUDIT5 D5). */
const KEEP_AWAKE_TAG = 'stackread-reader'

export function ReaderScreen({ initialFile, onClose }: Props) {
  const theme = useTheme()
  const skin = useSkin()
  /** Every chrome slot, from the look or from Classic's own skin (AUDIT5 E3). */
  const slots = skin ?? CLASSIC_READER
  const insets = useSafeAreaInsets()

  const groups = useGroupsSorted()
  /*
   * The group the file is in *now*, from the store — not the one on the entry
   * handed in. Callers can hold an older copy (a search row comes from SQLite,
   * which trails the store), and opening a file into a group it has left made
   * the index lookup below miss and land on another file.
   */
  const [groupId, setGroupId] = useState(
    () => useLibrary.getState().filesById[initialFile.id]?.groupId ?? initialFile.groupId,
  )
  const files = useGroupFiles(groupId)

  const [index, setIndex] = useState(() => {
    const i = files.findIndex((f) => f.id === initialFile.id)
    return i >= 0 ? i : 0
  })

  // Read once: whether the native module is in this binary cannot change while
  // the app is running.
  const pdfSearchAvailable = pdfSearchIsAvailable()

  const searchOpen = useSearch((s) => s.open)
  const setSearchOpen = useSearch((s) => s.setOpen)
  const closeSearch = useSearch((s) => s.close)

  const [sheet, setSheet] = useState<Sheet>('none')
  const [seeking, setSeeking] = useState(false)

  // What the bars cover, for the page to keep clear of. The bottom one is
  // measured: each look draws its own, and how tall it is depends on the file.
  const barTop = insets.top + (skin?.readerTopHeight ?? READER_TOP_H)
  const [barBottom, setBarBottom] = useState(0)
  const bars = useMemo(() => ({ top: barTop, bottom: barBottom }), [barTop, barBottom])
  const [chromeShown, setChromeShown] = useState(true)
  const chrome = useSharedValue(1)

  /*
   * The pager's live swipe position, shared with the page dots.
   *
   * Owned here because both ends of it are siblings: the pager writes it, the
   * dots read it, and neither should have to know about the other. It stays a
   * shared value the whole way, so following the finger costs no re-renders —
   * `index` still changes only when a turn is committed.
   */
  const swipeProgress = useSharedValue(index)

  /**
   * Immersive mode is not a separate control — it *is* the hidden-chrome state.
   *
   * Tapping the page hides the reader's own bar and the system's, together, the
   * way Drive does it: one gesture, and the document has the whole screen. A
   * dedicated button would mean two ways to hide overlapping things and four
   * combined states to reason about, three of which nobody wants.
   *
   * With a screen reader on, the bars stay (AUDIT7 U10): once hidden, Back and
   * the menu can be neither found nor heard, and the tap that brings them back
   * belongs to the screen reader.
   *
   * Sheets are the exception. While one is open the system bars must come back,
   * or the sheet sits under the navigation bar where it cannot be dismissed.
   */
  const screenReader = useScreenReader()
  const chromeVisible = chromeShown || screenReader
  const immersive = !chromeVisible && sheet === 'none'
  useFullscreen(immersive)

  // O(1) per group. This was a filter over every file in the library, run once
  // per group, every time the group menu was rebuilt.
  const groupCounts = useGroupCounts()

  /*
   * Warm the neighbouring files in this group while the current one is read.
   *
   * Deliberately not "mount the neighbours" — that crashed pdfium and hung on
   * multiple EPUBs, and is why the pager mounts one file. This only fills the
   * prepared-document cache, one file at a time and only after animations have
   * settled, so the next swipe is a synchronous cache hit instead of a reparse.
   *
   * Cancelled on unmount so leaving the reader does not leave a queue running
   * against a group the user is no longer in.
   */
  useEffect(() => {
    prefetchAround(files, index)
    /*
     * Keyed on the window, not on the array.
     *
     * `files` is a `useMemo` over `filesById`, so **any** file's metadata
     * changing — a thumbnail landing, a progress write — produced a new array
     * identity and rescheduled prefetching for reasons that have nothing to do
     * with which file is being read. The `InteractionManager` deferral and the
     * `busy` flag absorbed the damage, but the work was being re-queued
     * constantly ([AUDIT2 §3.3](../../docs/history/AUDIT2.md), [AUDIT §2.3](../../docs/history/AUDIT.md)).
     *
     * What prefetching actually depends on is which three files are in the
     * window, so that is what this watches.
     */
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [files[index - 1]?.id, files[index]?.id, files[index + 1]?.id])

  useEffect(() => cancelPrefetch, [])


  const current = files[index]

  /** When each file shown was last read; written to the library on close. */
  const openedAt = useRef<Record<string, number>>({})
  useEffect(
    () => () => {
      // The file on screen as the reader closes was read until now.
      if (previousId.current) openedAt.current[previousId.current] = Date.now()
      // With the titles the documents gave themselves, for the same single write.
      useLibrary.getState().markOpened(openedAt.current, takeDocumentTitles())
    },
    [],
  )

  // Which file is on screen, so a look's board can ring that card when the
  // reader closes (store/lastRead). Not a render input; nothing here re-renders.
  useEffect(() => {
    if (current) useLastRead.getState().setCurrent(current.id)
    /*
     * And which file of this group was last read, so switching back to the
     * group lands on it rather than on its first file (AUDIT5 D8). Keyed by
     * group, in MMKV so it survives a restart; a stale id simply is not found.
     */
    if (current) setLastInGroup(current.groupId, current.id)
    // When it was read, for the board's Continue reading shelf: kept here and
    // written when the reader closes (see `markOpened` for why not now).
    if (current) openedAt.current[current.id] = Date.now()
  }, [current?.id, current?.groupId])

  // A file left by swiping was read until now, not until it was opened.
  const previousId = useRef<string | undefined>(undefined)
  useEffect(() => {
    const prev = previousId.current
    if (prev && prev !== current?.id) openedAt.current[prev] = Date.now()
    previousId.current = current?.id
  }, [current?.id])

  /*
   * The screen stays on while a document is open (AUDIT5 D5), unless turned
   * off in the ⋯ menu. A tag of our own, released when the reader closes.
   * Imported lazily, like `react-native-view-shot`: a binary built before
   * expo-keep-awake was added must lose the feature, not the reader.
   */
  const keepAwake = useReadingPrefs((s) => s.keepAwake)
  useEffect(() => {
    if (!keepAwake) return
    let live = true
    void import('expo-keep-awake')
      .then((mod) => (live ? mod.activateKeepAwakeAsync(KEEP_AWAKE_TAG) : undefined))
      .catch(() => {})
    return () => {
      live = false
      void import('expo-keep-awake').then((mod) => mod.deactivateKeepAwake(KEEP_AWAKE_TAG)).catch(() => {})
    }
  }, [keepAwake])

  /*
   * Rotation lock (AUDIT5 D8): holds the orientation the reader is in when it
   * is turned on, for as long as the reader is open. The board always rotates
   * freely. Lazily imported for the same reason as keep-awake.
   */
  const rotationLocked = useReadingPrefs((s) => s.rotationLocked)
  useEffect(() => {
    if (!rotationLocked) return
    let live = true
    void (async () => {
      try {
        const SO = await import('expo-screen-orientation')
        const now = await SO.getOrientationAsync()
        const lock =
          now === SO.Orientation.LANDSCAPE_LEFT
            ? SO.OrientationLock.LANDSCAPE_LEFT
            : now === SO.Orientation.LANDSCAPE_RIGHT
              ? SO.OrientationLock.LANDSCAPE_RIGHT
              : SO.OrientationLock.PORTRAIT_UP
        if (live) await SO.lockAsync(lock)
      } catch {
        // A build without the module keeps rotating; nothing else changes.
      }
    })()
    return () => {
      live = false
      void import('expo-screen-orientation').then((SO) => SO.unlockAsync()).catch(() => {})
    }
  }, [rotationLocked])
  const currentGroupTitle = groups.find((g) => g.id === groupId)?.title ?? 'Group'

  // Must return a *stable* reference. `?? []` allocates a fresh array on every
  // call, so Zustand sees a new value each render and re-renders forever
  // (React's "Maximum update depth exceeded"). Fall back to a shared constant
  // and let `useMemo` own the empty case instead.
  const tocRaw = usePageNav((s) => (current ? s.toc[current.id] : undefined))
  const toc = useMemo(() => tocRaw ?? EMPTY_TOC, [tocRaw])
  const requestHref = usePageNav((s) => s.requestHref)

  /*
   * Whether the current document has real geometry yet.
   *
   * Selected as a boolean, not as the position object: this gates a timer, and
   * selecting the object would re-run the effect on every reported scroll
   * position — restarting the auto-hide countdown sixty times a second, which
   * would mean it never fired at all.
   */
  const documentLive = usePageNav((s) => (current ? s.byFile[current.id] !== undefined : false))

  /*
   * The page being read and the page count, for the PDF text sheet. Numbers,
   * so these selectors return primitives (CLAUDE.md §5.1).
   */
  const currentPage = usePageNav((s) => (current ? (s.byFile[current.id]?.current ?? 1) : 1))
  const pageTotal = usePageNav((s) => (current ? (s.byFile[current.id]?.total ?? 0) : 0))

  /** Select text in a PDF: the page's text in a sheet (see `PdfTextSheet`). */
  const pdfTextAvailable = current?.format === 'pdf' && pdfSearchAvailable
  /** Whether the document has text to search: pictures do not. */
  const searchable = current !== undefined && !PICTURE_FORMATS.has(current.format)

  // A group can shrink under us (a file removed elsewhere); never index past it.
  useEffect(() => {
    if (files.length === 0) {
      onClose()
    } else if (index > files.length - 1) {
      setIndex(files.length - 1)
    }
  }, [files.length, index, onClose])

  /*
   * Tap zones (AUDIT5 D8), when turned on in the ⋯ menu: the left and right
   * thirds go back and forward a page, the middle shows and hides the bars.
   * A page is the document's own page (`requestJump`), so it means the same
   * for a PDF and a book; an image moves to the next file instead. A document
   * without pages (a spreadsheet) keeps the plain tap.
   */
  const { width: screenWidth } = useWindowDimensions()
  const tapZones = useReadingPrefs((s) => s.tapZones)
  const pageRef = useRef({ current: 1, total: 0 })
  const tapStateRef = useRef({ tapZones, screenWidth, current, count: files.length, index })
  tapStateRef.current = { tapZones, screenWidth, current, count: files.length, index }

  /** Which way a tap here turns the page: -1, 1, or 0 for the bars. Reads only refs. */
  const tapTurn = useCallback((x?: number): -1 | 0 | 1 => {
    const t = tapStateRef.current
    if (!t.tapZones || x === undefined || !t.current) return 0
    // A document without pages (a spreadsheet) has nothing to turn.
    if (t.current.format !== 'image' && pageRef.current.total <= 0) return 0
    return x < t.screenWidth / 3 ? -1 : x > (t.screenWidth * 2) / 3 ? 1 : 0
  }, [])

  /** The reader's own answer to a tap: a page turn in a tap zone, else the bars. */
  const readerTapAction = useCallback((x?: number) => {
    const t = tapStateRef.current
    const dir = tapTurn(x)
    if (dir === 0 || !t.current) {
      setChromeShown((v) => !v)
      return
    }
    if (t.current.format === 'image') {
      setIndex(Math.max(0, Math.min(t.count - 1, t.index + dir)))
      return
    }
    const { current: page, total } = pageRef.current
    const target = Math.max(1, Math.min(total, page + dir))
    if (target !== page) usePageNav.getState().requestJump(t.current.id, target)
  }, [tapTurn])

  const toggleChrome = useCallback((x?: number, y?: number) => {
    // The document on screen gets the first say: a link, a sheet tab or a
    // button under the finger is followed there and the bars stay as they are
    // (store/readerTap). The page is also told the touch was a tap, so it does
    // not become a long press and select a word.
    useReaderTap.getState().tap(x, y, () => readerTapAction(x), tapTurn(x) !== 0)
  }, [readerTapAction, tapTurn])


  /*
   * Chrome hides itself once the reader has been left alone.
   *
   * The reader has always *had* an immersive mode; it did not enter one on its
   * own, so the document only owned the screen if the user asked twice — once
   * to open the file and once to get the chrome out of the way. Drive and Books
   * both settle into the document by themselves, and that is the difference
   * between a reader with an immersive mode and one that is immersive.
   *
   * Three conditions gate it, and each rules out a case where hiding would be
   * actively wrong:
   *
   *  - `chromeShown` — nothing to hide otherwise, and re-running the timer on
   *    every tick would keep rescheduling itself.
   *  - `sheet === 'none' && !searchOpen` — a sheet or the search bar is the user
   *    mid-task. `immersive` already excludes sheets for the same reason.
   *  - `!seeking` — a scrollbar drag is a held finger that reports no taps, so
   *    without this a seek lasting longer than the timeout would hide the
   *    chrome out from under the thumb being dragged.
   *  - `documentLive` — hiding chrome over a loading cover removes the only way
   *    back from a document that has not appeared yet.
   *
   * The timer is cleared and restarted whenever any of those change, so any
   * interaction that flips one of them is also what postpones the hide.
   *
   * `documentLive` is taken from the page-nav store rather than from a renderer
   * flag: a position is reported only once a renderer has real geometry, and
   * every renderer family reports one. Reaching into the WebView's own
   * `rendered` state would work for one of the three and be wrong for PDFs and
   * images.
   */
  useEffect(() => {
    if (!chromeShown || screenReader || sheet !== 'none' || searchOpen || seeking || !documentLive) return

    const t = setTimeout(() => setChromeShown(false), CHROME_IDLE_MS)
    return () => clearTimeout(t)
  }, [chromeShown, screenReader, sheet, searchOpen, seeking, documentLive])

  // Drive the animation from an effect, never from inside a setState updater —
  // React may re-run an updater during render, and writing a shared value there
  // is a Reanimated violation.
  //
  // A spring rather than a timing because tapping to toggle chrome is the most
  // repeated gesture in the reader: a spring retargets mid-flight with the
  // existing velocity, so rapid taps stay fluid instead of restarting.
  useEffect(() => {
    chrome.value = withSpring(chromeVisible ? 1 : 0, Spring.snappy)
  }, [chromeVisible, chrome])

  /**
   * Android back priority: an open sheet consumes it first, then the reader
   * closes. Without this, dismissing a menu would also exit the reader — the
   * mobile shape of the desktop app's Escape-key bug.
   */
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (sheet !== 'none') {
        setSheet('none')
        return true
      }
      // Search sits between a sheet and the reader: it is a mode within the
      // document, so back should leave the mode before leaving the document.
      if (searchOpen) {
        closeSearch(current?.id)
        return true
      }
      onClose()
      return true
    })
    return () => sub.remove()
  }, [sheet, searchOpen, closeSearch, current, onClose])

  // Desktop flushes the index on reader close and on group switch. Same here.
  useEffect(() => {
    return () => {
      flushLibrarySave()
      // However the reader was left. Find would open by itself in the next file.
      useSearch.getState().close()
    }
  }, [])

  const switchGroup = useCallback(
    (nextGroupId: string) => {
      flushLibrarySave()
      /*
       * Back to the file last read in that group, not its first file
       * (AUDIT5 D8). Its position among the files the reader will show,
       * which leaves out those in their undo window, as `useGroupFiles` does.
       */
      const visible = visibleGroupIds(nextGroupId)
      const last = getLastInGroup(nextGroupId)
      const at = last ? visible.indexOf(last) : -1
      setGroupId(nextGroupId)
      setIndex(at >= 0 ? at : 0)
    },
    [],
  )

  /**
   * The overflow menu's contents.
   *
   * Chapters is conditional on exactly the same test the button used to carry,
   * so a document that declares no TOC still offers no dead entry — the item is
   * absent rather than disabled, because a menu of three where one never works
   * is worse than a menu of two.
   */
  const keepAwakeOn = keepAwake
  const tapZonesOn = tapZones
  const rotationLockOn = rotationLocked
  // Read by the tap zones, which run in a stable callback.
  pageRef.current = { current: currentPage, total: pageTotal }

  const menuItems = useMemo<MenuItem[]>(() => {
    const items: MenuItem[] = []

    // Not for pictures: an image, a comic or a TIFF has no text to find
    // (AUDIT6 A2), so the item would always answer "no matches".
    if (searchable) {
      items.push({
        key: 'search',
        glyph: '⌕',
        icon: 'search',
        label: 'Find in document',
        onPress: () => setSearchOpen(true),
      })
    }

    if (toc.length > 0) {
      items.push({ key: 'toc', glyph: '☰', icon: 'toc', label: 'Chapters', onPress: () => setSheet('toc') })
    }

    // A PDF page has no text layer to long-press, so its text is offered here.
    if (pdfTextAvailable) {
      items.push({ key: 'text', glyph: 'T', icon: 'select', label: 'Select text', onPress: () => setSheet('text') })
    }

    // A document with pages can be jumped to one by number (AUDIT5 D8).
    if (pageTotal > 1) {
      items.push({ key: 'goto', glyph: '#', icon: 'right', label: 'Go to page…', onPress: () => setSheet('goto') })
    }

    items.push({ key: 'display', glyph: 'Aa', icon: 'type', label: 'Display', onPress: () => setSheet('display') })
    // Change look and theme without leaving the document — the same Appearance
    // screen as the board's ⋯ sheet.
    items.push({ key: 'look', glyph: '◐', icon: 'contrast', label: 'Appearance', onPress: () => setSheet('look') })

    /*
     * Reading behaviour, here because every look shares this menu (AUDIT5
     * D5, D8). Each label says what the setting is now.
     */
    const prefs = useReadingPrefs.getState()
    items.push(
      {
        key: 'awake',
        glyph: '☀',
        icon: 'sun',
        label: 'Keep screen on',
        toggle: keepAwakeOn,
        onPress: () => prefs.toggle('keepAwake'),
      },
      {
        key: 'zones',
        glyph: '⇆',
        icon: 'swipe',
        label: 'Tap edges to turn pages',
        toggle: tapZonesOn,
        onPress: () => prefs.toggle('tapZones'),
      },
      {
        key: 'rotation',
        glyph: '⟳',
        icon: 'restore',
        label: 'Lock rotation',
        toggle: rotationLockOn,
        onPress: () => prefs.toggle('rotationLocked'),
      },
    )
    return items
  }, [searchable, toc.length, pdfTextAvailable, setSearchOpen, setSheet, pageTotal, keepAwakeOn, tapZonesOn, rotationLockOn])

  const chromeStyle = useAnimatedStyle(() => ({
    opacity: chrome.value,
    transform: [{ translateY: (1 - chrome.value) * -12 }],
  }))

  const dotsStyle = useAnimatedStyle(() => ({
    opacity: chrome.value,
    transform: [{ translateY: (1 - chrome.value) * 12 }],
  }))

  if (!current) return null

  return (
    <View style={[styles.root, { backgroundColor: theme.bg }]}>
      <View style={styles.tapLayer}>
        <HorizontalPager
          files={files}
          index={index}
          onIndexChange={setIndex}
          progress={swipeProgress}
          onTap={toggleChrome}
          seeking={seeking}
          fullscreen={immersive}
          bars={bars}
        />
      </View>

      {/* One slot, whichever look draws it: Classic is a skin too (AUDIT5 E3). */}
      <Animated.View pointerEvents={chromeVisible ? 'auto' : 'none'} style={[styles.lookTop, chromeStyle]}>
        <slots.ReaderTop
          theme={theme}
          insetTop={insets.top}
          immersive={immersive}
          file={current}
          groupId={groupId}
          groupTitle={currentGroupTitle}
          index={index}
          count={files.length}
          onBack={onClose}
          onFile={() => setSheet('file')}
          onGroup={() => setSheet('group')}
          onMenu={() => setSheet('menu')}
        />
      </Animated.View>

      {/*
        Only while the chrome is up: the bar is part of the chrome, and leaving
        it on screen in immersive mode would contradict the one rule the reader
        has — tap and the document owns the screen.

        PDF gets the bar with a reason rather than a dead input. The affordance
        being visible-but-explained is the coherent state; silently finding
        nothing in a document that contains the word is not.
      */}
      {chromeVisible && searchOpen && current && (
        <SearchBar
          fileId={current.id}
          theme={theme}
          topOffset={barTop}
          /*
           * PDF search now runs on the pdfium text engine already in the build,
           * so the only remaining unsupported case is a build whose native
           * module is older than this JS — normal during development, since JS
           * arrives over Fast Refresh and native code does not.
           */
          unsupportedReason={
            current.format === 'pdf' && !pdfSearchAvailable
              ? 'PDF search needs a rebuild of the dev client'
              : undefined
          }
        />
      )}

      <ScrollPageIndicator
        fileId={current.id}
        topInset={immersive ? 0 : insets.top}
        bottomInset={immersive ? 0 : insets.bottom}
        rightInset={immersive ? 0 : insets.right}
        onSeekingChange={setSeeking}
      />

      <Animated.View
        pointerEvents={chromeVisible ? 'auto' : 'none'}
        style={[styles.lookBottom, dotsStyle]}
        onLayout={(e) => setBarBottom(Math.round(e.nativeEvent.layout.height))}
      >
        <slots.ReaderBottom
          theme={theme}
          insetBottom={insets.bottom}
          files={files}
          index={index}
          fileId={current.id}
          swipe={swipeProgress}
          onPickFile={setIndex}
          onSeekingChange={setSeeking}
        />
      </Animated.View>

      {/* Everything that opens over the page, so its glass has the page to show (Folio). */}
      <ReaderGlass open={sheet !== 'none'} theme={theme}>
        <JumpSheet
          visible={sheet === 'file'}
          theme={theme}
          files={files}
          index={index}
          groupId={groupId}
          groupTitle={currentGroupTitle}
          onPick={setIndex}
          onClose={() => setSheet('none')}
        />
        <GroupSheet
          visible={sheet === 'group'}
          theme={theme}
          groups={groups}
          counts={groupCounts}
          currentId={groupId}
          onPick={switchGroup}
          onClose={() => setSheet('none')}
        />

        {current.format === 'pdf' && (
          <PdfTextSheet
            visible={sheet === 'text'}
            uri={fileUri(current.storedName)}
            password={getPdfPassword(current.id)}
            page={currentPage}
            total={pageTotal}
            theme={theme}
            onClose={() => setSheet('none')}
          />
        )}

        <TocSheet
          visible={sheet === 'toc'}
          entries={toc}
          theme={theme}
          onSelect={(href) => requestHref(current.id, href)}
          onClose={() => setSheet('none')}
        />

        <TextPromptSheet
          visible={sheet === 'goto'}
          theme={theme}
          title={`Go to page (1–${pageTotal})`}
          initial={String(currentPage)}
          keyboardType="number-pad"
          submitLabel="Go"
          validate={(value) => {
            const n = Number(value)
            return Number.isInteger(n) && n >= 1 && n <= pageTotal ? null : `Enter a page from 1 to ${pageTotal}`
          }}
          onSubmit={(value) => {
            if (current) usePageNav.getState().requestJump(current.id, Number(value))
          }}
          onClose={() => setSheet('none')}
        />

        <DisplaySheet visible={sheet === 'display'} theme={theme} onClose={() => setSheet('none')} />

        {/*
          Anchored under the `⋯` button rather than presented as a sheet: these are
          secondary tools, and a full-width sheet for three of them reads as more
          consequential than they are.

          `right` matches the bar's own `paddingHorizontal`, so the card's edge
          lines up with the button's, and `top` clears the bar via the height
          the bar itself is built from.
        */}
        {/* The same Appearance screen as the board's ⋯ sheet, over the document. */}
        <AppearanceScreen visible={sheet === 'look'} onClose={() => setSheet('none')} />

        <PopoverMenu
          visible={sheet === 'menu'}
          items={menuItems}
          theme={theme}
          top={barTop}
          right={10 + insets.right}
          onClose={() => setSheet('none')}
        />
      </ReaderGlass>
    </View>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  tapLayer: { flex: 1 },
  lookTop: { position: 'absolute', top: 0, left: 0, right: 0 },
  lookBottom: { position: 'absolute', bottom: 0, left: 0, right: 0 },
})

/*
 * A default export as well as the named one.
 *
 * `React.lazy` resolves `.default`, and App.tsx loads this screen lazily so the
 * renderer graph — react-native-pdf, the WebView host, the viewer's template
 * literal, the EPUB and pagination modules — stays out of the startup bundle.
 * The named export is kept because it is what the rest of the codebase and the
 * tests refer to.
 */
export default ReaderScreen
