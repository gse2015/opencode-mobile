// Publish a JS update for the self-hosted OTA server.
//
// Extracts the JS bundle (Hermes bytecode) from a release APK, hashes it, and
// writes the expo-updates protocol-0 manifest + bundle into updates/<platform>/
// where scripts/update-server.mjs serves them. The source of truth is the same
// APK that gets distributed to the phone, so "what the server offers" always
// matches "what a fresh install would run" for a given native version.
//
//   node scripts/publish-update.mjs <apk> [--message "text"] [--version 0.4.22.1]
//       [--host 100.64.0.3:8891] [--platform android] [--force]
//   UPDATES_DIR=/path/to/updates node scripts/publish-update.mjs ...   (default <repo>/updates)
//
// The runtimeVersion is derived from app.json as "<version>(<versionCode>)" —
// the exact value the expo-updates config plugin writes into the APK for the
// "nativeVersion" policy. A published manifest whose runtimeVersion does not
// match the phone's APK is rejected by the client (by design: after a new APK,
// old JS updates stop being offered).
import { createHash, randomUUID } from "node:crypto"
import { execFile } from "node:child_process"
import { mkdtemp, readFile, writeFile, copyFile, mkdir, stat, rm } from "node:fs/promises"
import { promisify } from "node:util"
import path from "node:path"
import os from "node:os"
import { fileURLToPath } from "node:url"

const pexec = promisify(execFile)
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")

function fail(msg) {
  console.error(`publish-update: ${msg}`)
  process.exit(1)
}

// --- args -------------------------------------------------------------------
const args = process.argv.slice(2)
const flag = (name) => {
  const i = args.indexOf(name)
  if (i < 0) return undefined
  const v = args[i + 1]
  if (v === undefined || v.startsWith("--")) fail(`missing value for ${name}`)
  return v
}
const hasFlag = (name) => args.includes(name)

let apk = null
for (const a of args) {
  if (a.startsWith("--")) continue
  apk = a
  break
}
if (!apk) fail(`usage: node scripts/publish-update.mjs <apk> [--message text] [--version label] [--host host:port] [--platform android] [--force]`)
const message = flag("--message") ?? ""
const host = flag("--host") ?? "100.64.0.3:8891"
const platform = flag("--platform") ?? "android"
const force = hasFlag("--force")
const label = flag("--version")

if (!["android", "ios"].includes(platform)) fail(`unsupported platform ${platform}`)

// --- inputs -----------------------------------------------------------------
const appPath = path.join(repoRoot, "app.json")
let appJson
try {
  appJson = JSON.parse(await readFile(appPath, "utf8"))
} catch (e) {
  fail(`cannot read app.json: ${e.message}`)
}
const version = appJson.expo?.version
const versionCode = appJson.expo?.android?.versionCode ?? appJson.expo?.ios?.buildNumber
if (!version || !versionCode) fail("app.json is missing version / versionCode")
const runtimeVersion = `${version}(${versionCode})`
const updateLabel = label ?? `${version}.1`

const apkAbs = path.resolve(apk)
try {
  await stat(apkAbs)
} catch {
  fail(`APK not found: ${apkAbs}`)
}

// --- extract the JS bundle from the APK (a zip) ------------------------------
const tmp = await mkdtemp(path.join(os.tmpdir(), "publish-update-"))
try {
  const candidates =
    platform === "android"
      ? ["assets/index.android.bundle.hbc", "assets/index.android.bundle"]
      : ["main.bundlepack", "main.jsbundle"]
  let extracted = null
  for (const candidate of candidates) {
    try {
      await pexec("tar", ["-xf", apkAbs, "-C", tmp, candidate])
      const p = path.join(tmp, candidate)
      if ((await stat(p)).size > 0) {
        extracted = p
        break
      }
    } catch {
      // try the next candidate / tool
    }
  }
  if (!extracted) {
    // Fallback for boxes without a zip-capable tar: unzip -p
    for (const candidate of candidates) {
      try {
        const dest = path.join(tmp, path.basename(candidate))
        await pexec("unzip", ["-p", apkAbs, candidate], { maxBuffer: 512 * 1024 * 1024 }).catch(() => {})
        // unzip -p writes to stdout; redo through a file for portability:
        await pexec("unzip", ["-o", "-j", apkAbs, candidate, "-d", tmp])
        const p = path.join(tmp, path.basename(candidate))
        if ((await stat(p)).size > 0) {
          extracted = p
          break
        }
      } catch {
        // next candidate
      }
    }
  }
  if (!extracted) fail(`no JS bundle found inside the APK (looked for: ${candidates.join(", ")})`)

  // Keep the bundle's in-APK filename (e.g. "index.android.bundle"). RN 0.81
  // ships Hermes bytecode under the plain .bundle name, so don't hardcode .hbc.
  const bundleName = path.basename(extracted)

  const hash = createHash("sha256")
  const bundleBytes = await readFile(extracted)
  hash.update(bundleBytes)
  const digest = hash.digest("base64url")

  // --- write updates/<platform>/ --------------------------------------------
  // UPDATES_DIR mirrors the update-server's, so the two can be pointed at the
  // same place (default: <repo>/updates).
  const updatesRoot = path.resolve(process.env.UPDATES_DIR || path.join(repoRoot, "updates"))
  const outDir = path.join(updatesRoot, platform)
  await mkdir(outDir, { recursive: true })
  const bundleDest = path.join(outDir, bundleName)
  const manifestPath = path.join(outDir, "manifest.json")

  try {
    const existing = JSON.parse(await readFile(manifestPath, "utf8"))
    if (existing?.launchAsset?.hash === digest && !force) {
      console.log(`already published with identical bundle hash ${digest} (manifest id ${existing.id}) — use --force to republish`)
      process.exit(0)
    }
  } catch {
    // no existing manifest — first publish
  }

  const manifest = {
    id: randomUUID(),
    createdAt: new Date().toISOString(),
    runtimeVersion,
    launchAsset: {
      hash: digest,
      key: "index",
      contentType: "application/octet-stream",
      url: `http://${host}/updates/${platform}/${bundleName}`,
    },
    assets: [],
    metadata: { version: updateLabel, message },
    extra: { expoConfig: appJson.expo ?? {} },
  }

  await copyFile(extracted, bundleDest)
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2))

  console.log("published OTA update")
  console.log(`  id:            ${manifest.id}`)
  console.log(`  label:         ${updateLabel}`)
  console.log(`  runtimeVersion: ${runtimeVersion}`)
  console.log(`  bundle:        ${bundleBytes.length} bytes`)
  console.log(`  sha256:        ${digest}`)
  console.log(`  manifest:      ${manifestPath}`)
  console.log("")
  console.log("verify:")
  console.log(`  curl -s http://${host}/health`)
  console.log(`  curl -sI http://${host}/updates/${platform}   (expect 200 + expo-protocol-version: 0)`)
  console.log("")
  console.log("start the server if it is not running:  node scripts/update-server.mjs")
} finally {
  await rm(tmp, { recursive: true, force: true })
}
