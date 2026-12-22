/**
 * Whether a PDF's position belongs to Find rather than to the reader (AUDIT7 R6).
 *
 * Looking a word up moves the page, and saving that lost the place it was looked
 * up from. So positions are not saved while Find is open, nor after it closes
 * until the reader moves from where it left them. The WebView page keeps the same
 * rule for itself (`find` in viewer.js); a PDF has no page script to do it.
 *
 * Pure, so the order the events arrive in can be tested.
 */
export interface SearchHold {
  /** The find bar is showing. */
  open: boolean
  /** Where the last jump landed; null until its own events have said. */
  landed: { page: number; offset: number | null } | null
}

/** Below this, an offset is the same place reported again. */
const SAME_OFFSET = 0.002

/**
 * Takes one position event. True: do not save it. `offset` is null for an event
 * that knows only the page; those come first, and the exact one follows.
 */
export function heldBySearch(hold: SearchHold, page: number, offset: number | null): boolean {
  const { landed } = hold
  if (hold.open || !landed) {
    hold.landed = { page, offset }
    return true
  }
  if (landed.page !== page) return false
  if (offset === null) return true
  if (landed.offset === null) {
    landed.offset = offset
    return true
  }
  return Math.abs(landed.offset - offset) < SAME_OFFSET
}
