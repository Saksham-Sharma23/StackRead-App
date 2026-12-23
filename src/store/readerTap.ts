import { create } from 'zustand'

/**
 * Taps the reader recognised on the page, and who gets the first say.
 *
 * The reader's tap gesture claims the touch when the finger lifts, so the
 * WebView underneath never sees the lift. Two things followed from that:
 *
 * - every tap became a long press there — a selected word. WebViewRenderer
 *   watches `n` and tells its page "that touch was a tap", which refuses the
 *   long press for that touch only ("taps are not long presses" in viewer.js);
 * - nothing in the page could be clicked: links, a workbook's sheet tabs, the
 *   Fit columns button. Found on a device, 2026-12-15.
 *
 * So a WebView page that is on screen registers as the `answerer`. A tap then
 * waits for it: the page looks at what is under the finger, clicks it if it
 * acts on a click, and answers. Only when it did not (or did not answer in
 * time) does the reader do its own thing — show or hide the bars, or turn a
 * page in a tap zone. A PDF does the same for its links (PdfRenderer), and
 * zooms on a second tap in one spot: its own view never saw the finger lift
 * either, so no PDF link and no double tap worked (found on a phone,
 * 2026-12-23). A picture has no answerer and acts at once.
 */
interface Pending {
  id: number
  act: () => void
}

/** The reader's response to the last tap, and whether it was a page turn. */
interface LastTap {
  act: () => void
  turns: boolean
}

interface ReaderTap {
  /** Counts taps; the page is told about each one. */
  n: number
  /** Where the last tap landed, in the pager's coordinates (dp). -1 when unknown. */
  x: number
  y: number
  /** The file whose page answers taps: the WebView document on screen, if any. */
  answerer: string | null
  pending: Pending | null
  last: LastTap | null
  /**
   * A tap at (x, y): `act` is the reader's own response, run unless the page
   * takes the tap. `turns` says that response is a page turn, so two in a row
   * are two pages and never a double tap.
   */
  tap: (x: number | undefined, y: number | undefined, act: () => void, turns?: boolean) => void
  /**
   * The last tap was the first of a double tap that zoomed. Its response has
   * already shown or hidden the bars; done again it puts them back, so zooming
   * leaves them as they were.
   */
  doubled: () => void
  /** The page's answer to tap `id`. */
  answer: (id: number, handled: boolean) => void
  setAnswerer: (fileId: string) => void
  clearAnswerer: (fileId: string) => void
}

/**
 * How long a tap waits for the page. The answer is one postMessage each way,
 * a few milliseconds; this only bounds a page that is busy or gone, so a tap
 * can never be lost, just late.
 */
export const TAP_ANSWER_MS = 200

export const useReaderTap = create<ReaderTap>((set, get) => ({
  n: 0,
  x: -1,
  y: -1,
  answerer: null,
  pending: null,
  last: null,
  doubled: () => {
    const { last } = get()
    set({ last: null })
    if (last && !last.turns) last.act()
  },
  tap: (x, y, act, turns = false) => {
    const n = get().n + 1
    const last = { act, turns }
    if (get().answerer === null || x === undefined || y === undefined) {
      set({ n, x: x ?? -1, y: y ?? -1, last })
      act()
      return
    }
    const pending = { id: n, act }
    set({ n, x, y, pending, last })
    setTimeout(() => {
      if (get().pending !== pending) return
      set({ pending: null })
      act()
    }, TAP_ANSWER_MS)
  },
  answer: (id, handled) => {
    const pending = get().pending
    if (!pending || pending.id !== id) return
    set({ pending: null })
    if (!handled) pending.act()
  },
  setAnswerer: (fileId) => set({ answerer: fileId }),
  clearAnswerer: (fileId) => {
    if (get().answerer === fileId) set({ answerer: null })
  },
}))
