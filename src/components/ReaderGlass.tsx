import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useWindowDimensions } from 'react-native'

import { takeScreenPicture, type ScreenPicture } from '../../modules/screen-picture/src'
import { useKit } from '../looks/kit'
import { useAppearance } from '../store/appearance'
import { useReaderSettings } from '../store/readerSettings'
import { GlassPicture } from '../ui/Glass'
import type { Theme } from '../ui/theme'

/**
 * Gives the reader's sheets and ⋯ menu something to be glass over: a small
 * picture of the page, taken as one of them opens (ui/Glass, AUDIT6 F1).
 *
 * A component around the sheets rather than a hook in the screen, so changing
 * the type size in Display re-renders this and not the reader.
 */

/**
 * How wide the picture is, in pixels.
 *
 * It is only ever seen blurred. The blur starts by shrinking it four times, so
 * this is as small as it can be before the glass turns blocky.
 */
const PICTURE_WIDTH = 432

/**
 * When to take it again after the page changes under an open sheet. Twice: most
 * pages have redrawn by the first, and nothing says when a long one has.
 */
const RETAKE_MS = [300, 1000]

export function ReaderGlass({ open, theme, children }: { open: boolean; theme: Theme; children: ReactNode }) {
  const { kit } = useKit()
  const wanted = open && kit.sheet(theme).glass !== null
  const { width, height } = useWindowDimensions()
  // Whatever changes how the page looks while a sheet is up: Display can turn a
  // white page black under itself. One string, so the selectors stay primitive.
  const settings = useReaderSettings((s) => `${s.theme} ${s.fontSize} ${s.lineHeight} ${s.margin}`)
  const font = useAppearance((a) => a.readingFont)
  const page = `${settings} ${font} ${theme.bg} ${width}x${height}`

  /*
   * The last picture is kept until the next one lands. A closing sheet still
   * needs it, and an opening one is barely on screen before its own arrives.
   */
  const [picture, setPicture] = useState<ScreenPicture | null>(null)
  const taken = useRef(false)

  useEffect(() => {
    if (!wanted) {
      taken.current = false
      return
    }
    let live = true
    const take = () => {
      void takeScreenPicture(PICTURE_WIDTH).then((p) => {
        if (live && p) setPicture(p)
      })
    }
    // At once for a sheet that is opening; once the page has settled for a change under it.
    const timers = taken.current ? RETAKE_MS.map((ms) => setTimeout(take, ms)) : []
    if (!taken.current) take()
    taken.current = true
    return () => {
      live = false
      timers.forEach(clearTimeout)
    }
  }, [wanted, page])

  return <GlassPicture picture={picture}>{children}</GlassPicture>
}
