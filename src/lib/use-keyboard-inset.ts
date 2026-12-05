import { useEffect, useRef, useState, useSyncExternalStore } from "react"
import { DeviceEventEmitter, Keyboard, NativeModules, Platform, useWindowDimensions } from "react-native"
import { keyboardInsetFromSignals } from "./keyboard-inset"
import { addBreadcrumb } from "./sentry"
import { diagBeacon } from "./diag-beacon"

/**
 * Keyboard height in pixels, for bottom-padding containers — 0 when the
 * keyboard is hidden or on non-Android platforms.
 *
 * Three signals, merged as max of the two per-signal avoidances:
 *
 * 1. NATIVE IME inset (authoritative on API 30+). The ImeInsets native
 *    module (android/.../ImeInsetsModule.kt) watches
 *    WindowInsets.Type.ime() on the root content view and streams the
 *    keyboard height that is still occluding the window. This is the system
 *    value, so it is correct on every ROM — including MIUI/HyperOS variants
 *    whose JS keyboard events are broken. (Below API 30 it stays 0 and the
 *    JS signals take over.)
 * 2. keyboardDidShow's endCoordinates.height (accurate IME insets on stock
 *    Android, sometimes 0 or wrong-unit on OEM skins).
 * 3. Window shrink: on devices/ROMs that still resize the window when the
 *    keyboard opens, the window shrinks by the keyboard's height. Tracking
 *    the tallest observed window height minus the current one measures how
 *    much the OS already moved the window out of the way.
 *
 * Why manual instead of KeyboardAvoidingView: under Android edge-to-edge
 * (window no longer resizes on newer RN/Expo builds), the keyboardDidShow
 * event's screenY is reported as the full-screen bottom, so KAV's
 * "padding"/"height" math yields 0 and input stays hidden behind the
 * keyboard (issue #147 follow-up — the chat composer in app/session/[id].tsx
 * was fixed with exactly this technique and verified on-device).
 *
 * Each signal is turned into an inset by SUBTRACTING the window shrink
 * (never max-ing it: the window is already smaller by KB, and padding
 * another KB on top pushes the bottom sheet body up onto the screen where
 * its invisible touch frame swallows every tap above the keyboard). The
 * final inset is max(jsSignalInset, nativeInset) so a broken JS event can
 * never collapse the composer below what the system itself measured.
 *
 * OEM ROM robustness: a 0-height SHOW event must not clobber a previously
 * measured positive height (that is exactly the "composer collapses when the
 * keyboard pops" failure mode) — only keyboardDidHide clears it. Every
 * show/hide is recorded as a breadcrumb AND posted to the diagnostic beacon
 * (event height, native IME value, observed window shrink) so a device that
 * still misbehaves is diagnosable from this PC instead of needing the
 * handset.
 */

// --- Native IME inset store (app-wide singleton, one listener) -----------

type ImeInsetsModule = {
  startTracking: () => Promise<number | null>
  stopTracking: () => Promise<number | null>
  getImeBottom: () => Promise<number | null>
}

const IME_EVENT = "ImeInsetsChanged"
const ImeInsets = (NativeModules as { ImeInsets?: ImeInsetsModule }).ImeInsets

let imeBottom = 0
let imeStarted = false
const imeListeners = new Set<() => void>()

/**
 * Attach the native IME listener once, as early as the app allows. Safe to
 * call repeatedly (idempotent). The result (module found or not) is posted
 * to the diagnostic beacon so a missing native module is visible on this PC
 * instead of silently degrading to the JS-only path.
 */
export function initImeTracking(): void {
  if (Platform.OS !== "android" || imeStarted) return
  imeStarted = true
  if (!ImeInsets) {
    diagBeacon({ kind: "ime.init", ok: false, reason: "module-missing" })
    return
  }
  DeviceEventEmitter.addListener(IME_EVENT, (e: { bottom?: number }) => {
    imeBottom = typeof e?.bottom === "number" ? e.bottom : 0
    imeListeners.forEach((fn) => fn())
  })
  ImeInsets.startTracking()
    .then((initial) => {
      imeBottom = typeof initial === "number" ? initial : 0
      diagBeacon({ kind: "ime.init", ok: true, initial })
      imeListeners.forEach((fn) => fn())
    })
    .catch((err: unknown) => {
      diagBeacon({ kind: "ime.init", ok: false, reason: String(err) })
    })
}

function subscribeIme(fn: () => void): () => void {
  imeListeners.add(fn)
  return () => {
    imeListeners.delete(fn)
  }
}

// Primitive snapshot — Object.is stable, safe for useSyncExternalStore.
function getImeSnapshot(): number {
  return imeBottom
}

export function useKeyboardInset(): number {
  const [eventInset, setEventInset] = useState(0)
  // Last positive height ever measured by a SHOW event. Kept separately so a
  // 0-height show (buggy ROM) can't zero out a good measurement.
  const lastPositiveInset = useRef(0)
  const { height: winHeight } = useWindowDimensions()
  // Tallest observed window height (= keyboard hidden). Adjusted during
  // render — the React-sanctioned "adjust state when a prop changes"
  // pattern (a ref can't be read during render, and setState-in-effect
  // triggers the react-hooks/set-state-in-effect rule).
  const [maxWinHeight, setMaxWinHeight] = useState(winHeight)
  if (winHeight > maxWinHeight) setMaxWinHeight(winHeight)

  // Mirrors for the once-registered keyboard listeners (which must not be
  // re-created on every render). Synced in an effect — refs must not be
  // written during render (react-hooks/refs). The listeners only read these
  // values inside async event handlers, by which point the latest committed
  // render's effect has already run, so the values are current.
  const maxWinHeightRef = useRef(maxWinHeight)
  const winHeightRef = useRef(winHeight)
  useEffect(() => {
    maxWinHeightRef.current = maxWinHeight
    winHeightRef.current = winHeight
  }, [maxWinHeight, winHeight])

  // Live native IME bottom (0 until first event / on non-Android).
  const nativeIme = useSyncExternalStore(subscribeIme, getImeSnapshot, getImeSnapshot)

  useEffect(() => {
    if (Platform.OS !== "android") return
    initImeTracking()
    const showSub = Keyboard.addListener("keyboardDidShow", (e) => {
      const h = e?.endCoordinates?.height ?? 0
      // A show with 0 height is a ROM reporting no usable inset — keep the
      // last good measurement instead of collapsing to 0.
      const next = h > 0 ? h : lastPositiveInset.current
      if (h > 0) lastPositiveInset.current = h
      setEventInset(next)
      const shrink = Math.max(0, maxWinHeightRef.current - winHeightRef.current)
      addBreadcrumb({
        category: "keyboard",
        message: "didShow",
        data: {
          eventHeight: h,
          usedHeight: next,
          nativeIme: imeBottom,
          windowShrink: shrink,
          screenY: e?.endCoordinates?.screenY ?? null,
        },
      })
      diagBeacon({
        kind: "keyboard.show",
        eventHeight: h,
        usedHeight: next,
        nativeIme: imeBottom,
        windowShrink: shrink,
        screenY: e?.endCoordinates?.screenY ?? null,
        winHeight: winHeightRef.current,
      })
    })
    const hideSub = Keyboard.addListener("keyboardDidHide", () => {
      lastPositiveInset.current = 0
      setEventInset(0)
      addBreadcrumb({ category: "keyboard", message: "didHide" })
      diagBeacon({
        kind: "keyboard.hide",
        nativeIme: imeBottom,
        windowShrink: Math.max(0, maxWinHeightRef.current - winHeightRef.current),
      })
    })
    return () => {
      showSub.remove()
      hideSub.remove()
    }
  }, [])

  if (Platform.OS !== "android") return 0
  const shrinkInset = Math.max(0, maxWinHeight - winHeight)
  const jsInset = keyboardInsetFromSignals(eventInset, shrinkInset)
  const nativeInset = keyboardInsetFromSignals(nativeIme, shrinkInset)
  // The OS already shrank the window by `shrinkInset` (both signals account
  // for it); take the stronger of the two remaining avoidances so a broken
  // ROM signal can never win by being smaller.
  return Math.max(jsInset, nativeInset)
}
