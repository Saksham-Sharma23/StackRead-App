import { Directory, File, Paths } from 'expo-file-system'

import type { FileEntry } from '../types'
import { exportStamp, shareFileName } from './exportCopies'
import { specOf } from './formats'
import { LIBRARY_DIR } from './paths'

/**
 * Sends a library file to the share sheet, from which the user can also open
 * it in another app (AUDIT5 D1).
 *
 * A copy, under the file's display name, in a dated directory of the cache.
 * The library's own copy is named by id and is never handed out. The copy is
 * swept by `discardOldExports` once a day old, by when any receiving app has
 * long finished with it.
 */
export async function shareLibraryFile(file: FileEntry): Promise<void> {
  const Sharing = await import('expo-sharing')
  if (!(await Sharing.isAvailableAsync())) throw new Error('Sharing isn’t available on this device.')

  const source = new File(LIBRARY_DIR, file.storedName)
  if (!source.exists) throw new Error('This file is missing from the library.')

  const dir = new Directory(Paths.cache, `stackread-share-${exportStamp(new Date())}`)
  dir.create({ intermediates: true, idempotent: true })
  const copy = new File(dir, shareFileName(file.name, file.storedName))
  if (copy.exists) copy.delete()
  await source.copy(copy)

  await Sharing.shareAsync(copy.uri, {
    mimeType: specOf(file.storedName).mime,
    dialogTitle: file.name,
  })
}
