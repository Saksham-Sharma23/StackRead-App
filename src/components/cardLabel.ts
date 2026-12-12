/**
 * What TalkBack says for a card (AUDIT5 D11): its type, its name and how far
 * into it the reader is. The card was an unlabelled pressable, so TalkBack
 * read whatever text fragments it found inside, in no useful order.
 *
 * Shared by Classic's card and the looks' card, so they cannot drift.
 */
export function cardLabel(format: string, name: string, progress: number): string {
  const read = progress >= 100 ? ', finished' : progress > 0 ? `, ${Math.round(progress)} percent read` : ''
  return `${format}, ${name}${read}`
}

/**
 * The most a card's text grows with the system font size (AUDIT5 D11).
 *
 * Cards are a fixed size on the board, so text at 200% clipped mid-word. At
 * this cap a two-line name still fits; the full name is always in the label
 * above and in the reader.
 */
export const CARD_FONT_SCALE = 1.3
