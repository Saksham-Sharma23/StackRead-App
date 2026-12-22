import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { AppState, BackHandler, Modal, Pressable, StyleSheet, Text, View } from 'react-native'
import * as SplashScreen from 'expo-splash-screen'
import { StatusBar } from 'expo-status-bar'

import { setHiddenFromRecents } from '../../modules/app-privacy/src'
import { useKit } from '../looks/kit'
import { useAppLock } from '../store/appLock'
import { useLibrary } from '../store/library'
import { authenticate } from '../ui/deviceAuth'
import { useTheme } from '../ui/theme'

/**
 * Stands between the app and whoever is holding the phone (AUDIT7 S3).
 *
 * At start the app is not mounted at all until it is unlocked, so there is
 * nothing behind the lock to show, open or announce. Later it stays mounted, so
 * an open document is still where it was, and the lock is a `Modal`: anything
 * less would be drawn under a sheet that was open when the app was left.
 */
export function AppLock({ children }: { children: ReactNode }) {
  const enabled = useAppLock((s) => s.enabled)
  const locked = useAppLock((s) => s.locked)
  const [opened, setOpened] = useState(!locked)
  if (!locked && !opened) setOpened(true)

  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => {
      // Not `inactive`: that is a passing state, not leaving.
      if (next === 'background') useAppLock.getState().left()
      else if (next === 'active') useAppLock.getState().returned()
    })
    return () => sub.remove()
  }, [])

  useEffect(() => setHiddenFromRecents(enabled), [enabled])

  if (!opened) return <LockScreen />
  return (
    <>
      {children}
      <Modal
        visible={locked}
        animationType="none"
        statusBarTranslucent
        navigationBarTranslucent
        onRequestClose={() => BackHandler.exitApp()}
      >
        <LockScreen />
      </Modal>
    </>
  )
}

function LockScreen() {
  const theme = useTheme()
  const { fonts, kit } = useKit()
  const asking = useRef(false)

  const ask = useCallback(async () => {
    if (asking.current) return
    asking.current = true
    const result = await authenticate('Unlock StackRead')
    asking.current = false
    /*
     * A phone with no screen lock has nothing to ask for. Its owner removed it,
     * which takes the PIN, and shutting them out would lose them their library.
     */
    if (result !== 'refused') useAppLock.getState().unlock()
  }, [])

  useEffect(() => {
    // The splash is held for the library, which is not on screen yet.
    void SplashScreen.hideAsync().catch(() => {})
    // Read now, so the board is there the moment it is unlocked.
    void useLibrary.getState().load()

    if (AppState.currentState === 'active') void ask()
    // Coming back to it asks again, unless it was the PIN screen that was left:
    // then cancelling would only bring it up once more.
    let leftWhileAsking = false
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'background') leftWhileAsking = asking.current
      else if (next === 'active' && !leftWhileAsking) void ask()
    })
    return () => sub.remove()
  }, [ask])

  const fill = kit?.primary(theme)
  return (
    <View style={[styles.root, { backgroundColor: theme.bg }]}>
      <StatusBar style={theme.dark ? 'light' : 'dark'} />
      <Text style={[styles.title, { color: theme.fg }, fonts?.title]} accessibilityRole="header">
        StackRead is locked
      </Text>
      <Text style={[styles.body, { color: theme.fgDim }, fonts?.body]}>
        Use your fingerprint, face or screen lock to open it.
      </Text>
      <Pressable
        onPress={() => void ask()}
        accessibilityRole="button"
        style={({ pressed }) => [
          styles.button,
          { backgroundColor: theme.accent },
          fill && [kit!.button, styles.kitButton, { backgroundColor: fill.fill }],
          pressed && styles.pressed,
        ]}
      >
        <Text style={[styles.buttonText, { color: fill ? fill.ink : '#fff' }, fonts?.strong]}>Unlock</Text>
      </Pressable>
    </View>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, gap: 10 },
  title: { fontSize: 20, fontWeight: '600', textAlign: 'center' },
  body: { fontSize: 15, lineHeight: 21, textAlign: 'center', maxWidth: 420 },
  button: { marginTop: 14, minWidth: 200, minHeight: 48, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  kitButton: { paddingVertical: 0 },
  pressed: { opacity: 0.75 },
  buttonText: { fontSize: 16, fontWeight: '600' },
})
