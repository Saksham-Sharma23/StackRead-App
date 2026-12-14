import type { FileFormat } from '../types'

/**
 * Folio's cover tints by format, [paper, ink]. Pure data in its own module so
 * startup-graph components (the long-press preview) can use them without
 * importing the Folio skin, which loads only when Folio is drawn.
 *
 * Quiet and desaturated, one family per format so a row reads at a glance;
 * comics are the one dark cover in light mode (and the one light cover in
 * dark), as comic covers usually are.
 */
export type Tone = readonly [string, string]

/*
 * Complete over `FileFormat` on purpose: a new format fails to compile until
 * it is given a tint (CLAUDE.md §3.1). Moving these tables here as `Partial`
 * silently dropped eight formats to the text tint (AUDIT6 F3).
 */
const LIGHT: Record<FileFormat, Tone> = {
  pdf: ['#F1E8DF', '#6B3A26'],
  epub: ['#E6E5F4', '#3C3785'],
  comic: ['#1D1D1F', '#F5F5F7'],
  docx: ['#E2ECF6', '#1F4A75'],
  xlsx: ['#E2F0E7', '#22593A'],
  csv: ['#E2F0E7', '#22593A'],
  markdown: ['#ECEEF1', '#3A3F47'],
  text: ['#EFEDE8', '#45413A'],
  html: ['#E9EEF5', '#2B4A6F'],
  image: ['#E8E8ED', '#3A3A3C'],
  archive: ['#ECEAE4', '#4A463E'],
  // Each joins the family it reads like (AUDIT5 X3).
  fb2: ['#E6E5F4', '#3C3785'],
  odt: ['#E2ECF6', '#1F4A75'],
  rtf: ['#E2ECF6', '#1F4A75'],
  slides: ['#F6E6DC', '#7A3416'],
  notebook: ['#F4EADF', '#6E3F12'],
  mime: ['#E9EEF5', '#2B4A6F'],
  tiff: ['#E8E8ED', '#3A3A3C'],
  mobi: ['#E6E5F4', '#3C3785'],
}

const DARK: Record<FileFormat, Tone> = {
  pdf: ['#3A2A22', '#F1D9C9'],
  epub: ['#2A2848', '#D9D6FA'],
  comic: ['#F5F5F7', '#1D1D1F'],
  docx: ['#1E3147', '#CFE2F6'],
  xlsx: ['#1D3527', '#CDEBD8'],
  csv: ['#1D3527', '#CDEBD8'],
  markdown: ['#2C2C2E', '#E5E5EA'],
  text: ['#2A2925', '#E8E4DA'],
  html: ['#1F2A3A', '#D0DEF0'],
  image: ['#2C2C2E', '#E5E5EA'],
  archive: ['#2E2C27', '#E6E1D6'],
  fb2: ['#2A2848', '#D9D6FA'],
  odt: ['#1E3147', '#CFE2F6'],
  rtf: ['#1E3147', '#CFE2F6'],
  slides: ['#3A261C', '#F6D7C6'],
  notebook: ['#382A1C', '#F2DCC4'],
  mime: ['#1F2A3A', '#D0DEF0'],
  tiff: ['#2C2C2E', '#E5E5EA'],
  mobi: ['#2A2848', '#D9D6FA'],
}

export function toneOf(dark: boolean, format: FileFormat): Tone {
  // A format read from newer data than this build knows reads as text.
  return (dark ? DARK : LIGHT)[format] ?? (dark ? DARK_TEXT : LIGHT_TEXT)
}

const LIGHT_TEXT: Tone = ['#EFEDE8', '#45413A']
const DARK_TEXT: Tone = ['#2A2925', '#E8E4DA']
