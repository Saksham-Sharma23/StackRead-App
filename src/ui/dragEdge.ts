/**
 * The arithmetic of dragging a card along its row, free of React Native so the
 * tests can run it: where every card stands, which slot the held one is over,
 * and scrolling the row by holding a card at its edge (AUDIT7 U14).
 */

/** Which slot each file's card stands in, by id. */
export type Slots = Readonly<Record<string, number>>

export function slotsOf(ids: readonly string[]): Slots {
  return Object.fromEntries(ids.map((id, i) => [id, i]))
}

/** The same row with one card moved to `to`: the ones between step over by one to make room. */
export function moveSlot(slots: Slots, id: string, to: number): Slots {
  'worklet'
  const from = slots[id]
  if (from === undefined || from === to) return slots
  const next: Record<string, number> = {}
  for (const key in slots) {
    const at = slots[key]
    next[key] = at > from && at <= to ? at - 1 : at < from && at >= to ? at + 1 : at
  }
  next[id] = to
  return next
}

/**
 * How far past the middle of the gap a card must be before the others step
 * aside, in slots. At exactly half, a finger resting on the line would send its
 * neighbour back and forth.
 */
export const STEP = 0.6

/** The slot a card at `x` is over, given the one it was last over; always one of its own group's. */
export function slotUnder(x: number, slot: number, last: number, count: number): number {
  'worklet'
  const at = x / slot
  const to = Math.abs(at - last) < STEP ? last : Math.round(at)
  return Math.max(0, Math.min(count - 1, to))
}

/** How much of the finger's movement a card follows once past the end. */
const GIVE = 0.25

/** Where a card dragged to `x` is drawn: under the finger, and held back past either end of its group. */
export function heldX(x: number, last: number): number {
  'worklet'
  if (x < 0) return x * GIVE
  if (x > last) return last + (x - last) * GIVE
  return x
}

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
