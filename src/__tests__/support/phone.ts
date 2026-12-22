import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'

import type { Library } from '../../types.ts'

/*
 * A phone: real files that can be written, storage that survives a "restart",
 * and an index. For tests that follow a whole journey through the shipped
 * modules, such as back up, change phone, restore (AUDIT7 A4).
 *
 * `libraryOnDisk.ts` is the read-only version, which counts what is read.
 */

const root = mkdtempSync(join(tmpdir(), 'stackread-phone-'))
process.on('exit', () => rmSync(root, { recursive: true, force: true }))

const pathOf = (parts: unknown[]) =>
  join(...parts.map((p) => (typeof p === 'string' ? p : (p as { uri: string }).uri)))

/** Called before each file copy, so a test can fail or cancel in the middle. */
export const hooks: { beforeCopy?: (name: string) => void } = {}

export class PhoneFile {
  readonly uri: string
  constructor(...parts: unknown[]) {
    this.uri = pathOf(parts)
  }
  get name() {
    return basename(this.uri)
  }
  get exists() {
    return existsSync(this.uri)
  }
  get size() {
    return this.exists ? statSync(this.uri).size : 0
  }
  create() {
    writeFileSync(this.uri, '')
  }
  delete() {
    rmSync(this.uri)
  }
  async copy(to: PhoneFile) {
    hooks.beforeCopy?.(to.name)
    // Half a file first: a copy is not one instant.
    writeFileSync(to.uri, readFileSync(this.uri).subarray(0, 1))
    await new Promise((resolve) => setImmediate(resolve))
    copyFileSync(this.uri, to.uri)
  }
  async text() {
    return readFileSync(this.uri, 'utf8')
  }
  open(mode: string) {
    const fd = openSync(this.uri, mode)
    const size = this.size
    let offset = 0
    return {
      get offset() {
        return offset
      },
      set offset(at: number) {
        offset = at
      },
      size,
      readBytes(length: number) {
        const out = Buffer.alloc(length)
        const n = readSync(fd, out, 0, length, offset)
        offset += n
        return new Uint8Array(out.subarray(0, n))
      },
      writeBytes(chunk: Uint8Array) {
        offset += writeSync(fd, chunk, 0, chunk.length, offset)
      },
      close: () => closeSync(fd),
    }
  }
}

export class PhoneDirectory {
  readonly uri: string
  constructor(...parts: unknown[]) {
    this.uri = pathOf(parts)
  }
  get name() {
    return basename(this.uri)
  }
  get exists() {
    return existsSync(this.uri)
  }
  create() {
    mkdirSync(this.uri, { recursive: true })
  }
  delete() {
    rmSync(this.uri, { recursive: true })
  }
  list(): (PhoneFile | PhoneDirectory)[] {
    return readdirSync(this.uri, { withFileTypes: true }).map((e) =>
      e.isDirectory() ? new PhoneDirectory(this.uri, e.name) : new PhoneFile(this.uri, e.name),
    )
  }
}

const docs = new PhoneDirectory(root, 'files')
const cache = new PhoneDirectory(root, 'cache')

export const phone = {
  freeSpace: 10e9,
  kv: new Map<string, string | number | boolean>(),
  index: { groups: [], files: [] } as Library,
  /** Set to make the index refuse to open. */
  indexError: null as Error | null,
  library: join(docs.uri, 'library'),
  cache: cache.uri,
}

/** Empties the phone: a new one, or this one after "clear data". */
export function newPhone(): void {
  for (const dir of [docs, cache]) {
    rmSync(dir.uri, { recursive: true, force: true })
    dir.create()
  }
  mkdirSync(phone.library)
  phone.freeSpace = 10e9
  phone.kv.clear()
  phone.index = { groups: [], files: [] }
  phone.indexError = null
  hooks.beforeCopy = undefined
}
newPhone()

const kv = {
  getString: (k: string) => phone.kv.get(k),
  getNumber: (k: string) => phone.kv.get(k),
  getBoolean: (k: string) => phone.kv.get(k),
  set: (k: string, v: string | number | boolean) => void phone.kv.set(k, v),
  remove: (k: string) => void phone.kv.delete(k),
}

export const phoneStubs = {
  'expo-file-system': {
    File: PhoneFile,
    Directory: PhoneDirectory,
    FileMode: { ReadOnly: 'r', WriteOnly: 'r+' },
    Paths: {
      document: docs,
      cache,
      get availableDiskSpace() {
        return phone.freeSpace
      },
    },
  },
  'react-native-mmkv': { createMMKV: () => kv },
  'storage/db': {
    readLibrary: () => {
      if (phone.indexError) throw phone.indexError
      return structuredClone(phone.index)
    },
    replaceAll: (library: Library) => {
      if (phone.indexError) throw phone.indexError
      phone.index = structuredClone(library)
    },
    applyDiff() {},
    hasMigratedFromJson: () => true,
    markMigratedFromJson() {},
  },
  'ui/crashLog': { noteError() {} },
}
