import { closeSync, fstatSync, mkdtempSync, openSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/*
 * A library folder of real files, behind the part of `expo-file-system` that the
 * reading code uses. It counts what is read, because for a large file that is
 * the point: opening one must not read it.
 */

export const reads = {
  /** Bytes read through a handle since the last `resetReads`. */
  ranged: 0,
  /** Times a file was read whole. */
  whole: 0,
  /** Handles open now. */
  open: 0,
}

export function resetReads(): void {
  reads.ranged = 0
  reads.whole = 0
}

const dir = mkdtempSync(join(tmpdir(), 'stackread-test-'))
process.on('exit', () => rmSync(dir, { recursive: true, force: true }))

export const libraryPath = (name: string) => join(dir, name)

/** Puts a file in the library. */
export function store(name: string, bytes: Uint8Array | string): string {
  writeFileSync(libraryPath(name), bytes)
  return name
}

class FakeFile {
  readonly #path: string
  constructor(_dir: unknown, name: string) {
    this.#path = libraryPath(name)
  }
  get exists(): boolean {
    return statSync(this.#path, { throwIfNoEntry: false }) !== undefined
  }
  get size(): number {
    return statSync(this.#path).size
  }
  async bytes(): Promise<Uint8Array> {
    reads.whole++
    return new Uint8Array(readFileSync(this.#path))
  }
  async text(): Promise<string> {
    reads.whole++
    return readFileSync(this.#path, 'utf8')
  }
  open() {
    const fd = openSync(this.#path, 'r')
    reads.open++
    let offset = 0
    return {
      get offset() {
        return offset
      },
      set offset(at: number) {
        offset = at
      },
      size: fstatSync(fd).size,
      readBytes(length: number): Uint8Array {
        const out = Buffer.alloc(length)
        const n = readSync(fd, out, 0, length, offset)
        offset += n
        reads.ranged += n
        return new Uint8Array(out.subarray(0, n))
      },
      close() {
        reads.open--
        closeSync(fd)
      },
    }
  }
}

/** Stand-ins for `runOnFakeDevice`: this library, and a worker that runs in place. */
export const libraryStubs = {
  'expo-file-system': { File: FakeFile, FileMode: { ReadOnly: 'r', WriteOnly: 'w' } },
  'storage/paths': { LIBRARY_DIR: dir },
  'react-native-worklets': {
    createWorkletRuntime: (name: string) => ({ name }),
    runOnRuntimeAsync: async (_runtime: unknown, work: (...args: unknown[]) => unknown, ...args: unknown[]) =>
      work(...args),
  },
}
