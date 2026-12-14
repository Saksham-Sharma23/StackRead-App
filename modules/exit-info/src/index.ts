import { requireOptionalNativeModule, type NativeModule } from 'expo'

/**
 * Why the previous process ended, when it was a crash (AUDIT6 C6).
 *
 * `requireOptionalNativeModule`, like `incoming-files` and `pdf-text`: this is
 * read at startup, and a build made before the module existed must report
 * nothing rather than fail to launch.
 */

export interface AbnormalExit {
  /** A Java crash, a crash in native code, or "application not responding". */
  reason: 'crash' | 'native-crash' | 'anr'
  /** When it happened, in milliseconds since the epoch. */
  at: number
  /** The system's one-line description; may be empty. */
  description: string
}

declare class ExitInfoNative extends NativeModule {
  lastAbnormalExit(): AbnormalExit | null
}

const native = requireOptionalNativeModule<ExitInfoNative>('ExitInfo')

/** The latest abnormal exit the system recorded, or null. Android 11+ only. */
export function lastAbnormalExit(): AbnormalExit | null {
  try {
    return native?.lastAbnormalExit() ?? null
  } catch {
    return null
  }
}
