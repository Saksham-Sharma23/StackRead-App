import { useEffect, useState } from 'react'
import { StatusBar } from 'expo-status-bar'

/** How long the other colour is held after a cover goes: one drawn frame or two, never seen. */
const TURN_MS = 80

/**
 * The colour of the clock and battery, asked for again when it matters.
 *
 * Some phones (vivo's Android 16, found on 2026-12-23) recolour these icons to
 * suit whatever was last drawn under them, and only look again when the app asks
 * for a *different* colour. Reading a white page in a dark app turned them black;
 * back on the dark board the app asked for the white it had already asked for,
 * so nothing changed and the clock stayed black on black.
 *
 * So while something else has the top of the screen (`covered`: the document in
 * full screen, or the reader over the board) this asks for the opposite colour,
 * and for the right one once it is uncovered: always a change.
 */
export function StatusIcons({ light, covered }: { light: boolean; covered: boolean }) {
  const [turned, setTurned] = useState(covered)
  useEffect(() => {
    if (covered) {
      setTurned(true)
      return
    }
    const t = setTimeout(() => setTurned(false), TURN_MS)
    return () => clearTimeout(t)
  }, [covered])
  return <StatusBar style={light !== turned ? 'light' : 'dark'} />
}
