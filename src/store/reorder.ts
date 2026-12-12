/**
 * Moves `fileId` to where `targetId` is, in a group's full order.
 *
 * ## Why ids and not indices
 *
 * A row shows the group's *visible* files. Those in their undo window
 * (`pendingRemoval.hiddenIds`) are left out, but they stay in the stored
 * order until the removal commits. Indices from the row therefore addressed a
 * different list from the one the store spliced. With a hidden file to the
 * left, a drag moved the dragged card's neighbour instead
 * ([AUDIT5 A5](../../AUDIT5.md)).
 *
 * Ids mean the same thing in both lists. The result matches a splice on the
 * visible list: moving right, the file lands just after the target; moving
 * left, just before it. Hidden files keep their places relative to the
 * others, so an undo puts the removed file back where it was.
 *
 * Returns null when nothing should change. No imports, so the tests run it
 * directly.
 */
export function moveToTarget(order: readonly string[], fileId: string, targetId: string): string[] | null {
  if (fileId === targetId) return null
  const from = order.indexOf(fileId)
  const to = order.indexOf(targetId)
  if (from < 0 || to < 0) return null

  const next = order.filter((id) => id !== fileId)
  const at = next.indexOf(targetId)
  next.splice(from < to ? at + 1 : at, 0, fileId)
  return next
}

/**
 * A group's files as the board shows them: without those in their undo window
 * (AUDIT5 E2).
 *
 * The one definition. The row, the reader's file list, "Move left/right",
 * switching group and the delete-group count each used to filter the stored
 * order themselves, with slightly different expressions; an index taken from
 * one list and used on another was A5. Returns the same array when nothing is
 * hidden, so memos keep their identity.
 */
export function visibleIds(ids: readonly string[], hidden: ReadonlySet<string>): readonly string[] {
  for (const id of ids) if (hidden.has(id)) return ids.filter((x) => !hidden.has(x))
  return ids
}
