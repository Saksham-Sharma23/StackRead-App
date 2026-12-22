import { create } from 'zustand'

/**
 * Undo for actions that take effect at once, such as "Start over" (AUDIT7 U11).
 *
 * A removal has its own store (`pendingRemoval`), because it waits: the file is
 * deleted only when its window closes. Here the change is already made, and the
 * notice holds what puts it back. Losing one, to a kill or by leaving the
 * board, loses the way back and nothing else.
 *
 * Kept free of React Native so the tests run it directly.
 */

/** The same time a removal offers. */
export const UNDO_NOTICE_MS = 5000

export interface UndoNotice {
  id: string
  label: string
  undo: () => void
}

interface UndoNoticeState {
  notices: UndoNotice[]
  /** Shows a notice. One with the same id replaces the first, and its undo. */
  offer: (notice: UndoNotice) => void
  /** Puts it back, and takes the notice away. */
  undo: (id: string) => void
  dismiss: (id: string) => void
}

const timers = new Map<string, ReturnType<typeof setTimeout>>()

export const useUndoNotice = create<UndoNoticeState>((set, get) => ({
  notices: [],

  offer: (notice) => {
    clearTimeout(timers.get(notice.id))
    timers.set(notice.id, setTimeout(() => get().dismiss(notice.id), UNDO_NOTICE_MS))
    set((s) => ({ notices: [...s.notices.filter((n) => n.id !== notice.id), notice] }))
  },

  undo: (id) => {
    const notice = get().notices.find((n) => n.id === id)
    get().dismiss(id)
    notice?.undo()
  },

  dismiss: (id) => {
    clearTimeout(timers.get(id))
    timers.delete(id)
    set((s) => ({ notices: s.notices.filter((n) => n.id !== id) }))
  },
}))
