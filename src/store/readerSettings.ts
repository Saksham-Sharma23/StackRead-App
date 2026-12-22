import { create } from 'zustand'

import { storage } from '../storage/mmkv'

/**
 * Typography and theme for the reader, ReadEra-style.
 *
 * Persisted app-wide rather than per file: a reader picks a comfortable size
 * once and expects every book to honour it.
 *
 * Applied as CSS custom properties on the viewer root, so changing a value
 * restyles instantly without re-parsing or re-sending the document.
 */

/**
 * `mist` and `dusk` are offered only by the optional looks' Display sheet
 * (TASKS3 L5). Classic's sheet never shows them, and if one is stored when the
 * app is back in Classic, the viewer draws it as `light` / `dark`.
 */
export type ReaderTheme = 'system' | 'light' | 'sepia' | 'mist' | 'dusk' | 'dark' | 'black'

export interface ReaderSettings {
  /** Base font size in px. */
  fontSize: number
  /** Unitless line-height multiplier. */
  lineHeight: number
  /** Horizontal page margin in px. */
  margin: number
  theme: ReaderTheme
}

export const DEFAULT_SETTINGS: ReaderSettings = {
  fontSize: 17,
  lineHeight: 1.65,
  margin: 22,
  theme: 'system',
}

export const FONT_SIZE_RANGE = { min: 12, max: 30, step: 1 }
export const LINE_HEIGHT_RANGE = { min: 1.2, max: 2.4, step: 0.1 }
export const MARGIN_RANGE = { min: 0, max: 56, step: 8 }

const KEY = 'readerSettings'

const THEMES: readonly ReaderTheme[] = ['system', 'light', 'sepia', 'mist', 'dusk', 'dark', 'black']

/**
 * Stored settings, each checked on its own (AUDIT7 S3), as `sanitizeAppearance`
 * does. They become the page's CSS, where a bad one is not refused: text of size
 * "NaN" or 0 is a blank page, in every book, until the settings are reset.
 */
export function sanitizeReaderSettings(raw: unknown): ReaderSettings {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const within = (value: unknown, range: { min: number; max: number }, fallback: number) =>
    typeof value === 'number' && Number.isFinite(value) ? Math.min(range.max, Math.max(range.min, value)) : fallback
  return {
    fontSize: within(r.fontSize, FONT_SIZE_RANGE, DEFAULT_SETTINGS.fontSize),
    lineHeight: within(r.lineHeight, LINE_HEIGHT_RANGE, DEFAULT_SETTINGS.lineHeight),
    margin: within(r.margin, MARGIN_RANGE, DEFAULT_SETTINGS.margin),
    theme: THEMES.find((t) => t === r.theme) ?? DEFAULT_SETTINGS.theme,
  }
}

function load(): ReaderSettings {
  try {
    const raw = storage.getString(KEY)
    if (!raw) return { ...DEFAULT_SETTINGS }
    return sanitizeReaderSettings(JSON.parse(raw))
  } catch {
    return { ...DEFAULT_SETTINGS }
  }
}

interface ReaderSettingsState extends ReaderSettings {
  set: <K extends keyof ReaderSettings>(key: K, value: ReaderSettings[K]) => void
  reset: () => void
  /** What is saved, and putting it back: for a backup. */
  saved: () => ReaderSettings
  restore: (raw: unknown) => void
}

export const useReaderSettings = create<ReaderSettingsState>((setState, get) => ({
  ...load(),

  set: (key, value) =>
    setState(() => {
      const next = { ...current(get()), [key]: value }
      storage.set(KEY, JSON.stringify(next))
      return next as Partial<ReaderSettingsState>
    }),

  reset: () =>
    setState(() => {
      storage.set(KEY, JSON.stringify(DEFAULT_SETTINGS))
      return { ...DEFAULT_SETTINGS }
    }),

  saved: () => current(get()),
  restore: (raw) =>
    setState(() => {
      const next = sanitizeReaderSettings(raw)
      storage.set(KEY, JSON.stringify(next))
      return next
    }),
}))

/** The persisted slice, without the actions. */
function current(s: ReaderSettingsState): ReaderSettings {
  return {
    fontSize: s.fontSize,
    lineHeight: s.lineHeight,
    margin: s.margin,
    theme: s.theme,
  }
}

/** Clamps a value to a range and its step, for the +/- controls. */
export function stepValue(
  value: number,
  delta: number,
  range: { min: number; max: number; step: number },
): number {
  const next = Math.round((value + delta * range.step) * 100) / 100
  return Math.min(range.max, Math.max(range.min, next))
}
