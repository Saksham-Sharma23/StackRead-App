import { CLASSIC_CORNER, CLASSIC_FONTS, CLASSIC_KIT } from './makeKit'
import { useSkin } from './registry'
import type { LookFonts, LookKit } from './skin'

/**
 * What a shared component (a sheet, prompt, toast, error screen) needs from the
 * look in use: its type, its kit and its corner. Never null: every look has all
 * three, Classic included (AUDIT7 A2), so a shared part has one design and
 * nothing to fall back to.
 *
 * One hook rather than three so a component cannot take the look's fonts but
 * forget its corners.
 */
export interface KitStyle {
  fonts: LookFonts
  kit: LookKit
  /** The look's corner radius. */
  corner: number
}

const CLASSIC: KitStyle = Object.freeze({ fonts: CLASSIC_FONTS, kit: CLASSIC_KIT, corner: CLASSIC_CORNER })
const cache = new WeakMap<object, KitStyle>()

export function useKit(): KitStyle {
  const skin = useSkin()
  if (!skin) return CLASSIC
  // Same object for the same skin, so a memoised child sees no change.
  let k = cache.get(skin)
  if (!k) {
    k = { fonts: skin.fonts, kit: skin.kit, corner: skin.corner }
    cache.set(skin, k)
  }
  return k
}
