import { Inflate, strToU8 } from 'fflate'

import {
  ZipReadError,
  rawEntry,
  readDirectory,
  type ZipEntry,
  type ZipSource,
} from '../../storage/zipDirectory.ts'
import type { ZipEntryInfo } from './zipWorklet.ts'

/**
 * A ZIP on disk, read by its index: only what is asked for is ever in memory.
 *
 * Opening a book used to read its whole file into memory to list it, which is
 * why comics stopped at 40 MB and EPUBs at 100 (AUDIT7 R5). The directory at the
 * end of a ZIP says where every entry is, so listing one costs a few kilobytes
 * and a page costs that page, whatever the size of the file.
 *
 * What is read is still *decompressed* on the worker, by the reader that already
 * runs there (`zipRead`). It takes a ZIP, so the entries wanted are handed to it
 * as a small one made for the purpose. Pictures are usually stored rather than
 * compressed, and those come straight from the file.
 *
 * Free of device APIs; `offload.ts` supplies the file and the worker.
 */

/** A file held open for one call. */
export interface OpenSource {
  source: ZipSource
  close(): void
}

export interface FileArchive {
  entries: ZipEntryInfo[]
  /** Any entry needs a password. */
  encrypted: boolean
  unzip(names: string[]): Promise<Record<string, Uint8Array>>
  /** The first bytes of an entry, for reading a picture's size. Null if they cannot be had. */
  peek(name: string, length: number): Uint8Array | null
}

/** Far more than any book; refuses a file built to exhaust the parser. */
const MAX_ENTRIES = 100_000

/**
 * Compressed bytes handed to the worker at once. A whole novel's text is under
 * this; it bounds what a book with very long chapters holds here at a time.
 */
const MAX_PACK_BYTES = 16_000_000

/** One entry is one buffer, and nothing readable is near this. */
const MAX_ENTRY_BYTES = 512_000_000

/** Throws `ZipReadError` when the file is not a ZIP this can read. */
export function openZipFile(
  open: () => OpenSource,
  /** Decompresses every entry of a small ZIP. */
  unpack: (zip: Uint8Array, names: string[]) => Promise<Record<string, Uint8Array>>,
): FileArchive {
  // Opened for each call rather than held: a cached book must not keep a file
  // open for as long as it is cached.
  const withFile = <T>(use: (source: ZipSource) => T): T => {
    const file = open()
    try {
      return use(file.source)
    } finally {
      file.close()
    }
  }

  const byName = new Map<string, ZipEntry>()
  const entries: ZipEntryInfo[] = []
  let encrypted = false
  for (const entry of withFile((source) => readDirectory(source, MAX_ENTRIES))) {
    byName.set(entry.name, entry)
    entries.push({ name: entry.name, originalSize: entry.size })
    encrypted ||= entry.encrypted
  }

  return {
    entries,
    encrypted,

    async unzip(names) {
      const out: Record<string, Uint8Array> = {}
      let group: ZipEntry[] = []
      let groupBytes = 0

      const flush = async (): Promise<void> => {
        if (!group.length) return
        const wanted = group
        group = []
        groupBytes = 0
        const zip = withFile((source) => pack(source, wanted))
        Object.assign(out, await unpack(zip, wanted.map((e) => e.name)))
      }

      for (const name of new Set(names)) {
        const entry = byName.get(name)
        if (!entry) continue
        if (entry.encrypted) throw new ZipReadError('entry is encrypted')
        if (entry.method === 0) {
          if (entry.size !== entry.compressedSize) throw new ZipReadError('bad stored entry')
          out[name] = withFile((source) => rawEntry(source, entry))
          continue
        }
        if (entry.size > MAX_ENTRY_BYTES) throw new ZipReadError('entry is too large')
        if (groupBytes + entry.compressedSize > MAX_PACK_BYTES) await flush()
        group.push(entry)
        groupBytes += entry.compressedSize
      }
      await flush()
      return out
    },

    peek(name, length) {
      const entry = byName.get(name)
      if (!entry || entry.encrypted) return null
      try {
        const raw = withFile((source) => rawEntry(source, entry, length))
        if (entry.method === 0) return raw
        if (entry.method !== 8) return null
        // The start of the entry decompresses to at least as much of its start.
        const parts: Uint8Array[] = []
        new Inflate((chunk) => parts.push(chunk)).push(raw, false)
        const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
        let at = 0
        for (const part of parts) {
          out.set(part, at)
          at += part.length
        }
        return out
      } catch {
        return null
      }
    },
  }
}

const LOCAL_HEADER_BYTES = 30
const DIRECTORY_ENTRY_BYTES = 46

/** The entries' compressed bytes, as they are, in a ZIP of their own. */
function pack(source: ZipSource, wanted: readonly ZipEntry[]): Uint8Array {
  const parts = wanted.map((entry) => ({ entry, name: strToU8(entry.name), data: rawEntry(source, entry) }))
  let size = 22
  for (const p of parts) size += LOCAL_HEADER_BYTES + DIRECTORY_ENTRY_BYTES + p.name.length + p.data.length

  const out = new Uint8Array(size)
  const view = new DataView(out.buffer)
  const offsets: number[] = []
  let at = 0
  for (const p of parts) {
    offsets.push(at)
    view.setUint32(at, 0x04034b50, true)
    at += LOCAL_HEADER_BYTES
    out.set(p.data, at)
    at += p.data.length
  }
  const directory = at
  parts.forEach((p, i) => {
    view.setUint32(at, 0x02014b50, true)
    view.setUint16(at + 8, 0x800, true) // UTF-8 name
    view.setUint16(at + 10, p.entry.method, true)
    view.setUint32(at + 16, p.entry.crc, true)
    view.setUint32(at + 20, p.data.length, true)
    view.setUint32(at + 24, p.entry.size, true)
    view.setUint16(at + 28, p.name.length, true)
    view.setUint32(at + 42, offsets[i], true)
    out.set(p.name, at + DIRECTORY_ENTRY_BYTES)
    at += DIRECTORY_ENTRY_BYTES + p.name.length
  })
  view.setUint32(at, 0x06054b50, true)
  view.setUint16(at + 8, parts.length, true)
  view.setUint16(at + 10, parts.length, true)
  view.setUint32(at + 12, at - directory, true)
  view.setUint32(at + 16, directory, true)
  return out
}
