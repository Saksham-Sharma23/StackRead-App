package expo.modules.screenpicture

import android.graphics.Bitmap
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.view.PixelCopy
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.ByteArrayOutputStream
import kotlin.concurrent.thread
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * A small picture of what the app's own window is showing.
 *
 * The reader's sheets and menu are glass over a document that must not be
 * blurred live (AUDIT6 F1), so they blur one of these instead (src/ui/Glass).
 *
 * `PixelCopy` rather than drawing the view into a bitmap: the copy is made by
 * the GPU from the frame already on screen, scaled down on the way, so opening
 * a menu does not wait for a WebView or a PDF to draw itself again on the main
 * thread. It also copes with hardware bitmaps, which a software draw refuses.
 *
 * The picture is returned as text and never written to storage: the page may
 * be from a protected document.
 */
class ScreenPictureModule : Module() {

  override fun definition() = ModuleDefinition {
    Name("ScreenPicture")

    AsyncFunction("take") { width: Int, promise: Promise ->
      val activity = appContext.currentActivity
      if (activity == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
        promise.reject(ScreenPictureException("no window to copy", null))
        return@AsyncFunction
      }
      activity.runOnUiThread {
        try {
          val window = activity.window
          val decor = window.decorView
          if (width < 1 || decor.width < 1 || decor.height < 1) {
            throw IllegalStateException("the window has no size")
          }
          val height = max(1, (width.toDouble() * decor.height / decor.width).roundToInt())
          val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
          PixelCopy.request(window, bitmap, { result ->
            if (result == PixelCopy.SUCCESS) {
              // Compressing is a few milliseconds, but not on the thread that is opening the sheet.
              thread(name = "screen-picture") { finish(bitmap, promise) }
            } else {
              bitmap.recycle()
              promise.reject(ScreenPictureException("copy failed ($result)", null))
            }
          }, Handler(Looper.getMainLooper()))
        } catch (e: Throwable) {
          // PixelCopy throws for a window that has not been drawn yet.
          promise.reject(ScreenPictureException(e.message ?: "copy failed", e))
        }
      }
    }
  }

  private fun finish(bitmap: Bitmap, promise: Promise) {
    try {
      val out = ByteArrayOutputStream()
      bitmap.compress(Bitmap.CompressFormat.JPEG, 80, out)
      val data = Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
      promise.resolve(
        mapOf("uri" to "data:image/jpeg;base64,$data", "width" to bitmap.width, "height" to bitmap.height)
      )
    } catch (e: Throwable) {
      promise.reject(ScreenPictureException(e.message ?: "could not encode", e))
    } finally {
      bitmap.recycle()
    }
  }
}

private class ScreenPictureException(message: String, cause: Throwable?) :
  CodedException("ERR_SCREEN_PICTURE", message, cause)
