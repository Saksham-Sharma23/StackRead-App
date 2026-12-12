import { create } from 'zustand'

/**
 * Files picked on the board for one action (AUDIT5 D1).
 *
 * Tidying thirty files one menu at a time is where people give up, so the
 * file menu's "Select" starts a mode in which a tap toggles a card instead of
 * opening it, and a bar offers Move and Remove for all of them at once.
 *
 * `ids` is replaced, never mutated, so a card's `has(id)` selector returns a
 * boolean that changes only when that card's own state does (CLAUDE.md §5.1).
 */
interface SelectionState {
  active: boolean
  ids: ReadonlySet<string>
  start: (fileId: string) => void
  toggle: (fileId: string) => void
  clear: () => void
}

const NONE: ReadonlySet<string> = new Set()

export const useSelection = create<SelectionState>((set) => ({
  active: false,
  ids: NONE,
  start: (fileId) => set({ active: true, ids: new Set([fileId]) }),
  toggle: (fileId) =>
    set((s) => {
      const ids = new Set(s.ids)
      if (ids.has(fileId)) ids.delete(fileId)
      else ids.add(fileId)
      return { ids }
    }),
  clear: () => set({ active: false, ids: NONE }),
}))
