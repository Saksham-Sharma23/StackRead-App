import type { LookFonts, LookKit } from './skin'
import { useSkin } from './registry'

/**
 * What a shared component (a sheet, prompt, toast, error screen) needs from the
 * look in use: its type, its kit and its corner. All null in Classic, where
 * each component keeps exactly the styles it always had.
 *
 * One hook rather than three so a component cannot take the look's fonts but
 * forget its corners — the half-styled state the "Current app" drawings showed.
 */
export interface KitStyle {
  fonts: LookFonts | null
  kit: LookKit | null
  /** The look's corner radius, or null to keep the component's own. */
  corner: number | null
}

const CLASSIC_KIT: KitStyle = Object.freeze({ fonts: null, kit: null, corner: null })
const cache = new WeakMap<object, KitStyle>()

export function useKit(): KitStyle {
  const skin = useSkin()
  if (!skin) return CLASSIC_KIT
  // Same object for the same skin, so a memoised child sees no change.
  let k = cache.get(skin)
  if (!k) {
    k = { fonts: skin.fonts, kit: skin.kit ?? null, corner: skin.corner }
    cache.set(skin, k)
  }
  return k
}
