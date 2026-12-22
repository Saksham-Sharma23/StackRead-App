import { Alert, Linking, Platform, Share } from 'react-native'

import {
  crashReportMailto,
  crashReportText,
  problemReportMailto,
  problemReportText,
  type CrashReportRecord,
} from './crashReport'
import { count } from './plural'
import { clearRecentProblems, recentProblems } from './crashLog'

/**
 * Asks, once, whether to email the report of the crash that ended the last
 * session. Nothing is sent unless the user sends it from their own mail app —
 * see `crashReport.ts` for why it works this way.
 *
 * Falls back to the share sheet when no mail app takes the link, so the user
 * can still copy the report or send it some other way.
 */
export function offerCrashReport(record: CrashReportRecord): void {
  const platform = `${Platform.OS} ${String(Platform.Version)}`
  Alert.alert(
    'StackRead closed unexpectedly',
    'You can email a short error report to help fix it. It contains no file names or contents, and you’ll see it before it’s sent.',
    [
      { text: 'Not now', style: 'cancel' },
      {
        text: 'Send report',
        onPress: () => {
          const problems = recentProblems()
          Linking.openURL(crashReportMailto(record, platform, problems))
            .then(clearRecentProblems)
            .catch(() => {
              void Share.share({ message: crashReportText(record, platform, problems) }).catch(() => {})
            })
        },
      },
    ],
  )
}

/**
 * Settings > Send a problem report (AUDIT5, TASKS2 R7-1): the recent handled
 * failures, by email, after saying what is in it. For a problem that never
 * crashed the app: a book that will not open, a library that will not save.
 */
export function offerProblemReport(): void {
  const platform = `${Platform.OS} ${String(Platform.Version)}`
  const problems = recentProblems()
  Alert.alert(
    'Send a problem report',
    problems.length
      ? `${count(problems.length, 'recent problem')} ${problems.length === 1 ? 'was' : 'were'} recorded. The report lists what failed and where; it contains no file names or contents, and you’ll see it before it’s sent.`
      : 'No problems have been recorded. You can still send a report describing what went wrong.',
    [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Write email',
        onPress: () => {
          Linking.openURL(problemReportMailto(problems, platform))
            .then(clearRecentProblems)
            .catch(() => {
              void Share.share({ message: problemReportText(problems, platform) }).catch(() => {})
            })
        },
      },
    ],
  )
}
