import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator,
  Alert,
  BackHandler,
  InteractionManager,
  Pressable,
  FlatList,
  StyleSheet,
  Text,
  View,
} from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { LayoutAnimationConfig } from 'react-native-reanimated'

import type { FileEntry, Group } from '../types'
import type { OpenRect } from '../ui/openTransition'
import { importFiles } from '../storage/files'
import { summaryMessage, type BulkImportSummary } from '../storage/bulkImportRules'
import type { ImportControl } from '../storage/bulkImport'
import { searchFiles, type SearchPage } from '../storage/db'
import { discardOldExports, discardPickedBackup, exportLibrary, importLibraryArchive } from '../storage/backup'
import { snapshotLibrary, useLibrary } from '../store/library'
import { useSelection } from '../store/selection'
import { forgetFile, getProgress, setProgress } from '../store/scroll'
import { shareLibraryFile } from '../storage/shareFile'
import { badgeOf, formatBytes } from '../storage/formats'
import { TextPromptSheet } from '../components/TextPromptSheet'
import { usePendingRemoval } from '../store/pendingRemoval'
import { openTarget, visibleResults } from '../store/searchTarget'
import {
  useFileCount,
  useGroupCounts,
  useGroupsSorted,
} from '../store/selectors'
import { setVisibleGroups, useBoardActivity } from '../store/boardActivity'
import { GroupRow } from '../components/GroupRow'
import type { SheetAction } from '../components/ActionSheet'
import { UndoToasts } from '../components/UndoToast'
import { NavBarScrim } from '../components/NavBarScrim'
import { MoveSheetContainer } from '../components/MoveSheet'
import { CardPreview } from '../components/CardPreview'
import { useTheme } from '../ui/theme'
import { LOOK_CHOICES, useSkin } from '../looks/registry'
import { CLASSIC_BOARD } from '../looks/classicBoard'

/** Appearance (look, colours, reading font), loaded on first open — see its header. */
const AppearanceScreen = lazy(() => import('./AppearanceScreen'))
import { cleanTitle } from '../looks/text'
import { useAppearance } from '../store/appearance'

/**
 * The 2-D board: groups stacked vertically, files arranged horizontally within
 * each group.
 *
 * The vertical axis is a `FlatList`; the rows inside it are plain
 * `ScrollView`s. Only one axis is virtualized, deliberately — the vertical one
 * is the only one that grows without bound, and nesting a virtualized list
 * inside another costs more in measurement complexity and gesture conflicts
 * than it saves.
 *
 * `FlatList` rather than FlashList: that dependency was removed rather than
 * left unused, since a native module nobody calls is real weight in the APK.
 * A row is not as cheap as it looks — every card carries an image instance and
 * two Reanimated shared values — so an unvirtualized board mounts all of that
 * on a cold start before anything is interactive.
 */

/** Up to six names, one per line, then an ellipsis. */
function listed(names: string[]): string {
  return names.slice(0, 6).join('\n') + (names.length > 6 ? '\n…' : '')
}

/**
 * What a file is, where, and how far into it the reader is (AUDIT5 D1).
 * An alert, because it is read once and dismissed, and every look has one.
 */
function showFileInfo(file: FileEntry): void {
  const group = useLibrary.getState().groups.find((g) => g.id === file.groupId)
  const progress = Math.round(getProgress(file.id))
  const lines = [
    `Type: ${badgeOf(file.storedName).label}`,
    `Size: ${formatBytes(file.size)}`,
    file.addedAt ? `Added: ${new Date(file.addedAt).toLocaleDateString()}` : '',
    group ? `Group: ${group.title}` : '',
    `Read: ${progress >= 100 ? 'finished' : progress > 0 ? `${progress}%` : 'not started'}`,
  ].filter(Boolean)
  Alert.alert(file.name, lines.join('\n'))
}

/**
 * Files below which the search field is hidden.
 *
 * One: shown as soon as there is anything to find (AUDIT5 D4). It was twelve,
 * on the reasoning that a small board is its own index, but a search field
 * that appears only later is one people never learn is there.
 */
const SEARCH_THRESHOLD = 1

/**
 * How long the search field waits before querying.
 *
 * `searchFiles` is a **blocking** FTS5 query on the JS thread, and it was wired
 * straight to `onChangeText` — one synchronous SQLite round trip per character,
 * on the thread that also has to paint the character. This is the one hot path
 * in the app that escaped the debouncing discipline applied everywhere else (a
 * 400ms window on the index write, a write mirror in `store/scroll`, a debounced
 * anchor report from the viewer).
 *
 * 120ms is below the ~150ms at which a delay starts to feel like lag, and long
 * enough that ordinary typing collapses ten queries into two or three.
 */
const SEARCH_DEBOUNCE_MS = 120

/**
 * Result rows per page.
 *
 * Eight was the old hard truncation and is the right *first* page: a search
 * field sits over the board, and a panel taller than this covers the thing the
 * user is searching in. It is now a page rather than a ceiling, so the
 * fifty-first result is reachable instead of merely counted.
 */
const SEARCH_PAGE = 8

/**
 * The empty result, shared.
 *
 * A fresh object here would be a new prop identity on every keystroke that
 * clears the field, re-rendering the memoised header for no change.
 */
const NO_RESULTS: SearchPage = { files: [], total: 0 }

/** Module scope, so the list never sees a new `keyExtractor` identity. */
function groupKey(group: Group): string {
  return group.id
}

type SheetState =
  | { kind: 'none' }
  | { kind: 'file'; file: FileEntry }
  | { kind: 'move'; file: FileEntry }
  /** Several selected files at once (AUDIT5 D1). */
  | { kind: 'moveMany'; ids: string[] }
  | { kind: 'group'; group: Group }
  | { kind: 'settings' }
  | { kind: 'newGroup' }
  | { kind: 'look' }

/** The board's vertical scroll offset, remembered while the board is unmounted for the reader. */
let boardOffset = 0

export function LibraryScreen({
  onOpenFile,
}: {
  /**
   * Opens a file. The rect, when present, is where the tapped card was — the
   * reader grows out of it. Paths with no card to measure (a search result, the
   * file menu) simply omit it and get a scale-and-fade instead.
   */
  onOpenFile: (file: FileEntry, rect?: OpenRect) => void
}) {
  const theme = useTheme()
  const insets = useSafeAreaInsets()
  /*
   * The optional look drawing the board (TASKS3). Undefined in Classic, and
   * every place it is read below falls back to exactly what Classic rendered
   * before looks existed.
   */
  const skin = useSkin()
  /*
   * A look draws the same sheets and search with its own layout and type
   * (looks/sheets.tsx). In Classic these are exactly ActionSheet and
   * LibrarySearch.
   */
  /*
   * Every board slot, from the look or from Classic's own skin (AUDIT5 E3).
   * `skin` stays for what is genuinely look-only (a sheet's subtitle); the
   * structure renders through `slots`, so it exists once.
   */
  const slots = skin ?? CLASSIC_BOARD
  const Sheet = slots.Sheet
  const Search = slots.Search
  const storedLook = useAppearance((s) => s.look)

  const load = useLibrary((s) => s.load)
  const reload = useLibrary((s) => s.reload)
  const loaded = useLibrary((s) => s.loaded)
  const addGroup = useLibrary((s) => s.addGroup)
  const addFiles = useLibrary((s) => s.addFiles)
  const removeGroup = useLibrary((s) => s.removeGroup)
  const restoreGroup = useLibrary((s) => s.restoreGroup)
  const moveFileToGroup = useLibrary((s) => s.moveFileToGroup)

  const queueRemoval = usePendingRemoval((s) => s.queue)
  /** Files inside their undo window — search must neither list nor open them. */
  const hiddenIds = usePendingRemoval((s) => s.hiddenIds)
  const queueGroupRemoval = usePendingRemoval((s) => s.queueGroup)
  const resumeInterrupted = usePendingRemoval((s) => s.resumeInterrupted)

  const groups = useGroupsSorted()
  /*
   * Counts come from `groupOrder`, which is O(1) per group. These used to be
   * `files.filter(...)` per row — the O(groups x files) pattern that made
   * renaming a group re-scan the whole library on every keystroke.
   */
  const groupCounts = useGroupCounts()
  const fileCount = useFileCount()

  /*
   * Where the empty state's "add files" lands.
   *
   * `load()` guarantees at least one group exists, so this is only ever
   * undefined for the frame before the store settles — and the empty state is
   * not rendered then either, since `loaded` gates the whole screen.
   */
  const firstGroupId = groups[0]?.id ?? ''

  /*
   * The move sheet's preview covers are deliberately **not** selected here.
   *
   * They used to be, on the reasoning that a per-row version would be worse —
   * which is true, and did not justify running the selector when the sheet is
   * shut. `useGroupPreviews` walks every group on every store update, and the
   * sheet is closed almost always, so `MoveSheetContainer` owns that call now
   * and only while it is mounted. The sheet itself stays presentational.
   */

  /*
   * Library search: the query and its results.
   *
   * Results are held here rather than derived in a selector because they come
   * from SQLite, not from the store — FTS5 answers from its own index, which is
   * the point (a `LIKE` scan over the store would be the full-table scan this
   * replaces).
   */
  const [searchQuery, setSearchQuery] = useState('')
  const [results, setResults] = useState<SearchPage>(NO_RESULTS)

  /*
   * How many rows the user has asked for, in pages.
   *
   * Reset to 1 on every new query — "show more" is an answer about the query
   * that was on screen when it was pressed, and carrying it into the next one
   * would open a refined search already expanded.
   */
  const [pages, setPages] = useState(1)

  /*
   * `FlatList` captures this on mount and throws if the identity changes, so
   * both this and the config below must be stable for the life of the screen.
   */
  const onViewableItemsChanged = useRef(
    ({ viewableItems }: { viewableItems: Array<{ key?: string | null }> }) => {
      const ids = new Set<string>()
      for (const item of viewableItems) {
        if (item.key) ids.add(item.key)
      }
      /*
       * Published for the cover factory's priority, which now lives at the app
       * root (see `store/boardActivity`). A module variable, not state: it is
       * written on every scroll settle and read only when a capture slot opens.
       */
      setVisibleGroups(ids)
    },
  ).current

  const viewabilityConfig = useRef({
    /*
     * A row counts as visible once half of it is, and immediately.
     *
     * A row is nearly a screen tall, so a stricter threshold would mean the row
     * being scrolled toward is not "visible" until it has almost arrived — by
     * which point prioritising its covers is too late to matter. No minimum
     * view time for the same reason: this only orders a queue, so a row seen
     * briefly costs nothing to have prioritised.
     */
    itemVisiblePercentThreshold: 50,
    minimumViewTime: 0,
  }).current

  /*
   * Where the board was scrolled to, kept across the reader.
   *
   * The board unmounts while a file is open, so it used to come back at the
   * top every time — and now that it is drawn underneath the closing reader,
   * the reader would fold back towards a card that was no longer there. The
   * offset lives at module scope (it must outlive this component) and is put
   * back on the first layout, before anything is seen.
   */
  const listRef = useRef<FlatList<Group>>(null)
  const restored = useRef(false)
  const rememberOffset = useCallback((e: { nativeEvent: { contentOffset: { y: number } } }) => {
    boardOffset = e.nativeEvent.contentOffset.y
  }, [])
  const restoreOffset = useCallback(() => {
    if (restored.current) return
    restored.current = true
    if (boardOffset > 0) listRef.current?.scrollToOffset({ offset: boardOffset, animated: false })
  }, [])

  const [sheet, setSheet] = useState<SheetState>({ kind: 'none' })
  /** Whether the Appearance screen has been opened yet (it is lazy; see below). */
  const [appearanceMounted, setAppearanceMounted] = useState(false)
  const [importing, setImporting] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  /** Progress text while a folder or ZIP is imported as a group; null otherwise. */
  const [bulk, setBulk] = useState<string | null>(null)
  const bulkControl = useRef<ImportControl | null>(null)

  /*
   * Tell the root-level cover factory when the board is mid-import or
   * mid-backup, so it stands down exactly as it did when it lived here.
   * Cleared on unmount, so a board torn down mid-import cannot leave it parked.
   */
  const setBoardBusy = useBoardActivity((s) => s.setBusy)
  useEffect(() => {
    setBoardBusy(importing || busy !== null || bulk !== null)
  }, [importing, busy, bulk, setBoardBusy])
  useEffect(() => () => setBoardBusy(false), [setBoardBusy])

  /*
   * Back does nothing while an import, backup or restore runs
   * ([AUDIT5 A7](../../AUDIT5.md)). The overlay below takes every touch, and
   * back is the one way past it: on the board it sends the app to the
   * background mid-operation. A bulk import has its own Cancel.
   */
  useEffect(() => {
    if (!importing && busy === null) return
    const sub = BackHandler.addEventListener('hardwareBackPress', () => true)
    return () => sub.remove()
  }, [importing, busy])

  /*
   * The file the move sheet is acting on, held outside `sheet`.
   *
   * `MoveSheet` closes *before* it reports the chosen destination — a frame
   * later, via `requestAnimationFrame`, so the move does not re-render the
   * board mid-slide. By then `sheet` is already `{ kind: 'none' }`, so reading
   * the file back out of it would find nothing and the move would silently do
   * nothing at all. A ref written while the sheet is open survives that gap.
   *
   * Declared after `sheet` rather than beside the other derived values: it
   * reads that state during render, so an earlier declaration would be a
   * temporal dead zone reference.
   */
  const moveTargetRef = useRef<FileEntry | null>(null)
  if (sheet.kind === 'move') moveTargetRef.current = sheet.file

  /*
   * The files a multi-select move acts on, held in refs for the same reason as
   * `moveTargetRef`: the sheet closes before it reports the destination. The
   * subject is what the sheet shows: "N files", with their group disabled when
   * they all share one.
   */
  const moveManyRef = useRef<string[]>([])
  const moveManySubjectRef = useRef<{ current: FileEntry | null; label?: string }>({ current: null })
  if (sheet.kind === 'moveMany') {
    const { filesById } = useLibrary.getState()
    const picked = sheet.ids.map((id) => filesById[id]).filter((e): e is FileEntry => Boolean(e))
    const shared = picked.every((f) => f.groupId === picked[0]?.groupId) ? (picked[0]?.groupId ?? '') : ''
    moveManySubjectRef.current = {
      current: picked[0] ? { ...picked[0], groupId: shared } : null,
      label: `${picked.length} file${picked.length === 1 ? '' : 's'}`,
    }
  }
  const moveManySubject = moveManySubjectRef.current

  useEffect(() => {
    void load()
  }, [load])

  /*
   * Finish any removal the previous run started but could not complete, once
   * the library is in memory for it to act on.
   *
   * Gated on `loaded` rather than chained off `load()`: the store dedupes
   * concurrent loads by returning a shared promise, so awaiting it here is not
   * a reliable "the files are now in state" signal.
   */
  useEffect(() => {
    if (loaded) resumeInterrupted()
  }, [loaded, resumeInterrupted])

  /*
   * Backup copies the share sheet has long finished with
   * ([AUDIT5 A9](../../AUDIT5.md)). After the first frames: it lists the cache
   * directory, which nothing on screen is waiting for.
   */
  useEffect(() => {
    if (!loaded) return
    const task = InteractionManager.runAfterInteractions(() => discardOldExports())
    return () => task.cancel()
  }, [loaded])

  /*
   * Backgrounding is handled by `useAppLifecycle` in App.tsx, not here.
   *
   * It used to live in this component, which was a data-loss bug: this screen
   * unmounts while the reader is open, so "open a file, press Home, process
   * killed" ran no flush, no removal commit and no cache release. The handler
   * has to outlive any one screen, so it is mounted at the root.
   */

  /**
   * The pending debounced query, so it can be cancelled.
   *
   * A ref rather than state: nothing renders from it, and it is written on
   * every keystroke — as state that would be a second re-render per character,
   * which is the cost this debounce exists to remove.
   */
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  /*
   * Typing is immediate; querying is not.
   *
   * `setSearchQuery` stays synchronous so the field never lags behind the
   * keyboard — the input is controlled, so deferring it would drop characters.
   * Only `searchFiles` is delayed, because it is a blocking FTS5 query on the
   * JS thread and was running once per character.
   *
   * An empty query clears **immediately** and cancels anything pending. A field
   * the user has just emptied that still shows the previous results reads as a
   * bug, and it is also the one case where the work is free.
   */
  const runSearch = useCallback((text: string) => {
    setSearchQuery(text)
    setPages(1)

    if (searchTimer.current) {
      clearTimeout(searchTimer.current)
      searchTimer.current = null
    }

    if (!text.trim()) {
      setResults(NO_RESULTS)
      return
    }

    searchTimer.current = setTimeout(() => {
      searchTimer.current = null
      setResults(searchFiles(text))
    }, SEARCH_DEBOUNCE_MS)
  }, [])

  /*
   * Widen the query by one page.
   *
   * Re-queries rather than paging with an OFFSET. FTS5 ranking is stable for a
   * fixed query, so asking for the first `n * PAGE` rows returns the same rows
   * in the same order plus the next ones — while an OFFSET page would have to
   * be concatenated onto results the user might meanwhile have invalidated by
   * deleting a file. Re-querying is one indexed read and cannot desynchronise.
   *
   * Read through the ref so this does not change identity per keystroke: it is
   * a dependency of the memoised header, which the search field lives in.
   */
  const queryRef = useRef(searchQuery)
  queryRef.current = searchQuery

  const showMore = useCallback(() => {
    setPages((n) => {
      const next = n + 1
      const want = next * SEARCH_PAGE
      const text = queryRef.current
      /*
       * Only re-query when the page runs past the rows already in hand.
       *
       * The first query fetches `searchFiles`' default limit, which is several
       * pages' worth — so the early presses are pure state changes and cost
       * nothing. Querying on every press would put a synchronous SQLite read
       * on a tap that already has the answer.
       */
      if (want > results.files.length && text.trim()) setResults(searchFiles(text, want))
      return next
    })
  }, [results.files.length])

  /*
   * What search shows and opens, checked against the store (`searchTarget.ts`).
   *
   * SQLite keeps a removed file's row until its undo window closes, so without
   * the filter a just-removed file was listed — and opening it fell back to the
   * first file of its group. The tapped entry is also swapped for the store's,
   * so a file moved since the query opens in the group it is in now.
   */
  const shownResults = useMemo(() => visibleResults(results, hiddenIds), [results, hiddenIds])

  const openSearchResult = useCallback(
    (file: FileEntry) => {
      const target = openTarget(file, useLibrary.getState().filesById, usePendingRemoval.getState().hiddenIds)
      if (target) onOpenFile(target)
    },
    [onOpenFile],
  )

  /*
   * Cancel a query that is still pending when the screen goes away.
   *
   * The board unmounts whenever a file is opened, so without this a keystroke
   * immediately before a tap would fire `setResults` on an unmounted component
   * — and, more to the point, run a blocking SQLite query during the reader's
   * opening animation.
   */
  useEffect(() => {
    return () => {
      if (searchTimer.current) clearTimeout(searchTimer.current)
    }
  }, [])

  /*
   * `groupCounts` and `importing`, readable without being dependencies.
   *
   * `handleAddFiles` is passed to every mounted row, so its identity decides
   * whether `GroupRow`'s `memo()` does anything at all. Depending on
   * `groupCounts` — which changes on *every* library mutation — and on
   * `importing` would mint a new function on each, defeating the memo exactly
   * when the board is busiest.
   *
   * Both are only ever read at the moment of a tap, never during render, so a
   * ref is the correct shape: the handler sees the current value without the
   * component having to re-declare it. Assigned during render rather than in an
   * effect so a tap in the same frame as an import cannot read a stale count.
   */
  const groupCountsRef = useRef(groupCounts)
  groupCountsRef.current = groupCounts
  const importingRef = useRef(importing)
  importingRef.current = importing

  const handleAddFiles = useCallback(
    async (groupId: string) => {
      if (importingRef.current) return
      /*
       * Refuse an import with no destination.
       *
       * `load()` guarantees a starter group, so this is unreachable in practice
       * — but the empty state passes `groups[0]?.id ?? ''`, and importing into
       * a group id that does not exist would write entries the board can never
       * show: `groupOrder` has no row for them, so the files would be on disk,
       * in the index, and invisible.
       */
      if (!groupId) return
      setImporting(true)
      try {
        const startOrder = groupCountsRef.current[groupId] ?? 0
        const result = await importFiles(groupId, startOrder, {
          existing: () => {
            const hidden = usePendingRemoval.getState().hiddenIds
            return Object.values(useLibrary.getState().filesById).filter((f) => !hidden.has(f.id))
          },
          confirmDuplicates: (names) =>
            new Promise<boolean>((resolve) => {
              Alert.alert(
                names.length === 1 ? 'Already in your library' : `${names.length} files are already in your library`,
                `${listed(names)}\n\nAdd ${names.length === 1 ? 'it' : 'them'} again?`,
                [
                  { text: 'Skip', style: 'cancel', onPress: () => resolve(false) },
                  { text: 'Add again', onPress: () => resolve(true) },
                ],
                { cancelable: true, onDismiss: () => resolve(false) },
              )
            }),
        })
        if (result.entries.length) addFiles(result.entries)
        /*
         * One summary for everything that did not come in (AUDIT5 D3): types
         * StackRead cannot open, and files too large to open, said now rather
         * than at the first tap.
         */
        const problems = [
          result.skipped.length ? `Not supported:\n${listed(result.skipped)}` : '',
          result.tooLarge.length ? `Too large to open:\n${listed(result.tooLarge)}` : '',
        ].filter(Boolean)
        if (problems.length) Alert.alert('Some files were not added', problems.join('\n\n'))
      } catch (err) {
        Alert.alert('Import failed', String(err))
      } finally {
        setImporting(false)
      }
    },
    // Genuinely stable: `addFiles` is a Zustand action and never changes
    // identity, and the two values that do are read through refs above. This
    // function is created once for the life of the screen, which is what makes
    // the rows' `memo()` real rather than decorative.
    [addFiles],
  )

  /*
   * The row callbacks, hoisted so `GroupRow`'s `memo()` can actually hold.
   *
   * These were inline arrows inside `renderItem`, which allocated three fresh
   * functions per row per render — so every shallow prop comparison failed and
   * every mounted row re-rendered on every parent state change: each search
   * keystroke, each sheet open or close, each import, each `busy` toggle. The
   * memo was there the whole time and did nothing.
   *
   * `setSheet` is a `useState` setter and is stable by contract, so all three
   * of these are created once.
   */
  const handleFileMenu = useCallback((file: FileEntry) => setSheet({ kind: 'file', file }), [])

  /*
   * A tap on a card opens it, or, while selecting, picks it (AUDIT5 D1).
   * Read from the store at the moment of the tap, so this keeps one identity
   * and the rows' memo holds.
   */
  const openOrSelect = useCallback(
    (file: FileEntry, rect?: OpenRect) => {
      const selection = useSelection.getState()
      if (selection.active) selection.toggle(file.id)
      else onOpenFile(file, rect)
    },
    [onOpenFile],
  )
  const selecting = useSelection((s) => s.active)
  const selectedCount = useSelection((s) => s.ids.size)
  const clearSelection = useSelection((s) => s.clear)
  // Back leaves selection mode before it does anything else.
  useEffect(() => {
    if (!selecting) return
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      clearSelection()
      return true
    })
    return () => sub.remove()
  }, [selecting, clearSelection])
  // A selection does not outlive the board.
  useEffect(() => () => useSelection.getState().clear(), [])

  /** A rename in progress (AUDIT5 D1, D2); null when none. */
  const [prompt, setPrompt] = useState<
    { kind: 'file'; file: FileEntry } | { kind: 'group'; group: Group } | null
  >(null)

  /** The card being previewed (held, then released without a drag), or null. */
  const [previewId, setPreviewId] = useState<string | null>(null)
  const handlePreview = useCallback((fileId: string) => setPreviewId(fileId), [])
  const closePreview = useCallback(() => setPreviewId(null), [])

  const handleGroupMenu = useCallback((group: Group) => setSheet({ kind: 'group', group }), [])

  const handleRowAddFiles = useCallback(
    (groupId: string) => void handleAddFiles(groupId),
    [handleAddFiles],
  )

  // Header and footer callbacks, hoisted for the same reason as the row's: as
  // inline arrows they gave the memoised elements below a new dependency every
  // render, which would have made memoising them pointless.
  const openSettings = useCallback(() => setSheet({ kind: 'settings' }), [])

  const addGroupRow = useCallback(() => addGroup(), [addGroup])
  const openNewGroupMenu = useCallback(() => setSheet({ kind: 'newGroup' }), [])

  /*
   * Import a folder or a ZIP as a new group (`storage/bulkImport`).
   *
   * The module is loaded on first use: it carries the ZIP inflater, and
   * nothing about it belongs in the startup graph. The overlay is the board's
   * own import overlay plus a Cancel — a 500-file folder is minutes, not a
   * moment — and a cancel removes everything copied so far.
   */
  const runBulkImport = useCallback(
    async (label: string, task: (control: ImportControl) => Promise<BulkImportSummary>) => {
      const control: ImportControl = {
        cancelled: false,
        onProgress: (done, total) =>
          setBulk(total ? `Importing ${done} of ${total}…` : `Unpacking… ${done} file${done === 1 ? '' : 's'}`),
      }
      bulkControl.current = control
      setBulk(label)
      try {
        const summary = await task(control)
        const detail = summaryMessage(summary)
        if (summary.added === 0) {
          Alert.alert('Nothing imported', `No files StackRead can open were found.${detail ? `\n\n${detail}` : ''}`)
        } else {
          Alert.alert(
            `Added ${summary.added} file${summary.added === 1 ? '' : 's'}`,
            `New group: “${summary.groupTitle}”${detail ? `\n\n${detail}` : ''}`,
          )
        }
      } catch (err) {
        const name = err instanceof Error ? err.name : ''
        if (name === 'ImportCancelled') return
        if (name === 'ImportLimitError') Alert.alert('Import stopped', (err as Error).message)
        else Alert.alert('Import failed', 'This couldn’t be read. Nothing was added.')
      } finally {
        bulkControl.current = null
        setBulk(null)
      }
    },
    [],
  )

  const handleImportFolder = useCallback(async () => {
    if (importingRef.current || bulkControl.current) return
    try {
      const { pickFolder, importFolder } = await import('../storage/bulkImport')
      const folder = await pickFolder()
      if (!folder) return
      await runBulkImport('Reading folder…', (control) => importFolder(folder, control))
    } catch (err) {
      Alert.alert('Import failed', err instanceof Error ? err.message : String(err))
    }
  }, [runBulkImport])

  const handleImportZip = useCallback(async () => {
    if (importingRef.current || bulkControl.current) return
    try {
      const { pickZip, importZip } = await import('../storage/bulkImport')
      const zip = await pickZip()
      if (!zip) return
      await runBulkImport('Unpacking…', (control) => importZip(zip.uri, zip.name, control))
    } catch (err) {
      Alert.alert('Import failed', err instanceof Error ? err.message : String(err))
    }
  }, [runBulkImport])

  const cancelBulkImport = useCallback(() => {
    if (bulkControl.current) bulkControl.current.cancelled = true
    setBulk('Cancelling…')
  }, [])

  const newGroupActions = useCallback(
    (): SheetAction[] => [
      { key: 'empty', label: 'New group', icon: 'plus', detail: 'Name it now, add files whenever.', onPress: addGroupRow },
      { key: 'folder', label: 'Import folder as group…', icon: 'folder', detail: 'Every file inside becomes a card, subfolders included.', onPress: () => void handleImportFolder() },
      { key: 'zip', label: 'Import ZIP as group…', icon: 'zip', detail: 'Unpacked into a new group — up to 1,000 files.', onPress: () => void handleImportZip() },
    ],
    [addGroupRow, handleImportFolder, handleImportZip],
  )

  const addToFirstGroup = useCallback(
    () => void handleAddFiles(firstGroupId),
    [handleAddFiles, firstGroupId],
  )

  const handleExport = useCallback(async () => {
    setBusy('Building backup…')
    try {
      const Sharing = await import('expo-sharing')
      // From memory, not the database: see `snapshotLibrary`.
      const result = await exportLibrary(snapshotLibrary())

      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(result.uri, {
          mimeType: 'application/zip',
          dialogTitle: 'Save StackRead backup',
        })
      } else {
        Alert.alert('Backup ready', `Saved to:
${result.uri}`)
      }
    } catch (err) {
      Alert.alert('Export failed', err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(null)
    }
  }, [])

  const handleRestore = useCallback(async () => {
    try {
      const DocumentPicker = await import('expo-document-picker')
      const picked = await DocumentPicker.getDocumentAsync({
        /*
         * Every type a .zip is labelled with ([AUDIT5 A10](../../AUDIT5.md)).
         * File providers label files by their own rules; Drive and some file
         * managers report a backup as `x-zip-compressed` or `octet-stream`,
         * and with `application/zip` alone it could not be picked. The restore
         * validates the archive's contents whatever it is called.
         */
        type: ['application/zip', 'application/x-zip-compressed', 'application/octet-stream'],
        // A local copy, because the restore streams it through a file handle.
        // Deleted below whatever happens next (AUDIT5 A9).
        copyToCacheDirectory: true,
      })
      if (picked.canceled || !picked.assets[0]) return

      const asset = picked.assets[0]

      // Restoring replaces everything, so make that explicit before doing it.
      Alert.alert(
        'Replace your library?',
        'Restoring will remove the files currently in StackRead and replace them with the contents of this backup.',
        [
          { text: 'Cancel', style: 'cancel', onPress: () => discardPickedBackup(asset.uri) },
          {
            text: 'Replace',
            style: 'destructive',
            onPress: () => {
              void (async () => {
                setBusy('Restoring…')
                try {
                  const result = await importLibraryArchive(asset.uri)
                  await reload()
                  Alert.alert(
                    'Library restored',
                    `${result.files} file(s) in ${result.groups} group(s).`,
                  )
                } catch (err) {
                  Alert.alert('Restore failed', err instanceof Error ? err.message : String(err))
                } finally {
                  discardPickedBackup(asset.uri)
                  setBusy(null)
                }
              })()
            },
          },
        ],
        // Dismissed without a choice (back, or a tap outside) is a cancel too.
        { cancelable: true, onDismiss: () => discardPickedBackup(asset.uri) },
      )
    } catch (err) {
      Alert.alert('Restore failed', err instanceof Error ? err.message : String(err))
    }
  }, [reload])

  const settingsActions = useCallback(
    (): SheetAction[] => [
      /*
       * The way in to the looks: the Appearance screen (TASKS3 L2) — look,
       * colours and reading font — which replaced a plain list of look names.
       */
      {
        key: 'look',
        label: 'Appearance…',
        icon: 'palette',
        meta: LOOK_CHOICES.find((c) => c.look === storedLook)?.label,
        onPress: () => {
          setAppearanceMounted(true)
          setSheet({ kind: 'look' })
        },
      },
      { key: 'export', label: 'Back up library…', icon: 'upload', onPress: () => void handleExport() },
      { key: 'restore', label: 'Restore from backup…', icon: 'restore', onPress: () => void handleRestore() },
    ],
    [handleExport, handleRestore, storedLook],
  )


  const fileActions = useCallback(
    (file: FileEntry): SheetAction[] => {
      /*
       * The file's neighbours in its row, as the row shows them: files in their
       * undo window are left out, as the row leaves them out. "Move left/right"
       * is the way to reorder without a drag, for TalkBack and for anyone who
       * finds long-press-and-drag fiddly (AUDIT5 D11).
       */
      const hidden = usePendingRemoval.getState().hiddenIds
      const row = (useLibrary.getState().groupOrder[file.groupId] ?? []).filter((id) => !hidden.has(id))
      const at = row.indexOf(file.id)
      const moveTo = (targetId: string | undefined) => {
        if (targetId) useLibrary.getState().reorderWithinGroup(file.groupId, file.id, targetId)
      }
      const progress = getProgress(file.id)

      const actions: SheetAction[] = [
        { key: 'open', label: 'Open', icon: 'open', onPress: () => onOpenFile(file) },
        { key: 'rename', label: 'Rename…', icon: 'edit', onPress: () => setPrompt({ kind: 'file', file }) },
        { key: 'move', label: 'Move to group…', icon: 'move', onPress: () => setSheet({ kind: 'move', file }) },
      ]
      if (at > 0) actions.push({ key: 'left', label: 'Move left', icon: 'arrowLeft', onPress: () => moveTo(row[at - 1]) })
      if (at >= 0 && at < row.length - 1) {
        actions.push({ key: 'right', label: 'Move right', icon: 'arrowRight', onPress: () => moveTo(row[at + 1]) })
      }
      actions.push(
        {
          key: 'share',
          label: 'Share or open in…',
          icon: 'share',
          onPress: () => {
            shareLibraryFile(file).catch((err: unknown) =>
              Alert.alert('Couldn’t share this file', err instanceof Error ? err.message : String(err)),
            )
          },
        },
        { key: 'info', label: 'File info', icon: 'info', onPress: () => showFileInfo(file) },
        progress >= 100
          ? { key: 'progress', label: 'Mark as unread', icon: 'refresh', onPress: () => forgetFile(file.id) }
          : progress > 0
            ? {
                key: 'progress',
                label: 'Start over',
                icon: 'refresh',
                // Position, progress and zoom: the file opens at its start.
                onPress: () => forgetFile(file.id),
              }
            : { key: 'progress', label: 'Mark as finished', icon: 'check', onPress: () => setProgress(file.id, 100) },
        { key: 'select', label: 'Select…', icon: 'select', onPress: () => useSelection.getState().start(file.id) },
        {
          key: 'remove',
          icon: 'trash',
          label: 'Remove',
          destructive: true,
          onPress: () => queueRemoval(file),
        },
      )
      return actions
    },
    [onOpenFile, queueRemoval],
  )

  /** Removes every selected file in one undoable batch (AUDIT5 D1). */
  const removeSelected = useCallback(() => {
    const { ids } = useSelection.getState()
    const { filesById } = useLibrary.getState()
    const entries = [...ids].map((id) => filesById[id]).filter((e): e is FileEntry => Boolean(e))
    useSelection.getState().clear()
    if (!entries.length) return
    // One batch, one toast, one undo. The files stay in the store, hidden,
    // so the undo has nothing to rebuild.
    queueGroupRemoval(entries, `Removed ${entries.length} file${entries.length === 1 ? '' : 's'}`, () => {})
  }, [queueGroupRemoval])

  /*
   * The destination picker is `MoveSheet`, not an `ActionSheet` of titles.
   *
   * It moved out because picking a destination is a spatial question — this is
   * the only path that changes a file's group, and a list of titles flattens
   * the board at exactly the moment the user is reasoning about it. The rule it
   * enforces is unchanged: the current group is listed but disabled, so a move
   * is always deliberate.
   */

  /**
   * Deletes a group and everything in it, undoably.
   *
   * The bug this replaces: the handler was `removeGroup(group.id)`, which drops
   * the entries from the index and nothing else. The comment in the store said
   * "callers delete the bytes"; this caller never did. So the files stayed on
   * disk — unreferenced, invisible, and reclaimed only by `pruneOrphans`, which
   * runs at most once a day and refuses to run on an empty library. Deleting
   * your last group stranded them indefinitely, while the dialog said they were
   * deleted.
   *
   * Routed through `pendingRemoval` rather than a `deleteFromLibrary` loop, so
   * it inherits the three things that path already gets right: the undo window,
   * the durable MMKV record that survives a process kill, and the id-keyed
   * cache invalidation. Deleting a dozen files at once is where an undo matters
   * most, and this was the only deletion in the app that had none.
   *
   * Order matters. The files are queued *first*, so they are hidden and
   * scheduled before the row disappears; `removeGroup` then takes the row. Undo
   * reverses it — the row comes back before the files are unhidden, so a file
   * is never a member of a group that does not exist.
   */
  const handleDeleteGroup = useCallback(
    (group: Group) => {
      const { groupOrder, filesById } = useLibrary.getState()
      const { hiddenIds } = usePendingRemoval.getState()

      /*
       * Files already inside their own undo window are skipped.
       *
       * They are hidden and scheduled for deletion by a removal the user made
       * separately, so including them would put them in this batch's undo
       * closure — and undoing the *group* would then resurrect a file they had
       * deleted on purpose, which is not something they asked for and not
       * something the toast said.
       */
      const entries = (groupOrder[group.id] ?? [])
        .map((id) => filesById[id])
        .filter((e): e is FileEntry => Boolean(e) && !hiddenIds.has(e.id))

      const order = group.order

      if (entries.length) {
        queueGroupRemoval(
          entries,
          `Removed “${group.title}” and ${entries.length} file(s)`,
          () => {
            // Rebuild the row, then put the files back where they were. The
            // group keeps its id, so the entries' `groupId` still points at it
            // and membership is restored by re-adding them in order.
            restoreGroup({ ...group, order })
            addFiles(entries)
          },
        )
      }

      removeGroup(group.id)
    },
    [addFiles, queueGroupRemoval, removeGroup, restoreGroup],
  )

  const groupActions = useCallback(
    (group: Group): SheetAction[] => {
      /*
       * The count the user is shown must be the count that gets deleted.
       *
       * `groupCounts` deliberately includes files inside their own undo window,
       * which is right for "how big is this row" and wrong here: those files
       * are already being removed and `handleDeleteGroup` skips them, so
       * counting them would promise to delete more than this action does.
       */
      const hidden = usePendingRemoval.getState().hiddenIds
      const ids = useLibrary.getState().groupOrder[group.id] ?? []
      const count = ids.reduce((n, id) => (hidden.has(id) ? n : n + 1), 0)
      const sorted = [...groups].sort((a, b) => a.order - b.order)
      const position = sorted.findIndex((g) => g.id === group.id)
      const { moveGroup, sortGroup } = useLibrary.getState()
      return [
        {
          key: 'add',
          icon: 'filePlus',
          label: 'Add files…',
          onPress: () => void handleAddFiles(group.id),
        },
        /*
         * Rename and reorder, where people look for them (AUDIT5 D2). Rename
         * was only a tap on the title, which nobody discovers and anyone can
         * trigger while scrolling; the order of rows could not be changed at
         * all. The title tap stays, as a shortcut.
         */
        { key: 'rename', icon: 'edit', label: 'Rename…', onPress: () => setPrompt({ kind: 'group', group }) },
        {
          key: 'up',
          icon: 'arrowUp',
          label: 'Move up',
          disabled: position <= 0,
          onPress: () => moveGroup(group.id, -1),
        },
        {
          key: 'down',
          icon: 'arrowDown',
          label: 'Move down',
          disabled: position < 0 || position >= sorted.length - 1,
          onPress: () => moveGroup(group.id, 1),
        },
        { key: 'sortName', icon: 'sort', label: 'Sort by name', disabled: count < 2, onPress: () => sortGroup(group.id, 'name') },
        {
          key: 'sortAdded',
          icon: 'sort',
          label: 'Sort by newest',
          disabled: count < 2,
          onPress: () => sortGroup(group.id, 'added'),
        },
        {
          key: 'delete',
          icon: 'trash',
          label: count ? `Delete group and ${count} file(s)` : 'Delete group',
          destructive: true,
          onPress: () => {
            /*
             * The last group says why it stays, instead of being greyed out
             * with no reason given (AUDIT5 D10): the board needs a row for new
             * files to land in.
             */
            if (groups.length <= 1) {
              Alert.alert(
                'Keep at least one group',
                'New files need a group to go into. Add another group first, or remove the files in this one from their own menus.',
              )
              return
            }
            Alert.alert(
              'Delete group?',
              count
                ? `“${group.title}” and its ${count} file(s) will be deleted.`
                : `“${group.title}” will be deleted.`,
              [
                { text: 'Cancel', style: 'cancel' },
                {
                  text: 'Delete',
                  style: 'destructive',
                  onPress: () => handleDeleteGroup(group),
                },
              ],
            )
          },
        },
      ]
    },
    [groups.length, handleAddFiles, handleDeleteGroup],
  )

  /*
   * `renderItem`, memoised.
   *
   * Stabilising the three callbacks above is necessary but not sufficient: an
   * inline `renderItem` is itself a new function every render, and `FlatList`
   * treats a changed `renderItem` as a reason to re-render its rows regardless
   * of what the row props compare to. Both halves have to be stable for the
   * `memo()` to pay.
   *
   * Every dependency here is now stable for the life of the screen, so this is
   * created once — `theme` being the one that can legitimately change, on a
   * light/dark switch, which is exactly when the rows *should* re-render.
   */
  const renderGroup = useCallback(
    ({ item: group }: { item: Group }) => (
      <GroupRow
        group={group}
        theme={theme}
        onOpenFile={openOrSelect}
        onFileMenu={handleFileMenu}
        onAddFiles={handleRowAddFiles}
        onGroupMenu={handleGroupMenu}
        onPreviewFile={handlePreview}
        skin={slots}
      />
    ),
    [theme, openOrSelect, handleFileMenu, handleRowAddFiles, handleGroupMenu, handlePreview, slots],
  )

  /*
   * The list's own object props, hoisted for the same reason.
   *
   * An inline style object and inline JSX are a fresh identity per render, so
   * they re-render the header and footer on every parent state change — the
   * header holds the search field, which is the one thing on screen that must
   * not be disturbed while it is being typed into.
   */
  const listContentStyle = useMemo(
    () => ({ paddingTop: insets.top + 12, paddingBottom: insets.bottom + 96 }),
    [insets.top, insets.bottom],
  )

  /*
   * The header, memoised on what it actually shows.
   *
   * This is the one that matters most: it holds the search field, and as inline
   * JSX it was re-created on every parent state change — including the
   * `setSearchQuery` that each keystroke causes. Its dependencies are now the
   * values it renders, so typing re-creates it (it must: `searchQuery` and
   * `results` are its own props) while an import or a sheet toggle does not.
   */
  const listHeader = useMemo(
    () => (
      <View style={slots.headerStyle}>
        <slots.BoardHeader theme={theme} fileCount={fileCount} groupCount={groups.length} onMenu={openSettings} />
        {/*
          The board teaches itself while it is empty. Gated on files rather than
          groups: `load()` always invents a starter group, so "no groups" is a
          state the user never reaches.
        */}
        {fileCount === 0 && <slots.Empty theme={theme} onAddFiles={addToFirstGroup} onImport={openNewGroupMenu} />}
        {fileCount >= SEARCH_THRESHOLD && (
          <Search
            query={searchQuery}
            results={shownResults}
            limit={pages * SEARCH_PAGE}
            theme={theme}
            onQueryChange={runSearch}
            onShowMore={showMore}
            onOpenFile={openSearchResult}
          />
        )}
      </View>
    ),
    [
      theme,
      fileCount,
      groups.length,
      searchQuery,
      shownResults,
      pages,
      runSearch,
      showMore,
      openSearchResult,
      openSettings,
      addToFirstGroup,
      slots,
      openNewGroupMenu,
    ],
  )

  const listFooter = useMemo(
    () => <slots.NewGroup theme={theme} onPress={openNewGroupMenu} />,
    [theme, openNewGroupMenu, slots],
  )

  if (!loaded) {
    return (
      <View style={[styles.center, { backgroundColor: theme.bg }]}>
        <ActivityIndicator color={theme.accent} />
      </View>
    )
  }

  return (
    <View style={[styles.root, { backgroundColor: theme.bg }]}>
      {/*
        Virtualized on the vertical axis only.

        Rows are cheap individually, but every card in every row is a view tree
        with an image instance and two Reanimated shared values — so a board of
        fifty groups mounts everything at once and a cold start pays for all of
        it before anything is interactive.

        `FlatList` rather than FlashList: FlashList was deliberately removed
        from this project, and an unused native module is real weight in the
        APK. The rows themselves stay plain `ScrollView`s, which is what avoids
        nesting one virtualized list inside another — the problem that made
        virtualizing both axes a bad trade in the first place.
      */}
      {/*
        `skipEntering` suppresses entering animations for the *first* render
        only. Without it a cold start with a full library performs a second of
        cascading entrances before the user can do anything — the animation
        should mark things that just arrived, not replay the whole library.

        Wrapping the list rather than the rows: with virtualization the rows are
        mounted and unmounted as they scroll, and each remount would otherwise
        replay its entrance.
      */}
      <LayoutAnimationConfig skipEntering>
      <FlatList
        ref={listRef}
        onScroll={rememberOffset}
        scrollEventThrottle={100}
        onLayout={restoreOffset}
        data={groups}
        keyExtractor={groupKey}
        contentContainerStyle={listContentStyle}
        showsVerticalScrollIndicator={false}
        // Three screens of rows kept mounted. Enough that scrolling at a normal
        // speed never reveals a blank row, small enough that a large library
        // does not hold the whole board in memory.
        windowSize={3}
        removeClippedSubviews
        // A row is tall and expensive; rendering many per batch is what causes
        // a visible stall mid-scroll.
        maxToRenderPerBatch={4}
        initialNumToRender={4}
        renderItem={renderGroup}
        // Feeds the cover factory's priority; see `visibleGroups` above.
        onViewableItemsChanged={onViewableItemsChanged}
        viewabilityConfig={viewabilityConfig}
        ListHeaderComponent={listHeader}
        ListFooterComponent={listFooter}
      />
      </LayoutAnimationConfig>

      {bulk !== null && (
        <View style={[styles.importing, { backgroundColor: theme.overlay }]}>
          <ActivityIndicator color="#fff" />
          <Text style={styles.importingText}>{bulk}</Text>
          <Pressable
            onPress={cancelBulkImport}
            hitSlop={12}
            style={styles.cancelImport}
            accessibilityRole="button"
            accessibilityLabel="Cancel import"
          >
            <Text style={styles.cancelImportText}>Cancel</Text>
          </Pressable>
        </View>
      )}

      {(importing || busy) && bulk === null && (
        /*
         * Takes every touch ([AUDIT5 A7](../../AUDIT5.md)). It was
         * `pointerEvents="none"`, so the whole board still worked underneath:
         * a file added during "Restoring…" was then deleted by the restore,
         * which keeps only what the backup lists, and a removal during
         * "Building backup…" deleted bytes the archive was about to read.
         */
        <View
          style={[styles.importing, { backgroundColor: theme.overlay }]}
          onStartShouldSetResponder={() => true}
          accessible
          accessibilityLabel={busy ?? 'Importing…'}
          accessibilityLiveRegion="polite"
        >
          <ActivityIndicator color="#fff" />
          <Text style={styles.importingText}>{busy ?? 'Importing…'}</Text>
        </View>
      )}

      {/*
        The PDF cover factory used to be mounted here, on the reasoning that this
        screen unmounts while the reader is open. That unmount is the problem: it
        tore down a half-loaded pdfium document the instant a card was tapped
        (AUDIT4 A8). The factory now lives at the app root and drains when the
        reader opens; this screen only reports whether it is busy.
      */}

      {/*
        Below the toasts, above everything that scrolls: the board fades out
        into the navigation bar, and the undo toast floats on top of the glass
        rather than being frosted along with the content.
      */}
      <NavBarScrim theme={theme} />

      <UndoToasts theme={theme} />

      <Sheet
        visible={sheet.kind === 'file'}
        title={
          sheet.kind !== 'file'
            ? undefined
            : skin
              ? cleanTitle(sheet.file.name)
              : sheet.file.name
        }
        // In a look the card shows a cleaned title, so the sheet names the real file too.
        subtitle={sheet.kind === 'file' && skin ? sheet.file.name : undefined}
        actions={sheet.kind === 'file' ? fileActions(sheet.file) : []}
        theme={theme}
        onClose={() => setSheet({ kind: 'none' })}
      />

      {/*
        A dedicated sheet rather than an `ActionSheet` of titles: this is the
        only path that changes a file's group, and picking a destination is a
        spatial question that a text list answers badly. See `MoveSheet`.
      */}
      <MoveSheetContainer
        visible={sheet.kind === 'move'}
        file={sheet.kind === 'move' ? sheet.file : moveTargetRef.current}
        groups={groups}
        counts={groupCounts}
        theme={theme}
        /*
         * The file is captured here rather than read from `sheet` inside the
         * handler. `MoveSheet` closes before it calls this — deliberately, so
         * the move does not re-render mid-slide — by which point `sheet.kind`
         * is already 'none' and reading the file out of it would find nothing.
         */
        onMove={(groupId) => {
          const target = moveTargetRef.current
          if (target) moveFileToGroup(target.id, groupId)
        }}
        onClose={() => setSheet({ kind: 'none' })}
      />

      {/* Several selected files at once (AUDIT5 D1). */}
      <MoveSheetContainer
        visible={sheet.kind === 'moveMany'}
        file={moveManySubject.current}
        subtitle={moveManySubject.label}
        groups={groups}
        counts={groupCounts}
        theme={theme}
        onMove={(groupId) => {
          for (const id of moveManyRef.current) moveFileToGroup(id, groupId)
          moveManyRef.current = []
        }}
        onClose={() => setSheet({ kind: 'none' })}
      />

      <TextPromptSheet
        visible={prompt !== null}
        theme={theme}
        title={prompt?.kind === 'group' ? 'Rename group' : 'Rename file'}
        initial={prompt?.kind === 'group' ? prompt.group.title : prompt?.kind === 'file' ? prompt.file.name : ''}
        onSubmit={(value) => {
          if (prompt?.kind === 'group') useLibrary.getState().renameGroup(prompt.group.id, value)
          else if (prompt?.kind === 'file') useLibrary.getState().renameFile(prompt.file.id, value)
        }}
        onClose={() => setPrompt(null)}
      />

      {selecting && (
        <View
          style={[
            styles.selectBar,
            { backgroundColor: theme.surface, borderColor: theme.border, paddingBottom: insets.bottom + 10 },
          ]}
          accessibilityLiveRegion="polite"
        >
          <Text style={[styles.selectCount, { color: theme.fg }]}>{selectedCount} selected</Text>
          <Pressable
            onPress={() => {
              const ids = [...useSelection.getState().ids]
              if (!ids.length) return
              moveManyRef.current = ids
              useSelection.getState().clear()
              setSheet({ kind: 'moveMany', ids })
            }}
            disabled={selectedCount === 0}
            accessibilityRole="button"
            style={[styles.selectBtn, { opacity: selectedCount ? 1 : 0.4 }]}
          >
            <Text style={[styles.selectBtnText, { color: theme.accent }]}>Move</Text>
          </Pressable>
          <Pressable
            onPress={removeSelected}
            disabled={selectedCount === 0}
            accessibilityRole="button"
            style={[styles.selectBtn, { opacity: selectedCount ? 1 : 0.4 }]}
          >
            <Text style={[styles.selectBtnText, { color: theme.danger }]}>Remove</Text>
          </Pressable>
          <Pressable onPress={clearSelection} accessibilityRole="button" style={styles.selectBtn}>
            <Text style={[styles.selectBtnText, { color: theme.fgDim }]}>Cancel</Text>
          </Pressable>
        </View>
      )}

      <Sheet
        visible={sheet.kind === 'newGroup'}
        title="New group"
        subtitle="Start empty, or fill it from a folder or a ZIP"
        actions={sheet.kind === 'newGroup' ? newGroupActions() : []}
        theme={theme}
        onClose={() => setSheet({ kind: 'none' })}
      />

      <Sheet
        visible={sheet.kind === 'settings'}
        title="Library"
        subtitle="Backups include every file and its groups"
        actions={sheet.kind === 'settings' ? settingsActions() : []}
        theme={theme}
        onClose={() => setSheet({ kind: 'none' })}
      />

      <CardPreview
        fileId={previewId}
        theme={theme}
        onClose={closePreview}
        onOpen={onOpenFile}
        onMenu={handleFileMenu}
      />

      {/*
        Mounted on first open and kept, so its Modal can slide out on close.
        Lazy: the screen brings every look's module and react-native-svg.
      */}
      {appearanceMounted ? (
        <Suspense fallback={null}>
          <AppearanceScreen visible={sheet.kind === 'look'} onClose={() => setSheet({ kind: 'none' })} />
        </Suspense>
      ) : null}

      <Sheet
        visible={sheet.kind === 'group'}
        title={sheet.kind === 'group' ? sheet.group.title : undefined}
        actions={sheet.kind === 'group' ? groupActions(sheet.group) : []}
        theme={theme}
        onClose={() => setSheet({ kind: 'none' })}
      />
    </View>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  importing: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
  importingText: { color: '#fff', fontSize: 14 },
  selectBar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    flexDirection: 'row',
    alignItems: 'center',
    paddingTop: 10,
    paddingHorizontal: 16,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: 4,
  },
  selectCount: { flex: 1, fontSize: 15, fontWeight: '600' },
  selectBtn: { paddingHorizontal: 12, paddingVertical: 8 },
  selectBtnText: { fontSize: 15, fontWeight: '600' },
  cancelImport: {
    marginTop: 8,
    paddingHorizontal: 20,
    paddingVertical: 10,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.5)',
  },
  cancelImportText: { color: '#fff', fontSize: 14, fontWeight: '600' },
})
