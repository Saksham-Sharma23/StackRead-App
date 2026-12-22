import { useEffect, useState } from 'react'
import { AccessibilityInfo } from 'react-native'

/**
 * Whether TalkBack (or another screen reader) is on, live.
 *
 * For the reader's bars, which hide themselves: a control that has hidden can
 * be neither found nor heard (AUDIT7 U10).
 */
export function useScreenReader(): boolean {
  const [on, setOn] = useState(false)
  useEffect(() => {
    let live = true
    void AccessibilityInfo.isScreenReaderEnabled()
      .then((enabled) => {
        if (live) setOn(enabled)
      })
      .catch(() => {})
    const sub = AccessibilityInfo.addEventListener('screenReaderChanged', setOn)
    return () => {
      live = false
      sub.remove()
    }
  }, [])
  return on
}
