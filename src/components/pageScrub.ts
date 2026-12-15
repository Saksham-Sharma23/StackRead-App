/**
 * Page under a touch at fraction `f` of a bar showing `n` pages, where page
 * `p` is drawn at `p / n`: the inverse, so the knob lands under the finger.
 * Never page 0, never past the end. Pure, so the tests run it
 * (PageScrubber.tsx imports react-native and cannot load in Node).
 */
export function targetOf(f: number, n: number): number {
  return Math.max(1, Math.min(n, Math.round(f * n)))
}
