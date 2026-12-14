/**
 * A crash report the *user* sends — never one the app sends.
 *
 * ## Why not a crash-reporting service
 *
 * PRIVACY.md promises "no crash reporting that sends data off your device".
 * Sentry and its kind upload automatically, so adding one would break a
 * published promise. Instead, the launch after a fatal error asks whether to
 * email the report: the user sees exactly what it says in their own mail app
 * and decides whether it goes anywhere.
 *
 * The record is already scrubbed when stored (`crashLog.ts` — no document
 * names, no paths). This only formats it.
 *
 * Imports nothing, so it is tested directly (`crashReport.test.ts`).
 */

/** Where reports go: the contact address in PRIVACY.md. */
export const SUPPORT_EMAIL = 'saksham23.dev@gmail.com'

/**
 * Longest body put in a `mailto:` link. Some mail apps truncate or refuse a
 * longer URL, and the first stack frames are what matters.
 */
const MAX_BODY_CHARS = 1500

export interface CrashReportRecord {
  at: number
  where: string
  name: string
  message: string
  stack: string
}

/** Parses a stored record, or null if it is missing or malformed. */
export function parseCrashRecord(raw: string | null | undefined): CrashReportRecord | null {
  if (!raw) return null
  try {
    const value: unknown = JSON.parse(raw)
    if (typeof value !== 'object' || value === null) return null
    const r = value as Record<string, unknown>
    if (typeof r.message !== 'string' || typeof r.name !== 'string') return null
    return {
      at: typeof r.at === 'number' ? r.at : 0,
      where: typeof r.where === 'string' ? r.where : 'unknown',
      name: r.name,
      message: r.message,
      stack: typeof r.stack === 'string' ? r.stack : '',
    }
  } catch {
    return null
  }
}

/** What the system recorded about the previous process's end (modules/exit-info). */
export interface NativeExit {
  reason: 'crash' | 'native-crash' | 'anr'
  at: number
  description: string
}

/** A first launch with this feature reports only an exit this recent. */
const FIRST_LOOK_MS = 24 * 60 * 60 * 1000

const EXIT_NAMES: Record<NativeExit['reason'], string> = {
  crash: 'Crash',
  'native-crash': 'NativeCrash',
  anr: 'NotResponding',
}

/**
 * A report for a crash JavaScript never saw (AUDIT6 C6), or null.
 *
 * Only an exit newer than the last one considered (`lastSeen`), so each is
 * offered once. With no record yet — the first launch of a build that has
 * this — only a recent exit, not whatever the system still remembers from
 * last month. `scrub` removes paths, as for every other record.
 */
export function nativeExitRecord(
  exit: NativeExit | null,
  lastSeen: number | undefined,
  now: number,
  scrub: (text: string) => string,
): CrashReportRecord | null {
  if (!exit || !Number.isFinite(exit.at)) return null
  if (lastSeen !== undefined ? exit.at <= lastSeen : now - exit.at > FIRST_LOOK_MS) return null
  const description = scrub(exit.description ?? '').slice(0, 500)
  return {
    at: exit.at,
    where: 'native',
    name: EXIT_NAMES[exit.reason] ?? 'Crash',
    message: description || 'The app closed without a JavaScript error (a crash in native code).',
    stack: '',
  }
}

/** The report as plain text: what the user reads before sending it. */
export function crashReportText(record: CrashReportRecord, platform: string, problems: CrashReportRecord[] = []): string {
  const when = record.at ? new Date(record.at).toISOString() : 'unknown'
  const text = [
    'StackRead closed unexpectedly. Report:',
    '',
    `When: ${when}`,
    `Where: ${record.where}`,
    `Device: ${platform}`,
    `Error: ${record.name}: ${record.message}`,
    '',
    record.stack,
    // What went wrong, and was handled, before the crash (AUDIT5).
    ...(problems.length ? ['', 'Earlier problems (newest first):', ...problemLines(problems, 5)] : []),
  ].join('\n')
  return text.length > MAX_BODY_CHARS ? `${text.slice(0, MAX_BODY_CHARS)}\n…` : text
}

/**
 * Handled failures as report lines, newest first (AUDIT5). Each is already
 * scrubbed of paths (crashLog.ts), and none carries a file name.
 */
export function problemLines(problems: CrashReportRecord[], max = 10): string[] {
  return problems
    .slice(-max)
    .reverse()
    .map((p) => `${p.at ? new Date(p.at).toISOString() : '?'} ${p.where}: ${p.name}: ${p.message}`)
}

/** A problem report, from Settings: recent handled failures, and no crash. */
export function problemReportText(problems: CrashReportRecord[], platform: string): string {
  const lines = problemLines(problems)
  const text = [
    'StackRead problem report.',
    '',
    `Device: ${platform}`,
    '',
    lines.length ? 'Recent problems (newest first):' : 'No problems were recorded.',
    ...lines,
  ].join('\n')
  return text.length > MAX_BODY_CHARS ? `${text.slice(0, MAX_BODY_CHARS)}\n…` : text
}

export function problemReportMailto(problems: CrashReportRecord[], platform: string): string {
  const subject = encodeURIComponent('StackRead problem report')
  return `mailto:${SUPPORT_EMAIL}?subject=${subject}&body=${encodeURIComponent(problemReportText(problems, platform))}`
}

/** A `mailto:` link to the support address carrying the report. */
export function crashReportMailto(record: CrashReportRecord, platform: string, problems: CrashReportRecord[] = []): string {
  const subject = encodeURIComponent(`StackRead crash report: ${record.name}`)
  const body = encodeURIComponent(crashReportText(record, platform, problems))
  return `mailto:${SUPPORT_EMAIL}?subject=${subject}&body=${body}`
}
