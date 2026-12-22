/**
 * Scrolling a row by holding a card at its edge (AUDIT7 U14).
 *
 * A lifted card could only be dropped on slots already on screen, so moving a
 * file ten places meant three drags with a scroll between each. The arithmetic
 * is here, free of React Native, so the tests can run it.
 */

/** How close to the row's edge a finger starts it scrolling, in dp. */
export const EDGE_ZONE = 56
/** The fastest it scrolls, in dp a second: about three cards. */
export const EDGE_SPEED = 900

/** -1 (scroll back) to 1 (scroll on), growing towards the edge; 0 away from both. */
export function edgePull(x: number, left: number, width: number): number {
  'worklet'
  const fromLeft = x - left
  const fromRight = left + width - x
  if (fromLeft < EDGE_ZONE) return -Math.min(1, (EDGE_ZONE - fromLeft) / EDGE_ZONE)
  if (fromRight < EDGE_ZONE) return Math.min(1, (EDGE_ZONE - fromRight) / EDGE_ZONE)
  return 0
}

/** Where the row is after `ms` of `pull`, never past either end. */
export function edgeScroll(offset: number, pull: number, ms: number, content: number, width: number): number {
  'worklet'
  const end = Math.max(0, content - width)
  return Math.max(0, Math.min(end, offset + pull * EDGE_SPEED * (ms / 1000)))
}

/** The slot a card lands in: its own, moved by the finger and by the row, within its group. */
export function landingSlot(index: number, moved: number, slot: number, count: number): number {
  'worklet'
  return Math.max(0, Math.min(count - 1, index + Math.round(moved / slot)))
}
