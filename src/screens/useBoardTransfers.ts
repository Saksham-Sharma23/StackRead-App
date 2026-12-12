import { useCallback, useEffect, useRef, useState } from 'react'
import { Alert, BackHandler } from 'react-native'

import { importFiles } from '../storage/files'
import { summaryMessage, type BulkImportSummary } from '../storage/bulkImportRules'
import type { ImportControl } from '../storage/bulkImport'
import { discardPickedBackup, exportLibrary, importLibraryArchive } from '../storage/backup'
import { snapshotLibrary, useLibrary } from '../store/library'
import { usePendingRemoval } from '../store/pendingRemoval'
import { useBoardActivity } from '../store/boardActivity'
import type { FileEntry } from '../types'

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
          existing: keptFiles,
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

  return {
    importing,
    busy,
    bulk,
    handleAddFiles,
    handleImportFolder,
    handleImportZip,
    cancelBulkImport,
    handleExport,
    handleRestore,
  }
}

/** Files already in the library, for duplicate checks: those in their undo window are on their way out. */
function keptFiles(): FileEntry[] {
  const hidden = usePendingRemoval.getState().hiddenIds
  return Object.values(useLibrary.getState().filesById).filter((f) => !hidden.has(f.id))
}
