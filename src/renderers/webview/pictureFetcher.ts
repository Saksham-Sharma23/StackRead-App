import type { PreparedImage } from './prepare'

/**
 * The host's half of loading pictures as the page asks (AUDIT7 R2, R5).
 *
 * The page knows where the reader is, so it decides what it needs and what it
 * can drop (`planPictures` in viewer.js) and sends its next few, nearest first.
 * Each list replaces the one before: after a jump, what was wanted a moment ago
 * no longer matters.
 *
 * One at a time, because each crosses the bridge as one long string, and posting
 * several together freezes the page for as long as they all take.
 *
 * Free of React and the device, so the tests run it.
 */

type FetchImages = (tokens: string[]) => Promise<PreparedImage[]>

export interface PictureMessage {
  type: 'image'
  token: string
  mime?: string
  /** Base64. Absent when the picture could not be read: the page says so in its place. */
  data?: string
}

export interface PictureFetcher {
  /** The page's current list. Ignored while paused. */
  want(tokens: readonly string[]): void
  /** The page is on screen and will take answers. Have it ask again after this. */
  resume(): void
  /** It is not: nothing more is read, and an answer on its way is dropped. */
  pause(): void
}

export function createPictureFetcher(
  /** The document's `fetchImages` now, or undefined. */
  current: () => FetchImages | undefined,
  encode: (bytes: Uint8Array) => Promise<string>,
  send: (message: PictureMessage) => void,
): PictureFetcher {
  let wanted: string[] = []
  let running = false
  /** The one on its way. The page still lists it until it lands. */
  let fetching: string | null = null

  const pump = async (): Promise<void> => {
    if (fetching !== null) return
    for (;;) {
      const fetchImages = current()
      const token = running && fetchImages ? wanted.shift() : undefined
      if (token === undefined || !fetchImages) break
      fetching = token

      const message: PictureMessage = { type: 'image', token }
      try {
        const [image] = await fetchImages([token])
        if (image) {
          message.data = await encode(image.bytes)
          message.mime = image.mime
        }
      } catch {
        // Sent without its bytes.
      }
      /*
       * Dropped if the page went away meanwhile; a new one asks for itself. Told
       * by the fetcher, not by the document: that is also replaced when a book
       * finishes loading, and dropping the answer then left the page waiting for
       * a picture it would not ask for twice.
       */
      if (running && current() === fetchImages) send(message)
    }
    fetching = null
  }

  return {
    want(tokens) {
      if (!running) return
      wanted = tokens.filter((t) => t !== fetching)
      void pump()
    },
    resume() {
      running = true
    },
    pause() {
      running = false
      wanted = []
    },
  }
}
