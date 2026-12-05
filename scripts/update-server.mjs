// Self-hosted expo-updates server (protocol 0: plain manifest JSON response).
//
// Serves the update manifest + launch bundle for a platform from this repo's
// updates/ directory, which scripts/publish-update.mjs populates from a release
// APK. Runs on the server PC (minipc-windows); the phone reaches it over
// Tailscale exactly like the opencode server. No dependencies — plain node.
//
//   node scripts/update-server.mjs
//   UPDATES_PORT=8891 UPDATES_DIR=D:\path\to\updates node scripts/update-server.mjs
//
// Protocol notes (expo-updates 29 / SDK 54, protocol 0):
// - The manifest response MUST carry the `expo-protocol-version: 0` header,
//   otherwise the client rejects the response ("Legacy manifests are no
//   longer supported").
// - A 404 on the update URL means "no update available".
// - launchAsset.url may be relative (resolved against the update URL base) or
//   absolute; publish-update.mjs writes absolute URLs.
import { createServer } from "node:http"
import { readFile, stat, appendFile, mkdir } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"

const PORT = Number(process.env.UPDATES_PORT || 8891)
const ROOT = path.resolve(process.env.UPDATES_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "updates"))
const PLATFORMS = new Set(["android", "ios"])

await mkdir(ROOT, { recursive: true })

const server = createServer(async (req, res) => {
  const send = (code, headers, body) => {
    res.writeHead(code, headers)
    res.end(body)
  }
  try {
    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`)
    const parts = url.pathname.split("/").filter(Boolean)

    if (url.pathname === "/health") {
      const updates = []
      for (const p of PLATFORMS) {
        try {
          await stat(path.join(ROOT, p, "manifest.json"))
          updates.push(p)
        } catch {
          // no manifest for this platform — not an error
        }
      }
      return send(200, { "content-type": "application/json", "cache-control": "no-store" }, JSON.stringify({ ok: true, updates }))
    }

    if (parts[0] !== "updates" || !PLATFORMS.has(parts[1] ?? "")) {
      return send(404, { "content-type": "text/plain", "cache-control": "no-store" }, "Not found")
    }
    const platform = parts[1]

    // Log every update check so "did the phone even reach me" is answerable
    // from this machine without a device on hand.
    await appendFile(
      path.join(ROOT, "requests.log"),
      `${new Date().toISOString()} ${req.socket.remoteAddress ?? "?"} ${url.pathname}\n`,
    ).catch(() => {})

    if (parts.length === 2) {
      try {
        const manifest = await readFile(path.join(ROOT, platform, "manifest.json"))
        return send(
          200,
          { "content-type": "application/json", "cache-control": "no-store", "expo-protocol-version": "0" },
          manifest,
        )
      } catch {
        return send(404, { "content-type": "text/plain", "cache-control": "no-store", "expo-protocol-version": "0" }, "No update available")
      }
    }

    // Static asset (the launch bundle). Single filename, no traversal.
    const file = parts.slice(2).join("/")
    if (!/^[A-Za-z0-9._-]+$/.test(file)) return send(400, { "content-type": "text/plain" }, "Bad request")
    try {
      const data = await readFile(path.join(ROOT, platform, file))
      return send(200, { "content-type": "application/octet-stream", "cache-control": "no-store" }, data)
    } catch {
      return send(404, { "content-type": "text/plain", "cache-control": "no-store" }, "Not found")
    }
  } catch (e) {
    return send(500, { "content-type": "text/plain" }, "Internal error: " + String(e))
  }
})

server.listen(PORT, "0.0.0.0", () => {
  console.log(`updates server listening on :${PORT} (root ${ROOT})`)
})
