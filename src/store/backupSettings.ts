import type { BackupSettings } from '../storage/backupExtras'
import { useAppearance } from './appearance'
import { useReaderSettings } from './readerSettings'
import { useReadingPrefs } from './readingPrefs'

/**
 * The settings a backup carries (AUDIT7 D6): the look and its colours, the
 * reader's page, and how reading behaves.
 *
 * App lock is not one of them. It belongs to a phone, and restoring a backup
 * must never lock someone out or, worse, turn a lock off.
 */
export function currentSettings(): BackupSettings {
  return {
    appearance: useAppearance.getState().saved(),
    reader: useReaderSettings.getState().saved(),
    reading: useReadingPrefs.getState().saved(),
  }
}

/** Puts them back. An older backup has none, and the phone's own are kept. */
export function applySettings(settings: BackupSettings | null): void {
  if (!settings) return
  // Each store checks every value it is given, as it does when loading.
  if (settings.appearance !== undefined) useAppearance.getState().restore(settings.appearance)
  if (settings.reader !== undefined) useReaderSettings.getState().restore(settings.reader)
  if (settings.reading !== undefined) useReadingPrefs.getState().restore(settings.reading)
}
