import { FileMode, type File } from 'expo-file-system'

import type { StoredFile } from '../renderers/webview/offload'

/** A file in the library as the archive readers take it; see `openStoredArchive`. */
export function storedFile(file: File): StoredFile {
  return {
    size: file.size,
    bytes: () => file.bytes(),
    open: () => file.open(FileMode.ReadOnly),
  }
}

/** The first bytes of a file, without reading the rest of it. */
export function peekFile(file: File, length: number): Uint8Array {
  const handle = file.open(FileMode.ReadOnly)
  try {
    return handle.readBytes(length)
  } finally {
    handle.close()
  }
}
