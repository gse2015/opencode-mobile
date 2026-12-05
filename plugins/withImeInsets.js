const { withDangerousMod, withMainActivity } = require("@expo/config-plugins")
const fs = require("node:fs")
const path = require("node:path")

// --- Kotlin sources (single source of truth for the prebuild-generated files)
// These must stay in sync with android/app/src/main/java/cc/agentlabs/opencode/
// ImeInsetsModule.kt / ImeInsetsPackage.kt, which are committed so that
// gradle builds that skip prebuild pick them up.

const IME_MODULE_KT = `package cc.agentlabs.opencode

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

  private var listenerAttached = false
  private var lastBottom = 0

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
   */
  @ReactMethod
  fun startTracking(promise: Promise) {
    if (listenerAttached) {
      promise.resolve(lastBottom)
      return
    }
    val root = getCurrentActivity()?.findViewById<View>(android.R.id.content)
    if (root == null) {
      promise.resolve(null)
      return
    }
    ViewCompat.setOnApplyWindowInsetsListener(root) { _, insets ->
      emitIfChanged(insets.getInsets(WindowInsetsCompat.Type.ime()).bottom)
      insets
    }
    ViewCompat.requestApplyInsets(root)
    listenerAttached = true
    promise.resolve(lastBottom)
  }

  @ReactMethod
  fun stopTracking(promise: Promise) {
    if (!listenerAttached) {
      promise.resolve(null)
      return
    }
    getCurrentActivity()?.findViewById<View>(android.R.id.content)?.let {
      ViewCompat.setOnApplyWindowInsetsListener(it, null)
    }
    listenerAttached = false
    promise.resolve(null)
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
`

const IME_PACKAGE_KT = `package cc.agentlabs.opencode

import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ViewManager

/**
 * Registers [ImeInsetsModule]. Lives in the app module (not a node_modules
 * package) so it is added manually in MainApplication#getPackages.
 */
class ImeInsetsPackage : ReactPackage {
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> =
      listOf(ImeInsetsModule(reactContext))

  override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> =
      emptyList()
}
`

// The legacy "Android 15+ root padding" block added by the old
// withKeyboardInsets plugin. It is superseded by the ImeInsets module (which
// covers Android 11+ and feeds the JS layer), and keeping it would double-pad
// on Android 15+. Removed here so prebuilds stay consistent.
const LEGACY_BLOCK = `
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.VANILLA_ICE_CREAM) {
      val root = findViewById<View>(android.R.id.content)
      val bottom = root.paddingBottom
      // Android 15+ no longer resizes edge-to-edge windows for the IME.
      ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
        view.setPadding(view.paddingLeft, view.paddingTop, view.paddingRight, bottom + insets.getInsets(WindowInsetsCompat.Type.ime()).bottom)
        insets
      }
      ViewCompat.requestApplyInsets(root)
    }
`

const LEGACY_IMPORTS = `import android.view.View
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
`

function javaDir(projectRoot) {
  return path.join(projectRoot, "android", "app", "src", "main", "java", "cc", "agentlabs", "opencode")
}

/** Idempotently registers ImeInsetsPackage in MainApplication's getPackages. */
function registerImePackage(contents) {
  if (contents.includes("add(ImeInsetsPackage())")) return contents
  const marker = "PackageList(this).packages.apply {"
  const idx = contents.indexOf(marker)
  if (idx < 0) throw new Error("Unsupported MainApplication.kt template (no PackageList anchor)")
  const lineEnd = contents.indexOf("\n", idx)
  if (lineEnd < 0) throw new Error("Unsupported MainApplication.kt template (no line break)")
  return contents.slice(0, lineEnd + 1) + "              add(ImeInsetsPackage())\n" + contents.slice(lineEnd + 1)
}

/** Removes the legacy 15+ root-padding listener (and its imports) if present. */
function removeLegacyInsetsListener(contents) {
  let out = contents
  const anchored = "    super.onCreate(null)\n" + LEGACY_BLOCK
  if (out.includes(anchored)) {
    out = out.replace(anchored, "    super.onCreate(null)\n")
  } else if (out.includes(LEGACY_BLOCK)) {
    out = out.replace(LEGACY_BLOCK, "")
  }
  out = out.replace("import android.os.Bundle\n" + LEGACY_IMPORTS, "import android.os.Bundle\n")
  return out
}

module.exports = (config) => {
  config = withDangerousMod(config, [
    "main",
    (cfg) => {
      const dir = javaDir(cfg.modRequest.projectRoot)
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(path.join(dir, "ImeInsetsModule.kt"), IME_MODULE_KT)
      fs.writeFileSync(path.join(dir, "ImeInsetsPackage.kt"), IME_PACKAGE_KT)
      const mainAppPath = path.join(dir, "MainApplication.kt")
      if (fs.existsSync(mainAppPath)) {
        fs.writeFileSync(mainAppPath, registerImePackage(fs.readFileSync(mainAppPath, "utf8")))
      }
      return cfg
    },
  ])
  config = withMainActivity(config, (cfg) => {
    if (cfg.modResults.language !== "kt") return cfg
    cfg.modResults.contents = removeLegacyInsetsListener(cfg.modResults.contents)
    return cfg
  })
  return config
}

module.exports.registerImePackage = registerImePackage
module.exports.removeLegacyInsetsListener = removeLegacyInsetsListener
module.exports.IME_MODULE_KT = IME_MODULE_KT
module.exports.IME_PACKAGE_KT = IME_PACKAGE_KT
module.exports.LEGACY_BLOCK = LEGACY_BLOCK
module.exports.LEGACY_IMPORTS = LEGACY_IMPORTS
