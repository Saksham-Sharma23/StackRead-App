import { create } from 'zustand'
import { nanoid } from 'nanoid/non-secure'

import type { FileEntry, Group, Library } from '../types'
import { loadLibrary, scheduleSave } from '../storage/library'
import { schedulePruneOrphans, scheduleSizeBackfill } from '../storage/files'
import { resetAllCaches } from '../storage/lifecycle'
import { adoptOrphans, dropIds, oneId } from './derived'
import { moveToTarget } from './reorder'
import { naturalCompare } from '../storage/bulkImportRules'
import { noteHydrate, now } from '../ui/perf'

/**
 * The library board: groups (rows) and files (cards).
 *
 * ## Why the state is normalized
 *
 * Files used to be a single `FileEntry[]`, and every row selected from it with
 * `s.files.filter(f => f.groupId === id)`. Zustand runs every subscriber's
 * selector on every store update, so one file import re-filtered the entire
 * array once per mounted row: O(groups x files) per mutation, plus a shallow
 * comparison over each result. At 8 groups and 200 files that is ~1,600
 * comparisons per keystroke while renaming a group.
 *
 * So the shape is now:
 *
 *   filesById   id -> entry           the single copy of each file
 *   groupOrder  groupId -> id[]       membership and horizontal order
 *
 * A row selects `groupOrder[id]`, which is one lookup whose reference changes
 * only when that row actually changes. Reordering within a group rewrites one
 * array instead of rebuilding every entry in the library.
 *
 * ## What did not change
 *
 * - **The on-disk shape.** `library.json` still holds flat `groups` and `files`
 *   arrays, so an existing library loads and an export still round-trips. The
 *   normalization is a runtime detail; `toLibrary()` flattens on the way out.
 * - **Reducers return new objects**, never mutating in place, so memoized and
 *   `useShallow` consumers actually see changes.
 * - **`load()` is guarded** against StrictMode's double-invoked effects, which
 *   would otherwise create two "New group"s and race the first save.
 * - **A group is a logical tag.** Moving a file between groups still edits
 *   membership and one field, and never touches disk.
 */

interface LibraryState {
  groups: Group[]
  /** Every file, by id. The single source of truth for file data. */
  filesById: Record<string, FileEntry>
  /** File ids per group, in display order. Membership and order in one place. */
  groupOrder: Record<string, string[]>
  /**
   * How many files the library holds, maintained rather than counted.
   *
   * `Object.keys(filesById).length` allocated a full key array to read a number,
   * and Zustand runs every subscriber's selector on **every** store update — so
   * that was an allocation per mutation for a value that changes on two of the
   * eleven reducers.
   */
  fileCount: number
  /**
   * Ids of PDFs with no cover yet, for `PdfCoverFactory`.
   *
   * Maintained here rather than derived, for the same reason. The selector
   * walked all of `filesById` on every store update — a rename keystroke, a
   * progress write, a thumbnail landing — which is the O(n)-per-mutation shape
   * the normalization exists to remove, reintroduced one file over
   * ([AUDIT2 §3.2](../../docs/history/AUDIT2.md), [AUDIT §2.2](../../docs/history/AUDIT.md)).
   *
   * It only ever shrinks during a session: a PDF joins in `addFiles` and leaves
   * when it gains a cover or is removed. The array identity changes only when
   * membership genuinely does, which is what keeps the factory from being
   * re-driven by its own `setThumb` calls.
   */
  pdfsNeedingCovers: string[]
  /**
   * Bumped by the writes that can change the Continue reading shelf: a reader
   * closing (`markOpened`), files added or removed, a load (AUDIT6 P2).
   *
   * The shelf used to recompute from `filesById`, so every cover landing,
   * rename and size backfill walked the whole library on the board's render
   * path. A number it can watch instead changes only when the shelf can.
   */
  shelfVersion: number
  loaded: boolean
  /**
   * The index could not be opened (AUDIT7 D9). `loaded` stays false, so nothing
   * that waits for the library — imports, the prune, unfinished removals — acts
   * on a library that only looks empty. `load()` tries again.
   */
  openFailed: boolean

  load: () => Promise<void>
  /** Discards in-memory state and re-reads from disk (used after a restore). */
  reload: () => Promise<void>

  addGroup: (title?: string) => string
  renameGroup: (groupId: string, title: string) => void
  /** Moves a group one row up (-1) or down (+1) on the board (AUDIT5 D2). */
  moveGroup: (groupId: string, delta: -1 | 1) => void
  /**
   * Renames a file. The display name only: the file on disk keeps its
   * generated name, and its type comes from that (AUDIT5 D1, E1).
   */
  renameFile: (fileId: string, name: string) => void
  /** Reorders a group by name (natural order) or by date added, newest first. */
  sortGroup: (groupId: string, by: 'name' | 'added') => void
  removeGroup: (groupId: string) => void
  /**
   * Puts a removed group back, keeping its id and its place on the board.
   *
   * For undoing a group deletion. `addGroup` cannot serve: it mints a new id,
   * which would orphan every `groupId` on the files being restored alongside
   * it, and it appends rather than restoring the original row position.
   */
  restoreGroup: (group: Group) => void

  /**
   * Undoes a removal: puts back whichever of these files the library no longer
   * holds, with their group if that is gone too, where they were in their row.
   *
   * Files still in the library are left alone, so undoing an ordinary removal
   * changes nothing here.
   */
  restoreRemoved: (removed: { entry: FileEntry; group?: Group; row: string[] }[]) => void

  addFiles: (entries: FileEntry[]) => void
  removeFile: (fileId: string) => void
  moveFileToGroup: (fileId: string, groupId: string) => void
  /**
   * Moves a file to where another file of the same group is.
   *
   * By id, not index: the row's indices count only visible files, and the
   * stored order also holds files in their undo window ([AUDIT5 A5](../../AUDIT5.md)).
   */
  reorderWithinGroup: (groupId: string, fileId: string, targetId: string) => void
  setThumb: (fileId: string, thumb: string, thumbhash?: string, title?: string) => void
  /** Fills in `size` on entries that have none; see `scheduleSizeBackfill`. */
  recordSizes: (sizes: Record<string, number>) => void
  /**
   * Records when files were last read, for the Continue reading shelf (AUDIT5).
   *
   * Called once, when the reader closes, with every file it showed. Never
   * while it is open: replacing the entry of the file on screen hands its
   * renderer a new `file` object, and the WebView renderer reloads on that.
   * The titles those documents gave (`store/documentTitles`) wait for the same
   * moment.
   */
  markOpened: (times: Record<string, number>, titles?: Record<string, string>) => void
}

let loadPromise: Promise<void> | null = null

/** The title a file takes from its document: only one never opened, never renamed (`FileEntry.title`). */
function newTitle(entry: FileEntry, title: string | undefined): string | undefined {
  return title && entry.title === undefined && entry.lastOpened === undefined ? title : entry.title
}

/**
 * Flattens the normalized state back to the persisted shape.
 *
 * `orderInGroup` is written from each id's position in `groupOrder`, so the
 * field cannot drift from the array that actually determines order — the array
 * is authoritative at runtime and this is the only place the field is derived.
 */
function toLibrary(state: {
  groups: Group[]
  filesById: Record<string, FileEntry>
  groupOrder: Record<string, string[]>
}): Library {
  const files: FileEntry[] = []
  for (const group of state.groups) {
    const ids = state.groupOrder[group.id] ?? []
    ids.forEach((id, index) => {
      const entry = state.filesById[id]
      if (entry) files.push({ ...entry, orderInGroup: index })
    })
  }
  return { groups: state.groups, files }
}

/**
 * Queues a save of this state, **without flattening it yet**.
 *
 * `toLibrary` rebuilds every entry in the library, and this is called from all
 * eleven reducers — so doing it here meant an import of fifty files paid for
 * fifty full rebuilds, none of which the 400ms debounce absorbed because it
 * only ever coalesced the write.
 *
 * Passing a thunk moves that work inside the debounce. What it captures is
 * safe to hold: reducers return fresh objects rather than mutating, so these
 * three references describe the state as it was at this call and cannot drift.
 */
function persist(state: {
  groups: Group[]
  filesById: Record<string, FileEntry>
  groupOrder: Record<string, string[]>
}): void {
  scheduleSave(() => toLibrary(state))
}

/**
 * Builds the normalized shape from the flat persisted one.
 *
 * Also derives the two maintained values, so the one full scan the library ever
 * gets is this one — at load, where it is already walking every file.
 */
function normalize(lib: Library): {
  filesById: Record<string, FileEntry>
  groupOrder: Record<string, string[]>
  fileCount: number
  pdfsNeedingCovers: string[]
} {
  const filesById: Record<string, FileEntry> = {}
  const byGroup = new Map<string, FileEntry[]>()
  const pdfsNeedingCovers: string[] = []

  for (const file of lib.files) {
    filesById[file.id] = file
    if (file.format === 'pdf' && !file.thumb) pdfsNeedingCovers.push(file.id)
    const list = byGroup.get(file.groupId) ?? []
    list.push(file)
    byGroup.set(file.groupId, list)
  }

  const groupOrder: Record<string, string[]> = {}
  // Every group gets an entry, including empty ones, so a row's selector never
  // has to distinguish "no such group" from "group with no files".
  for (const group of lib.groups) groupOrder[group.id] = []

  for (const [groupId, list] of byGroup) {
    groupOrder[groupId] = list
      .sort((a, b) => a.orderInGroup - b.orderInGroup)
      .map((f) => f.id)
  }

  return { filesById, groupOrder, fileCount: lib.files.length, pdfsNeedingCovers }
}

export const useLibrary = create<LibraryState>((set, get) => ({
  groups: [],
  filesById: {},
  groupOrder: {},
  fileCount: 0,
  pdfsNeedingCovers: [],
  shelfVersion: 0,
  loaded: false,
  openFailed: false,

  load: async () => {
    if (get().loaded) return
    if (loadPromise) return loadPromise

    loadPromise = (async () => {
      // Timed here rather than around `loadLibrary` alone: the normalize below
      // is part of what the board waits for, and splitting them would report a
      // number smaller than the wait the user actually experiences.
      const hydrateStart = now()
      let lib: Library
      try {
        lib = await loadLibrary()
      } catch {
        // Logged where it failed. Forgotten here, so the next `load()` runs.
        loadPromise = null
        set({ openFailed: true })
        return
      }

      const { groups, files, invented } = adoptOrphans(lib, () => nanoid(10))

      const { filesById, groupOrder, fileCount, pdfsNeedingCovers } = normalize({
        groups,
        files,
      })
      noteHydrate(now() - hydrateStart)
      set((s) => ({ groups, filesById, groupOrder, fileCount, pdfsNeedingCovers, loaded: true, openFailed: false, shelfVersion: s.shelfVersion + 1 }))

      /*
       * Deferred and throttled, not run inline.
       *
       * This walks the whole library directory — thousands of stat calls on a
       * large library — and it used to do so synchronously here, before the
       * board could paint, on every launch. It is housekeeping: an orphan
       * surviving an extra day costs nothing.
       *
       * A function, not a captured list: the walk yields between slices, so it
       * must re-read the store rather than trust a snapshot. A file imported
       * while it runs is in the store and not in that snapshot, and the walk
       * deletes exactly what it is not told to keep.
       *
       * **Scheduled after `set`, not before it.** The empty-library interlock
       * reads this thunk immediately, and before `set` the store still holds
       * the initial empty `filesById` — so scheduling earlier would read "no
       * files", abort every launch, and disable orphan cleanup permanently
       * while looking like it ran.
       */
      schedulePruneOrphans(() => Object.values(useLibrary.getState().filesById))

      // Sizes for entries imported before `size` was recorded (AUDIT5 A13).
      // After `set`, for the same reason as the prune above.
      scheduleSizeBackfill(
        () => Object.values(useLibrary.getState().filesById),
        (sizes) => useLibrary.getState().recordSizes(sizes),
      )

      // Persist only if a group was invented, so a plain read is not a write.
      if (invented) persist({ groups, filesById, groupOrder })
    })()

    return loadPromise
  },

  reload: async () => {
    /*
     * Drop every id-keyed cache before re-reading.
     *
     * `reload` exists for one caller: a restore, which deletes the library
     * directory and writes an archive's files in its place. Resetting this
     * store is not enough — five caches elsewhere are keyed by file id, and an
     * export *preserves* ids, so after a restore they do not merely hold stale
     * entries, they hold entries for the wrong bytes. The reader would serve
     * the previous document's parsed HTML on a synchronous cache hit.
     */
    resetAllCaches()

    loadPromise = null
    set({
      loaded: false,
      groups: [],
      filesById: {},
      groupOrder: {},
      fileCount: 0,
      pdfsNeedingCovers: [],
    })
    await get().load()
  },

  addGroup: (title) => {
    const id = nanoid(10)
    set((s) => {
      const groups = [...s.groups, { id, title: title ?? 'New group', order: s.groups.length }]
      const groupOrder = { ...s.groupOrder, [id]: [] }
      persist({ groups, filesById: s.filesById, groupOrder })
      return { groups, groupOrder }
    })
    return id
  },

  renameGroup: (groupId, title) =>
    set((s) => {
      const groups = s.groups.map((g) => (g.id === groupId ? { ...g, title } : g))
      persist({ groups, filesById: s.filesById, groupOrder: s.groupOrder })
      // Only `groups` changes, so rows keyed on `groupOrder` do not re-render.
      return { groups }
    }),

  moveGroup: (groupId, delta) =>
    set((s) => {
      const sorted = [...s.groups].sort((a, b) => a.order - b.order)
      const from = sorted.findIndex((g) => g.id === groupId)
      const to = from + delta
      if (from < 0 || to < 0 || to >= sorted.length) return {}
      ;[sorted[from], sorted[to]] = [sorted[to], sorted[from]]
      const groups = sorted.map((g, i) => ({ ...g, order: i }))
      persist({ groups, filesById: s.filesById, groupOrder: s.groupOrder })
      return { groups }
    }),

  renameFile: (fileId, name) =>
    set((s) => {
      const entry = s.filesById[fileId]
      const next = name.trim()
      // The same name again still counts when a title is what the card shows.
      if (!entry || !next || (next === entry.name && !entry.title)) return {}
      const filesById = { ...s.filesById, [fileId]: { ...entry, name: next, title: '' } }
      // The search index follows through its triggers (db.ts).
      persist({ groups: s.groups, filesById, groupOrder: s.groupOrder })
      return { filesById }
    }),

  sortGroup: (groupId, by) =>
    set((s) => {
      const current = s.groupOrder[groupId]
      if (!current || current.length < 2) return {}
      const sorted = [...current].sort((a, b) => {
        const fa = s.filesById[a]
        const fb = s.filesById[b]
        if (!fa || !fb) return 0
        return by === 'name' ? naturalCompare(fa.name, fb.name) : (fb.addedAt ?? 0) - (fa.addedAt ?? 0)
      })
      if (sorted.every((id, i) => id === current[i])) return {}
      const groupOrder = { ...s.groupOrder, [groupId]: sorted }
      persist({ groups: s.groups, filesById: s.filesById, groupOrder })
      return { groupOrder }
    }),

  removeGroup: (groupId) =>
    set((s) => {
      const groups = s.groups
        .filter((g) => g.id !== groupId)
        .map((g, i) => ({ ...g, order: i }))

      /*
       * Drops the row and any entries still in it.
       *
       * This used to carry the comment "callers delete the bytes" — an
       * obligation the one caller never discharged, so deleting a group left
       * every one of its files on disk, unreferenced and invisible, until
       * `pruneOrphans` next ran (at most once a day, and never on an empty
       * library). The dialog meanwhile promised the files were deleted.
       *
       * The caller now queues each file through `usePendingRemoval` *before*
       * calling this, so the bytes go through the same commit path as a
       * single-file removal — undo window, durable record, cache invalidation.
       * By the time this runs those ids are already pending, so the loop below
       * is a safety net for entries that were never queued rather than the
       * normal path.
       */
      const filesById = { ...s.filesById }
      /*
       * Only ids that actually had an entry are counted.
       *
       * `groupOrder` can briefly hold an id with no file — `useGroupFiles`
       * documents and tolerates exactly that — so subtracting the membership
       * length would drift the counter down past the truth.
       */
      const gone = new Set<string>()
      for (const id of s.groupOrder[groupId] ?? []) {
        if (id in filesById) {
          gone.add(id)
          delete filesById[id]
        }
      }

      const groupOrder = { ...s.groupOrder }
      delete groupOrder[groupId]

      persist({ groups, filesById, groupOrder })
      return {
        groups,
        filesById,
        groupOrder,
        fileCount: s.fileCount - gone.size,
        shelfVersion: s.shelfVersion + 1,
        // Filtered rather than rebuilt: the array is short (PDFs without a
        // cover) and this keeps its identity stable when the removed group
        // contained none, so the factory is not re-driven for nothing.
        pdfsNeedingCovers: dropIds(s.pdfsNeedingCovers, gone),
      }
    }),

  restoreGroup: (group) =>
    set((s) => {
      if (s.groups.some((g) => g.id === group.id)) return {}

      // Reinserted at its original index, then renumbered, so the row comes
      // back where it was rather than at the bottom of the board.
      const groups = [...s.groups]
      groups.splice(Math.min(group.order, groups.length), 0, group)
      const renumbered = groups.map((g, i) => ({ ...g, order: i }))

      // An empty membership array, so a row exists for the files that are about
      // to be added back into it.
      const groupOrder = { ...s.groupOrder, [group.id]: s.groupOrder[group.id] ?? [] }

      persist({ groups: renumbered, filesById: s.filesById, groupOrder })
      return { groups: renumbered, groupOrder }
    }),

  restoreRemoved: (removed) => {
    const missing = removed.filter((r) => !get().filesById[r.entry.id])
    if (!missing.length) return

    // The row first, so its files are never members of a group that does not exist.
    for (const { group } of missing) if (group) get().restoreGroup(group)
    get().addFiles(missing.map((r) => r.entry))

    // `addFiles` appends. Two undos can refill one row in either order, so each
    // sorts the row by the order it recorded rather than trusting arrival.
    set((s) => {
      const groupOrder = { ...s.groupOrder }
      for (const { entry, row } of missing) {
        const place = (id: string) => (row.includes(id) ? row.indexOf(id) : row.length)
        groupOrder[entry.groupId] = [...groupOrder[entry.groupId]].sort((a, b) => place(a) - place(b))
      }
      persist({ groups: s.groups, filesById: s.filesById, groupOrder })
      return { groupOrder }
    })
  },

  addFiles: (entries) =>
    set((s) => {
      if (!entries.length) return {}

      const filesById = { ...s.filesById }
      const groupOrder = { ...s.groupOrder }
      const covers: string[] = []
      /*
       * Counted, not assumed to be `entries.length`.
       *
       * The undo path for a group deletion calls this with entries that were
       * removed a moment earlier, and nothing structurally prevents a caller
       * passing an id already present. Adding blind would leave `fileCount`
       * permanently one too high — a maintained counter that can drift is worse
       * than the scan it replaced, because the drift is silent and survives for
       * the life of the session.
       */
      let added = 0

      for (const entry of entries) {
        const previous = filesById[entry.id]
        if (!previous) added += 1
        filesById[entry.id] = entry
        if (entry.format === 'pdf' && !entry.thumb && !covers.includes(entry.id)) covers.push(entry.id)
        /*
         * An id already present is not listed twice (AUDIT6 A6): that showed
         * the card twice under one React key. If it arrives in another group,
         * it leaves the old one, as a move would.
         */
        if (previous && previous.groupId !== entry.groupId) {
          groupOrder[previous.groupId] = (groupOrder[previous.groupId] ?? []).filter((id) => id !== entry.id)
        }
        // Appended, so an import lands at the end of the row it went into.
        // Copied per touched group only — untouched rows keep their array
        // identity and never re-render.
        const current = groupOrder[entry.groupId] ?? []
        if (!current.includes(entry.id)) groupOrder[entry.groupId] = [...current, entry.id]
      }

      // Not queued twice: the factory would capture the same cover again.
      const newCovers = covers.filter((id) => !s.pdfsNeedingCovers.includes(id))

      persist({ groups: s.groups, filesById, groupOrder })
      return {
        filesById,
        groupOrder,
        fileCount: s.fileCount + added,
        shelfVersion: s.shelfVersion + 1,
        // Identity preserved when the import held no coverless PDFs, so an
        // import of images does not re-drive the cover factory.
        pdfsNeedingCovers: newCovers.length ? [...s.pdfsNeedingCovers, ...newCovers] : s.pdfsNeedingCovers,
      }
    }),

  removeFile: (fileId) =>
    set((s) => {
      const target = s.filesById[fileId]
      if (!target) return {}

      const filesById = { ...s.filesById }
      delete filesById[fileId]

      const groupOrder = {
        ...s.groupOrder,
        [target.groupId]: (s.groupOrder[target.groupId] ?? []).filter((id) => id !== fileId),
      }

      persist({ groups: s.groups, filesById, groupOrder })
      return {
        filesById,
        groupOrder,
        fileCount: s.fileCount - 1,
        shelfVersion: s.shelfVersion + 1,
        pdfsNeedingCovers: dropIds(s.pdfsNeedingCovers, oneId(fileId)),
      }
    }),

  moveFileToGroup: (fileId, groupId) =>
    set((s) => {
      const target = s.filesById[fileId]
      if (!target || target.groupId === groupId) return {}

      const from = target.groupId

      // A group is a logical tag: this is a groupId change and a membership
      // move. The file on disk is never touched.
      const filesById = { ...s.filesById, [fileId]: { ...target, groupId } }

      const groupOrder = {
        ...s.groupOrder,
        [from]: (s.groupOrder[from] ?? []).filter((id) => id !== fileId),
        [groupId]: [...(s.groupOrder[groupId] ?? []), fileId],
      }

      persist({ groups: s.groups, filesById, groupOrder })
      return { filesById, groupOrder }
    }),

  reorderWithinGroup: (groupId, fileId, targetId) =>
    set((s) => {
      const current = s.groupOrder[groupId]
      if (!current) return {}

      // One array rewritten. Previously this rebuilt every entry in the
      // library to renumber `orderInGroup`.
      const reordered = moveToTarget(current, fileId, targetId)
      if (!reordered) return {}

      const groupOrder = { ...s.groupOrder, [groupId]: reordered }
      persist({ groups: s.groups, filesById: s.filesById, groupOrder })
      return { groupOrder }
    }),

  markOpened: (times, titles = {}) =>
    set((s) => {
      let filesById: Record<string, FileEntry> | null = null
      for (const [id, at] of Object.entries(times)) {
        const entry = s.filesById[id]
        if (!entry) continue
        filesById ??= { ...s.filesById }
        filesById[id] = { ...entry, lastOpened: at, title: newTitle(entry, titles[id]) }
      }
      // And the neighbours it only prepared.
      for (const [id, raw] of Object.entries(titles)) {
        const entry = s.filesById[id]
        if (!entry || id in times) continue
        const title = newTitle(entry, raw)
        if (title === entry.title) continue
        filesById ??= { ...s.filesById }
        filesById[id] = { ...entry, title }
      }
      if (!filesById) return {}
      // Debounced and diffed like every write: only these rows are written.
      persist({ groups: s.groups, filesById, groupOrder: s.groupOrder })
      return { filesById, shelfVersion: s.shelfVersion + 1 }
    }),

  recordSizes: (sizes) =>
    set((s) => {
      let filesById: Record<string, FileEntry> | null = null
      for (const [id, size] of Object.entries(sizes)) {
        const entry = s.filesById[id]
        // Never over a size already known: the entry may have been replaced
        // (a restore) while the walk ran.
        if (!entry || entry.size !== undefined) continue
        filesById ??= { ...s.filesById }
        filesById[id] = { ...entry, size }
      }
      if (!filesById) return {}
      persist({ groups: s.groups, filesById, groupOrder: s.groupOrder })
      return { filesById }
    }),

  setThumb: (fileId, thumb, thumbhash, title) =>
    set((s) => {
      const target = s.filesById[fileId]
      if (!target) return {}

      // Preserve an existing hash when a regenerated thumbnail yields none, so
      // a transient hash failure cannot strip a working placeholder.
      const filesById = {
        ...s.filesById,
        [fileId]: { ...target, thumb, thumbhash: thumbhash ?? target.thumbhash, title: newTitle(target, title) },
      }

      persist({ groups: s.groups, filesById, groupOrder: s.groupOrder })
      // `groupOrder` is untouched, so only the card whose entry changed
      // re-renders — not the row's membership subscribers.
      return {
        filesById,
        /*
         * A cover has landed, so this file leaves the queue.
         *
         * `dropIds` returns the same array when the id is not in it, which is
         * the case for every non-PDF thumbnail — so an EPUB or comic cover
         * landing does not change this reference and cannot re-drive the
         * factory. That identity stability is the property the previous
         * `useShallow` selector was providing, preserved here.
         */
        pdfsNeedingCovers: dropIds(s.pdfsNeedingCovers, oneId(fileId)),
      }
    }),
}))

/**
 * The library as it is in memory right now, in the shape the index stores.
 *
 * For a backup ([AUDIT4 C4](../../docs/history/AUDIT4.md)): memory is ahead of the database
 * by up to one debounce always, and by everything since the last good save when
 * saving is failing — exactly when backing up matters most.
 */
export function snapshotLibrary(): Library {
  return toLibrary(useLibrary.getState())
}
