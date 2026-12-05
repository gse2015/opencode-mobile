// Thin wrapper around expo-updates for this fork's self-hosted OTA pipeline.
//
// The update URL and runtime version live in app.json (`updates.url`,
// `runtimeVersion` policy nativeVersion → "<version>(<versionCode>)"). The
// server side is scripts/update-server.mjs + scripts/publish-update.mjs on the
// server PC (see MAINTENANCE.md). Updates only ever leave the phone to that
// server — it is reachable over Tailscale, same as the opencode server.
//
// In development mode (Metro) expo-updates is disabled; every function here
// degrades to a no-op so dev builds keep working.
import * as Updates from "expo-updates"

export interface CheckResult {
  available: boolean
  // Network-level failure (server down / no route) as opposed to "checked,
  // nothing newer".
  transient: boolean
  version: string | null
  message: string | null
}

// The manifest type is a union (ExpoUpdatesManifest | EmbeddedManifest) and the
// metadata object is untyped — pull the two fields we publish through a
// structural read instead of fighting the union.
function manifestMeta(m: unknown): { version: string | null; message: string | null } {
  if (typeof m !== "object" || m === null) return { version: null, message: null }
  const meta = (m as { metadata?: unknown }).metadata
  if (typeof meta !== "object" || meta === null) return { version: null, message: null }
  const fields = meta as { version?: unknown; message?: unknown }
  return {
    version: typeof fields.version === "string" ? fields.version : null,
    message: typeof fields.message === "string" ? fields.message : null,
  }
}

export function isOtaEnabled(): boolean {
  return Updates.isEnabled
}

export async function checkForUpdates(): Promise<CheckResult> {
  if (!Updates.isEnabled) return { available: false, transient: false, version: null, message: null }
  try {
    const r = await Updates.checkForUpdateAsync()
    if (!r.isAvailable) return { available: false, transient: false, version: null, message: null }
    const { version, message } = manifestMeta(r.manifest)
    return { available: true, transient: false, version, message }
  } catch {
    // Server unreachable / timeout — report as transient, never crash the caller.
    return { available: false, transient: true, version: null, message: null }
  }
}

export async function installUpdate(): Promise<{ ok: boolean; error: string | null }> {
  if (!Updates.isEnabled) return { ok: false, error: "ota-disabled" }
  try {
    await Updates.fetchUpdateAsync()
    // The app process restarts right after this resolves — nothing meaningful
    // may follow.
    await Updates.reloadAsync()
    return { ok: true, error: null }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

export interface RunningUpdate {
  updateId: string | null
  version: string | null
  isEmbedded: boolean
  runtimeVersion: string | null
}

export function runningUpdate(): RunningUpdate {
  const { version } = manifestMeta(Updates.manifest)
  return {
    updateId: Updates.updateId,
    version,
    isEmbedded: Updates.isEmbeddedLaunch,
    runtimeVersion: Updates.runtimeVersion,
  }
}
