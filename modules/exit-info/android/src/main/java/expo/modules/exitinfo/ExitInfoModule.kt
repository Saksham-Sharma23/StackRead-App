package expo.modules.exitinfo

import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.content.Context
import android.os.Build
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Why the previous process ended (AUDIT6 C6).
 *
 * The JS crash log (src/ui/crashLog.ts) records JavaScript errors only. A
 * crash in native code — the render thread, pdfium, the WebView — ends the
 * process before any JavaScript runs, so it left nothing to report. Android 11
 * (API 30) keeps the reason the system recorded for each recent exit; this
 * reads the last few and takes the newest that was a crash. The very last alone
 * is not enough (AUDIT7 S3): a crash, then a launch closed normally before
 * anything was read, and the crash was never reported.
 *
 * Only abnormal exits are returned: a Java crash, a native crash or an ANR.
 * Being killed in the background, or the user swiping the app away, are
 * normal and are reported as nothing. Nothing is read from the trace stream:
 * for a native crash it is a binary tombstone, and the description is enough
 * to say where the crash was.
 */
class ExitInfoModule : Module() {

  override fun definition() = ModuleDefinition {
    Name("ExitInfo")

    /** The latest abnormal exit, or null (none recorded, or Android below 11). */
    Function("lastAbnormalExit") {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return@Function null
      val context = appContext.reactContext ?: return@Function null
      val manager = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
        ?: return@Function null

      val latest = try {
        // Newest first. JS remembers which it has already offered.
        manager.getHistoricalProcessExitReasons(context.packageName, 0, EXITS_READ)
          .firstOrNull { it.processName == context.packageName && nameOf(it.reason) != null }
      } catch (_: Exception) {
        null
      } ?: return@Function null

      mapOf(
        "reason" to nameOf(latest.reason),
        "at" to latest.timestamp.toDouble(),
        "description" to (latest.description ?: ""),
      )
    }
  }

  /** What JS calls a crash of this kind, or null for a normal exit. */
  private fun nameOf(reason: Int): String? = when (reason) {
    ApplicationExitInfo.REASON_CRASH -> "crash"
    ApplicationExitInfo.REASON_CRASH_NATIVE -> "native-crash"
    ApplicationExitInfo.REASON_ANR -> "anr"
    else -> null
  }

  companion object {
    /** The system keeps about this many for an app. */
    private const val EXITS_READ = 16
  }
}
