import { useCallback, useEffect, useRef, useState } from 'react'
import { Alert, BackHandler } from 'react-native'

import { importFiles } from '../storage/files'
import { summaryMessage, type BulkImportSummary } from '../storage/bulkImportRules'
import type { ImportControl } from '../storage/bulkImport'
import { discardPickedBackup, exportLibrary, importLibraryArchive, type TransferControl } from '../storage/backup'
import { snapshotLibrary, useLibrary } from '../store/library'
import { usePendingRemoval } from '../store/pendingRemoval'
import { useBoardActivity } from '../store/boardActivity'
import type { FileEntry } from '../types'
import { whileAwake } from '../ui/keepAwake'
import { count } from '../ui/plural'

/**
 * Bringing files into the library and taking them out: "Add files", importing
 * a folder or ZIP as a group, backing up and restoring (AUDIT5 E5).
 *
 * These handlers, their busy state and the guards around it were a quarter of
 * LibraryScreen. They share one concern, keeping the board consistent while
 * something long runs, and no rendering, so they live here; the screen draws
 * the overlay and the menus from what this returns. Moved unchanged, comments
 * included.
 */

/** Up to six names, one per line, then an ellipsis. */
function listed(names: string[]): string {
  return names.slice(0, 6).join('\n') + (names.length > 6 ? '\n…' : '')
}

/**
 * A backup that lists files it does not hold (AUDIT7 D3): names them and asks.
 * Nothing has been changed when this is shown, and dismissing it is a no.
 */
function confirmMissingFiles(missing: FileEntry[], total: number): Promise<boolean> {
  return new Promise((resolve) => {
    Alert.alert(
      `${missing.length} of ${count(total, 'file')} ${missing.length === 1 ? 'is' : 'are'} missing from this backup`,
      `${listed(missing.map((f) => f.name))}\n\nThey can’t be restored. If you go on, your current library is replaced without them.`,
      [
        { text: 'Keep my library', style: 'cancel', onPress: () => resolve(false) },
        { text: 'Restore the rest', style: 'destructive', onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    )
  })
}

/**
 * A library with files whose copies are gone from this phone (AUDIT7 D8). The
 * backup used to leave them out and still report the full count.
 */
function confirmPartialBackup(missing: FileEntry[], saved: number): Promise<boolean> {
  return new Promise((resolve) => {
    Alert.alert(
      `${saved} of ${count(saved + missing.length, 'file')} backed up`,
      `${missing.length === 1 ? 'This one is' : 'These are'} missing from this phone, so ${missing.length === 1 ? 'it is' : 'they are'} not in the backup:\n\n${listed(missing.map((f) => f.name))}`,
      [
        { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
        { text: 'Save backup', onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    )
  })
}

/** What the board is busy with, for its overlay. */
export interface BoardWork {
  label: string
  /** Absent for the moments that cannot be stopped. */
  cancel?: () => void
}

/** Every import, backup and restore reports a cancel by this name. */
const isCancel = (err: unknown) => err instanceof Error && err.name === 'ImportCancelled'

export function useBoardTransfers({
  groupCounts,
  reload,
}: {
  /** Files per group, for where new files go in their row. */
  groupCounts: Record<string, number>
  /** Re-reads the library after a restore. */
  reload: () => Promise<void>
}) {
  const addFiles = useLibrary((s) => s.addFiles)

  const [work, setWork] = useState<BoardWork | null>(null)
  /** The same, readable by the handlers without re-creating them. */
  const workRef = useRef(work)
  workRef.current = work

  /*
   * Tell the root-level cover factory when the board is mid-import or
   * mid-backup, so it stands down exactly as it did when it lived here.
   * Cleared on unmount, so a board torn down mid-import cannot leave it parked.
   */
  const setBoardBusy = useBoardActivity((s) => s.setBusy)
  useEffect(() => {
    setBoardBusy(work !== null)
  }, [work, setBoardBusy])
  useEffect(() => () => setBoardBusy(false), [setBoardBusy])

  /*
   * Back cancels what can be cancelled, and otherwise does nothing
   * ([AUDIT5 A7](../../AUDIT5.md), AUDIT7 B3). The overlay takes every touch, and
   * back is the one way past it: on the board it sends the app to the
   * background mid-operation. During a folder or ZIP import it did just that.
   */
  const working = work !== null
  useEffect(() => {
    if (!working) return
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      workRef.current?.cancel?.()
      return true
    })
    return () => sub.remove()
  }, [working])

  /**
   * Runs one long job behind the overlay: with progress, a Cancel, and the
   * screen kept on (AUDIT7 D7, D10). Never two at once.
   */
  const run = useCallback(async (label: string, job: (control: ImportControl & TransferControl, show: (label: string) => void) => Promise<void>) => {
    if (workRef.current) return
    const control: ImportControl & TransferControl = { cancelled: false }
    const cancel = () => {
      control.cancelled = true
      setWork({ label: 'Cancelling…' })
    }
    // A step that ends after the cancel must not put the old label back.
    const show = (next: string) => {
      if (!control.cancelled) setWork({ label: next, cancel })
    }
    control.onFinishing = () => {
      if (!control.cancelled) setWork({ label: 'Finishing…' })
    }
    workRef.current = { label }
    show(label)
    try {
      await whileAwake('stackread-transfer', () => job(control, show))
    } finally {
      workRef.current = null
      setWork(null)
    }
  }, [])

  /*
   * `groupCounts`, readable without being a dependency.
   *
   * `handleAddFiles` is passed to every mounted row, so its identity decides
   * whether `GroupRow`'s `memo()` does anything at all. Depending on
   * `groupCounts`, which changes on *every* library mutation, would mint a new
   * function on each, defeating the memo exactly when the board is busiest.
   *
   * It is only ever read at the moment of a tap, never during render, so a ref
   * is the correct shape: the handler sees the current value without the
   * component having to re-declare it. Assigned during render rather than in an
   * effect so a tap in the same frame as an import cannot read a stale count.
   */
  const groupCountsRef = useRef(groupCounts)
  groupCountsRef.current = groupCounts

  const handleAddFiles = useCallback(
    async (groupId: string) => {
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
      await run('Adding files…', async (control, show) => {
      try {
        const startOrder = groupCountsRef.current[groupId] ?? 0
        const result = await importFiles(groupId, startOrder, {
          existing: keptFiles,
          control: Object.assign(control, {
            onProgress: (done: number, total: number | null) => show(total && total > 1 ? `Adding ${done} of ${total}…` : 'Adding file…'),
          }),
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
        if (isCancel(err)) return
        // A limit's message is written for the user (`ImportLimitError`).
        Alert.alert('Import failed', err instanceof Error ? err.message : String(err))
      }
      })
    },
    // Genuinely stable: `addFiles` is a Zustand action and never changes
    // identity, `run` is created once, and what does change is read through refs. This
    // function is created once for the life of the screen, which is what makes
    // the rows' `memo()` real rather than decorative.
    [addFiles, run],
  )

  /*
   * Import a folder or a ZIP as a new group (`storage/bulkImport`).
   *
   * The module is loaded on first use: it carries the ZIP inflater, and
   * nothing about it belongs in the startup graph. A 500-file folder is minutes,
   * not a moment, and a cancel removes everything copied so far.
   */
  const runBulkImport = useCallback(
    (label: string, task: (control: ImportControl) => Promise<BulkImportSummary>) =>
      run(label, async (control, show) => {
        control.onProgress = (done: number, total: number | null) =>
          show(total ? `Importing ${done} of ${total}…` : `Unpacking… ${count(done, 'file')}`)
        try {
          const summary = await task(control)
          const detail = summaryMessage(summary)
          if (summary.added === 0) {
            Alert.alert('Nothing imported', `No files StackRead can open were found.${detail ? `\n\n${detail}` : ''}`)
          } else {
            Alert.alert(`Added ${count(summary.added, 'file')}`, `New group: “${summary.groupTitle}”${detail ? `\n\n${detail}` : ''}`)
          }
        } catch (err) {
          if (isCancel(err)) return
          if (err instanceof Error && err.name === 'ImportLimitError') Alert.alert('Import stopped', err.message)
          else Alert.alert('Import failed', 'This couldn’t be read. Nothing was added.')
        }
      }),
    [run],
  )

  const handleImportFolder = useCallback(async () => {
    if (workRef.current) return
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
    if (workRef.current) return
    try {
      const { pickZip, importZip } = await import('../storage/bulkImport')
      const zip = await pickZip()
      if (!zip) return
      await runBulkImport('Unpacking…', (control) => importZip(zip.uri, zip.name, control))
    } catch (err) {
      Alert.alert('Import failed', err instanceof Error ? err.message : String(err))
    }
  }, [runBulkImport])

  const handleExport = useCallback(
    () =>
      run('Building backup…', async (control, show) => {
        control.onProgress = (done: number, total: number | null) => show(`Backing up ${done} of ${total}…`)
        try {
          const Sharing = await import('expo-sharing')
          // From memory, not the database: see `snapshotLibrary`.
          const result = await exportLibrary(snapshotLibrary(), control)
          if (result.missing.length && !(await confirmPartialBackup(result.missing, result.fileCount))) {
            discardPickedBackup(result.uri)
            return
          }

          if (await Sharing.isAvailableAsync()) {
            await Sharing.shareAsync(result.uri, {
              mimeType: 'application/zip',
              dialogTitle: 'Save StackRead backup',
            })
          } else {
            Alert.alert('Backup ready', `Saved to:\n${result.uri}`)
          }
        } catch (err) {
          if (!isCancel(err)) Alert.alert('Backup failed', err instanceof Error ? err.message : String(err))
        }
      }),
    [run],
  )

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
      const replaced = useLibrary.getState().fileCount
      Alert.alert(
        'Replace your library?',
        `This replaces ${replaced ? `your current library of ${count(replaced, 'file')}` : 'your current library'}, your reading places and your settings with what is in this backup.`,
        [
          { text: 'Cancel', style: 'cancel', onPress: () => discardPickedBackup(asset.uri) },
          {
            text: 'Replace',
            style: 'destructive',
            onPress: () => {
              void run('Checking the backup…', async (control, show) => {
                control.onProgress = (done: number, total: number | null) => show(`Restoring ${done} of ${total}…`)
                try {
                  // A removal still in its undo window would come due afterwards
                  // and delete the restored file of the same id.
                  usePendingRemoval.getState().commitAll()
                  const result = await importLibraryArchive(asset.uri, confirmMissingFiles, control)
                  // Null: the backup lacks files and they kept their library.
                  if (!result) return
                  await reload()
                  Alert.alert('Library restored', `${count(result.files, 'file')} in ${count(result.groups, 'group')}.`)
                } catch (err) {
                  if (!isCancel(err)) Alert.alert('Restore failed', err instanceof Error ? err.message : String(err))
                } finally {
                  discardPickedBackup(asset.uri)
                }
              })
            },
          },
        ],
        // Dismissed without a choice (back, or a tap outside) is a cancel too.
        { cancelable: true, onDismiss: () => discardPickedBackup(asset.uri) },
      )
    } catch (err) {
      Alert.alert('Restore failed', err instanceof Error ? err.message : String(err))
    }
  }, [reload, run])

  return {
    work,
    handleAddFiles,
    handleImportFolder,
    handleImportZip,
    handleExport,
    handleRestore,
  }
}

/** Files already in the library, for duplicate checks: those in their undo window are on their way out. */
function keptFiles(): FileEntry[] {
  const hidden = usePendingRemoval.getState().hiddenIds
  return Object.values(useLibrary.getState().filesById).filter((f) => !hidden.has(f.id))
}
