package cc.agentlabs.opencode

import android.os.Handler
import android.os.Looper
import android.view.View
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.modules.core.DeviceEventManagerModule

/**
 * Bridges the system IME inset (WindowInsets.Type.ime) to JavaScript.
 *
 * Under Android edge-to-edge (enforced by recent RN/Expo), OEM ROMs (MIUI /
 * HyperOS and friends) report the keyboard height to the JS Keyboard events
 * inconsistently — zero or wrong units — so the JS-only measurement in
 * use-keyboard-inset.ts can't lift the composer. The system IME inset is
 * authoritative on API 30+ regardless of ROM, so it is streamed to JS as
 * [EVENT_NAME] with "bottom" = keyboard height in px that is currently
 * occluding the window (0 when the keyboard is hidden, or when the OS
 * already shrank the window out of the way).
 *
 * The module deliberately never pads anything itself — the JS layer
 * (src/lib/use-keyboard-inset.ts) merges this value with the window-shrink
 * signal and applies the layout padding, so there is exactly one layer of
 * avoidance on every Android version.
 */
class ImeInsetsModule(private val reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

  override fun getName(): String = NAME

  @Volatile private var listenerAttached = false
  @Volatile private var lastBottom = 0

  private fun emitIfChanged(bottom: Int) {
    if (bottom == lastBottom) return
    lastBottom = bottom
    if (!reactContext.hasCatalystInstance()) return
    reactContext
      .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
      .emit(EVENT_NAME, mapOf("bottom" to bottom))
  }

  /**
   * Attach the insets listener to the root content view and resolve with the
   * current (usually 0) IME bottom. Re-calls resolve with the current value.
   *
   * The @ReactMethod body runs on the JS queue thread (mqt_v_native under the
   * new architecture); view access must happen on the main thread, so the
   * listener wiring is posted to the main looper.
   */
  @ReactMethod
  fun startTracking(promise: Promise) {
    if (listenerAttached) {
      promise.resolve(lastBottom)
      return
    }
    Handler(Looper.getMainLooper()).post {
      val root = getCurrentActivity()?.findViewById<View>(android.R.id.content)
      if (root == null) {
        promise.resolve(null)
        return@post
      }
      ViewCompat.setOnApplyWindowInsetsListener(root) { _, insets ->
        emitIfChanged(insets.getInsets(WindowInsetsCompat.Type.ime()).bottom)
        insets
      }
      ViewCompat.requestApplyInsets(root)
      listenerAttached = true
      promise.resolve(lastBottom)
    }
  }

  @ReactMethod
  fun stopTracking(promise: Promise) {
    Handler(Looper.getMainLooper()).post {
      if (!listenerAttached) {
        promise.resolve(null)
        return@post
      }
      getCurrentActivity()?.findViewById<View>(android.R.id.content)?.let {
        ViewCompat.setOnApplyWindowInsetsListener(it, null)
      }
      listenerAttached = false
      promise.resolve(null)
    }
  }

  @ReactMethod
  fun getImeBottom(promise: Promise) {
    promise.resolve(lastBottom)
  }

  companion object {
    const val NAME = "ImeInsets"
    const val EVENT_NAME = "ImeInsetsChanged"
  }
}
