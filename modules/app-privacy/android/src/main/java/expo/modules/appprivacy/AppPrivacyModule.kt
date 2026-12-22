package expo.modules.appprivacy

import android.app.Activity
import android.os.Build
import android.view.WindowManager
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Keeps the app's screen out of the recent-apps list (AUDIT7 S3).
 *
 * Android photographs an app as it leaves the screen and shows that picture in
 * the list, so a locked app would still show the page that was open.
 *
 * Android 13 has a switch for exactly this. Before it, the only way is
 * FLAG_SECURE, which also stops the user's own screenshots, so it is used only
 * where there is no better one.
 */
class AppPrivacyModule : Module() {

  private var hidden = false

  override fun definition() = ModuleDefinition {
    Name("AppPrivacy")

    Function("setHiddenFromRecents") { value: Boolean ->
      hidden = value
      appContext.currentActivity?.let { activity -> activity.runOnUiThread { apply(activity) } }
      Unit
    }

    // The activity may be new, or may not have existed when JS asked.
    OnActivityEntersForeground {
      appContext.currentActivity?.let { activity -> activity.runOnUiThread { apply(activity) } }
      Unit
    }
  }

  private fun apply(activity: Activity) {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      activity.setRecentsScreenshotEnabled(!hidden)
    } else if (hidden) {
      activity.window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
    } else {
      activity.window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
    }
  }
}
