import { IMAGE_HEAD_BYTES, IMAGE_HEAD_BYTES_MAX, imageSize } from './imageSize.ts'

/** What this needs of an `ArchiveHandle`. */
interface Peekable {
  peek?(name: string, length: number): Uint8Array | null
}

/**
 * The attributes that mark a picture's place in the page, for the viewer to fill
 * in as the reader comes near it (AUDIT7 R2, R5).
 *
 *  - `data-sr-img`: the token it is asked for by;
 *  - `data-sr-len`: its bytes, which is how the viewer decides how many to hold;
 *  - `data-sr-size`: its width and height when the file says, so the page is laid
 *    out right before it arrives.
 */
export function pictureAttributes(archive: Peekable, path: string, token: string, bytes: number): string {
  const size = sizeOf(archive, path)
  return `data-sr-img="${token}" data-sr-len="${bytes}"${size ? ` data-sr-size="${size.w}x${size.h}"` : ''}`
}

function sizeOf(archive: Peekable, path: string) {
  if (!archive.peek) return null
  const head = archive.peek(path, IMAGE_HEAD_BYTES)
  if (!head) return null
  const size = imageSize(head)
  // A JPEG that says nothing yet has something large before its size.
  if (size || head[0] !== 0xff || head[1] !== 0xd8) return size
  const more = archive.peek(path, IMAGE_HEAD_BYTES_MAX)
  return more && imageSize(more)
}
