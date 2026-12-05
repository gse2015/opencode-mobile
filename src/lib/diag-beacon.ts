/**
 * Plain-HTTP diagnostic beacon (independent of the Sentry pipeline).
 *
 * The Sentry SDK path (native transport + consent gate + noise gate) can
 * fail silently on a user device, which leaves us blind — that is exactly
 * what happened on the first diagnostic build. This beacon is a fire-and-
 * forget `fetch` (the same transport the app already uses for the event
 * stream) that posts one small JSON document per interesting moment:
 * app start, native IME module init, and every keyboard show/hide with the
 * raw measurements from all signal sources.
 *
 * It is a strict no-op unless the build was compiled with
 * EXPO_PUBLIC_DIAG_BEACON (a URL on the developer's own machine for the
 * diagnostic build — nothing leaves the tailnet).
 */
import { Platform } from "react-native"
import Constants from "expo-constants"
import { CURRENT_VERSION } from "./app-version"

const BEACON_URL: string = process.env.EXPO_PUBLIC_DIAG_BEACON || ""

let cachedDevice: Record<string, unknown> | null = null

function deviceInfo(): Record<string, unknown> {
  if (cachedDevice) return cachedDevice
  const info: Record<string, unknown> = {
    appVersion: CURRENT_VERSION,
    platform: Platform.OS,
    // Android: API level (e.g. "35" = Android 15). iOS: marketing version.
    osVersion: Platform.Version,
    // Constants.manufacturer is "" on stock Android; MIUI/HyperOS/OneUI etc.
    // show up in the model or the osVersion string, so capture both.
    manufacturer: Constants.manufacturer,
    model: Constants.model,
    expoGo: Constants.expoGo ?? null,
  }
  cachedDevice = info
  return info
}

export function diagBeacon(payload: Record<string, unknown>): void {
  if (!BEACON_URL) return
  try {
    const body = JSON.stringify({ ...deviceInfo(), ts: Date.now(), ...payload })
    void fetch(BEACON_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    }).catch(() => {
      /* diagnostics must never disturb the app */
    })
  } catch {
    /* JSON.stringify/fetch setup failure — ignore */
  }
}
