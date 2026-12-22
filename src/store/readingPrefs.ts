import { create } from 'zustand'

import { storage } from '../storage/mmkv'

/**
 * How the reader behaves, as opposed to how the page looks (`readerSettings`,
 * which travels to the viewer). AUDIT5 D5 and D8.
 *
 * Toggled from the reader's ⋯ menu, which every look shares, so each control
 * exists once rather than once per Display sheet.
 */
export interface ReadingPrefs {
  /**
   * Keeps the screen on while a document is open (D5). On by default: the
   * system's 30-second timeout dims the page mid-paragraph, which is the most
   * common complaint about reading apps. Released whenever the reader closes or
   * the app leaves the foreground.
   */
  keepAwake: boolean
  /**
   * Tap the left or right third of the page to move back or forward a screen
   * (D8). Off by default, because it changes what a tap does: the middle third
   * still shows and hides the bars.
   */
  tapZones: boolean
  /** Holds the reader in its current orientation (D8). */
  rotationLocked: boolean
}

const DEFAULTS: ReadingPrefs = { keepAwake: true, tapZones: false, rotationLocked: false }
const KEY = 'readingPrefs'

/** Stored switches, each kept only if it is one (AUDIT7 S3). */
export function sanitizeReadingPrefs(raw: unknown): ReadingPrefs {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const flag = (key: keyof ReadingPrefs) => (typeof r[key] === 'boolean' ? r[key] : DEFAULTS[key])
  return { keepAwake: flag('keepAwake'), tapZones: flag('tapZones'), rotationLocked: flag('rotationLocked') }
}

function load(): ReadingPrefs {
  try {
    const raw = storage.getString(KEY)
    return sanitizeReadingPrefs(raw ? JSON.parse(raw) : null)
  } catch {
    return { ...DEFAULTS }
  }
}

interface ReadingPrefsState extends ReadingPrefs {
  toggle: (key: keyof ReadingPrefs) => void
  /** What is saved, and putting it back: for a backup. */
  saved: () => ReadingPrefs
  restore: (raw: unknown) => void
}

export const useReadingPrefs = create<ReadingPrefsState>((set, get) => ({
  ...load(),
  toggle: (key) => {
    const next = { ...get().saved(), [key]: !get()[key] }
    storage.set(KEY, JSON.stringify(next))
    set(next)
  },
  // Every value it holds, and nothing else: the actions are dropped with it.
  saved: () => sanitizeReadingPrefs(get()),
  restore: (raw) => {
    const next = sanitizeReadingPrefs(raw)
    storage.set(KEY, JSON.stringify(next))
    set(next)
  },
}))
