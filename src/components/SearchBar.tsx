import { useCallback, useEffect, useRef } from 'react'
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native'
import Animated, { FadeInUp, FadeOutUp } from 'react-native-reanimated'

import { searchLabel, useSearch } from '../store/search'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import type { Theme } from '../ui/theme'
import { Duration, Ease } from '../ui/motion'
import { StepButton } from './StepButton'
import { useKit } from '../looks/kit'

/**
 * Find-in-document bar, shown under the reader's top bar.
 *
 * ## Why the query is submitted on change rather than on a button
 *
 * A reader searching a book is looking for a word they already know is there,
 * and the useful feedback is the match count moving as they type. Waiting for a
 * submit turns two keystrokes of confirmation into a round trip.
 *
 * The cost is a full document walk per keystroke, which is why the input is
 * debounced below rather than posting on every character. 180ms is short enough
 * to feel live and long enough that typing a six-letter word is one search
 * rather than six.
 *
 * ## Why the count lives here and not in the top bar
 *
 * It belongs next to the thing it describes. The top bar already carries the
 * file and group pickers and the page stepper; adding a third number there
 * would make a row of unrelated digits.
 */

interface Props {
  fileId: string
  theme: Theme
  /** Sits below the top bar, which owns the safe-area inset. */
  topOffset: number
  /** Disabled formats (PDF, for now) show why rather than a dead input. */
  unsupportedReason?: string
}

/** Debounce for the live search. See the note above about typing. */
const TYPING_MS = 180

export function SearchBar({ fileId, theme, topOffset, unsupportedReason }: Props) {
  const query = useSearch((s) => s.query)
  const setQuery = useSearch((s) => s.setQuery)
  const submit = useSearch((s) => s.submit)
  const stepMatch = useSearch((s) => s.stepMatch)
  const goBack = useSearch((s) => s.goBack)
  const close = useSearch((s) => s.close)
  const status = useSearch((s) => s.byFile[fileId])
  const { fonts, kit } = useKit()
  // Clear of the phone's buttons when it is turned sideways (ui/sideRoom.ts).
  const insets = useSafeAreaInsets()

  const inputRef = useRef<TextInput>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Focused on mount so the keyboard is up and the reader can type
  // immediately — opening a search bar and then having to tap it is a wasted
  // step, and this bar only ever mounts because someone asked for it.
  useEffect(() => {
    const handle = setTimeout(() => inputRef.current?.focus(), 60)
    return () => clearTimeout(handle)
  }, [])

  useEffect(() => {
    return () => {
      if (timer.current) clearTimeout(timer.current)
    }
  }, [])

  const handleChange = useCallback(
    (text: string) => {
      setQuery(text)
      if (unsupportedReason) return

      if (timer.current) clearTimeout(timer.current)
      timer.current = setTimeout(() => submit(fileId, text), TYPING_MS)
    },
    [fileId, setQuery, submit, unsupportedReason],
  )

  // Enter runs the search immediately rather than waiting out the debounce, and
  // on a document already searched it advances — which is what Enter does in
  // every find bar the reader has used.
  const handleSubmit = useCallback(() => {
    if (unsupportedReason) return
    if (timer.current) clearTimeout(timer.current)

    if (status && status.query === query && status.total > 0) stepMatch(fileId, 1)
    else submit(fileId, query)
  }, [fileId, query, status, stepMatch, submit, unsupportedReason])

  const total = status?.total ?? 0
  const searched = Boolean(status && status.query === query && query.length > 0)

  const countLabel = unsupportedReason || !status || !searched ? '' : searchLabel(status)
  // Why there is nothing to step through, when that is not simply "no matches".
  const why = !searched
    ? ''
    : status?.failed
      ? 'This file could not be searched.'
      : status?.textless
        ? 'This file is pictures of pages, with no text to search.'
        : ''
  // Offered whatever the box says now: clearing it does not take them back.
  const away = status?.away === true

  return (
    <Animated.View
      entering={FadeInUp.duration(Duration.fast).easing(Ease.enter)}
      exiting={FadeOutUp.duration(Duration.fast).easing(Ease.exit)}
      style={[kit.float(theme), styles.bar, { top: topOffset + 6, left: 8 + insets.left, right: 8 + insets.right }]}
    >
      <View style={styles.row}>
      <TextInput
        ref={inputRef}
        value={query}
        onChangeText={handleChange}
        onSubmitEditing={handleSubmit}
        placeholder={unsupportedReason ?? 'Find in document'}
        placeholderTextColor={theme.fgFaint}
        accessibilityLabel="Find in document"
        editable={!unsupportedReason}
        style={[kit.field(theme), styles.input, { color: unsupportedReason ? theme.fgFaint : theme.fg }, fonts.body]}
        autoCorrect={false}
        autoCapitalize="none"
        returnKeyType="search"
        // Keeps the keyboard up while stepping through matches; dismissing it
        // on every jump would hide half the document the reader is scanning.
        blurOnSubmit={false}
        selectionColor={theme.accent}
      />

      {/*
        The count holds a fixed width so stepping from 9/40 to 10/40 does not
        shift the buttons beside it — a control that moves under the finger
        while being tapped repeatedly is the one thing this bar must not do.
      */}
      <Text
        style={[styles.count, { color: theme.fgDim }, fonts.metaStrong]}
        numberOfLines={1}
        accessibilityLiveRegion="polite"
      >
        {countLabel}
      </Text>

      <StepButton theme={theme} icon="back" glyph="‹" label="Previous match" disabled={total === 0} onPress={() => stepMatch(fileId, -1)} />
      <StepButton theme={theme} icon="right" glyph="›" label="Next match" disabled={total === 0} onPress={() => stepMatch(fileId, 1)} />
      <StepButton theme={theme} icon="x" glyph="✕" size={20} label="Close search" onPress={() => close(fileId)} />
      </View>

      {/*
        A match can be hundreds of pages from what they were reading, and
        nothing on the page led back (AUDIT7 R6).
      */}
      {(away || why !== '') && (
        <View style={styles.row}>
          <Text style={[styles.note, { color: theme.fgDim }, fonts.body]}>
            {why}
          </Text>
          {away && (
            <Pressable
              onPress={() => goBack(fileId)}
              accessibilityRole="button"
              style={({ pressed }) => [styles.back, pressed && { opacity: 0.6 }]}
            >
              <Text style={[styles.backText, { color: theme.accent }, fonts.metaStrong]}>
                Back to where you were
              </Text>
            </Pressable>
          )}
        </View>
      )}
    </Animated.View>
  )
}

const styles = StyleSheet.create({
  bar: { position: 'absolute', paddingLeft: 8, paddingVertical: 4 },
  row: { flexDirection: 'row', alignItems: 'center' },
  note: { flex: 1, fontSize: 13, paddingHorizontal: 10 },
  back: { minHeight: 48, justifyContent: 'center', paddingHorizontal: 12 },
  backText: { fontSize: 14 },
  input: { flex: 1, minWidth: 0, minHeight: 44, borderWidth: 0, fontSize: 15, paddingVertical: 0, paddingHorizontal: 12 },
  count: { fontSize: 13, fontVariant: ['tabular-nums'], minWidth: 58, textAlign: 'right' },
})
