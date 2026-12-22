/**
 * Keeps the screen on while something long runs (AUDIT7 D7).
 *
 * Android pauses the app soon after the screen goes off, so a large restore left
 * alone stopped part way. Lazily imported, as in the reader: a build made before
 * expo-keep-awake was added loses the feature, not the work.
 */
export async function whileAwake<T>(tag: string, work: () => Promise<T>): Promise<T> {
  const mod = await import('expo-keep-awake').catch(() => null)
  await mod?.activateKeepAwakeAsync(tag).catch(() => {})
  try {
    return await work()
  } finally {
    await mod?.deactivateKeepAwake(tag).catch(() => {})
  }
}
