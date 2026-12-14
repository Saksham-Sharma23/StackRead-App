import { storage, LAST_CRASH_KEY, LAST_EXIT_SEEN_KEY, RECENT_PROBLEMS_KEY } from '../storage/mmkv'
import { lastAbnormalExit } from '../../modules/exit-info/src'
import { scrubPaths } from './scrub'
import { nativeExitRecord, parseCrashRecord, type CrashReportRecord } from './crashReport'

/**
 * A minimal record of the errors that take the app down.
 *
 * ## Why this exists
 *
 * A release build that hits an uncaught JS error exits, and the only trace is a
 * logcat line nobody captured ([AUDIT4 A10](../../docs/history/AUDIT4.md)). This keeps the
 * last fatal error in MMKV — written synchronously, before the default handler
 * kills the process — and reports it on the next launch, so "it crashed when I
 * went back" comes with a message and a stack.
 *
 * It is also the seam crash reporting (TASKS2 R7-1) plugs into: one place sees
 * every fatal error and every error a boundary caught. Reporting is
 * user-initiated — the next launch offers to email the record
 * (`ui/crashReport.ts`) — because PRIVACY.md promises nothing leaves the
 * device on its own.
 *
 * ## What is recorded
 *
 * The message, the error's name, the first stack frames and where it was caught.
 * Never document names or paths that the app adds itself — the logging rule in
 * AUDIT3 §2.4 applies doubly to anything that may one day leave the device.
 */

/** Stack frames kept. Enough to find the throw; short enough to stay cheap. */
const STACK_LINES = 12

/** Hard cap on the stored record, so a pathological message cannot bloat MMKV. */
const MAX_RECORD_CHARS = 4000

export interface CrashRecord {
  at: number
  where: string
  fatal: boolean
  name: string
  message: string
  stack: string
}

function describe(error: unknown, where: string, fatal: boolean): CrashRecord {
  const e = error instanceof Error ? error : new Error(String(error))
  return {
    at: Date.now(),
    where,
    fatal,
    name: e.name,
    message: scrubPaths(e.message).slice(0, 500),
    stack: scrubPaths((e.stack ?? '').split('\n').slice(0, STACK_LINES).join('\n')),
  }
}

/**
 * Records an error. Called by the global handler for fatal errors and by error
 * boundaries for the ones they contain. Never throws: a logger that can crash
 * would turn every caught error into an uncaught one.
 */
export function noteError(error: unknown, where: string, fatal = false): void {
  try {
    const record = describe(error, where, fatal)
    console.error(`[stackread] ${fatal ? 'FATAL' : 'caught'} in ${where}: ${record.name}: ${record.message}`)
    if (fatal) storage.set(LAST_CRASH_KEY, JSON.stringify(record).slice(0, MAX_RECORD_CHARS))
    else rememberProblem(record)
  } catch {
    // Nothing left to do.
  }
}

let installed = false

/**
 * Wraps React Native's global error handler so fatal errors are recorded first.
 *
 * The default handler still runs afterwards and still ends the process on a
 * fatal error. Swallowing it would leave the app running in whatever state the
 * throw interrupted, which is worse than a restart.
 */
export function installCrashLog(): void {
  if (installed || typeof ErrorUtils === 'undefined') return
  installed = true

  const previous = ErrorUtils.getGlobalHandler()
  ErrorUtils.setGlobalHandler((error, isFatal) => {
    noteError(error, 'global', isFatal === true)
    previous(error, isFatal)
  })

  reportPreviousCrash()
}

/** The previous session's fatal error, held until the UI offers to report it. */
let pendingReport: CrashReportRecord | null = null

/**
 * Logs, then clears, the fatal error the previous session died with — and
 * keeps it in memory for `takePendingCrashReport`.
 *
 * Cleared from storage here, before any UI runs, so a report prompt that
 * itself failed could never be shown on every launch after.
 */
function reportPreviousCrash(): void {
  /*
   * A native crash too (AUDIT6 C6). The system's record of the last exit is
   * read every launch and marked seen, so it is offered once — and not at all
   * when a JS record below already describes the same crash.
   */
  let native: CrashReportRecord | null = null
  try {
    const exit = lastAbnormalExit()
    const seen = storage.getNumber(LAST_EXIT_SEEN_KEY)
    native = nativeExitRecord(exit, seen, Date.now(), scrubPaths)
    if (exit && Number.isFinite(exit.at)) storage.set(LAST_EXIT_SEEN_KEY, Math.max(seen ?? 0, exit.at))
  } catch {
    // Reporting must never be what breaks a launch.
  }

  try {
    const raw = storage.getString(LAST_CRASH_KEY)
    if (!raw) {
      if (native) {
        console.warn(`[stackread] the previous session ended in a native crash: ${native.name}: ${native.message}`)
        pendingReport = native
      }
      return
    }
    storage.remove(LAST_CRASH_KEY)
    console.warn(`[stackread] the previous session ended with a fatal error:\n${raw}`)
    pendingReport = parseCrashRecord(raw)
  } catch {
    // A corrupt record is not worth a second crash.
  }
}

/**
 * The previous session's fatal error, once — then null.
 *
 * For the launch prompt that offers to email it (`ui/crashReport.ts`). Taken,
 * not peeked, so it is offered exactly once per crash.
 */
export function takePendingCrashReport(): CrashReportRecord | null {
  const report = pendingReport
  pendingReport = null
  return report
}

/**
 * How many handled failures are kept for a problem report.
 *
 * Enough to show a pattern (the same save failing every time) without the
 * log becoming a record of the user's session. Each entry is scrubbed of paths
 * like a crash record, and its message is cut to a line.
 */
const MAX_RECENT_PROBLEMS = 20

/**
 * Handled failures, kept so they can be reported (TASKS2 R7-1, AUDIT5).
 *
 * The defining incident of this project was a silent write failure (DETAIL.md
 * §6.3). Every fix since made such failures loud in a console nobody on a
 * stranger's phone reads. These are now kept, on the device, and travel with a
 * report only when the user sends one: with the crash email, or from
 * Settings > Send a problem report. Nothing is sent anywhere by itself.
 */
function rememberProblem(record: CrashRecord): void {
  const entry = { at: record.at, where: record.where, name: record.name, message: record.message.slice(0, 200), stack: '' }
  const next = [...recentProblems(), entry].slice(-MAX_RECENT_PROBLEMS)
  storage.set(RECENT_PROBLEMS_KEY, JSON.stringify(next))
}

/** The kept failures, oldest first. */
export function recentProblems(): CrashReportRecord[] {
  try {
    const raw = storage.getString(RECENT_PROBLEMS_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.map((p) => parseCrashRecord(JSON.stringify(p))).filter((p): p is CrashReportRecord => p !== null)
  } catch {
    return []
  }
}

/** Forgets them, once a report has gone. */
export function clearRecentProblems(): void {
  storage.remove(RECENT_PROBLEMS_KEY)
}
