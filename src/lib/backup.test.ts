// Real crypto roundtrip (AES-256-GCM + PBKDF2 via @noble/*) — runs under plain
// node --test because backup.ts has no RN/expo imports.
import { test } from "node:test"
import assert from "node:assert/strict"
import { pbkdf2 } from "@noble/hashes/pbkdf2.js"
import { sha256 } from "@noble/hashes/sha2.js"
import { gcm } from "@noble/ciphers/aes.js"
import { createBackup, parseBackup, BackupError, MIN_PASSPHRASE_LEN, type BackupPayload } from "./backup.ts"

function fixture(): BackupPayload {
  return {
    kind: "opencode-mobile-backup",
    format: 1,
    exportedAt: "2026-12-05T12:00:00.000Z",
    appVersion: "0.4.22",
    connections: [
      {
        id: "abc123",
        name: "Home server",
        type: "local",
        url: "http://100.64.0.3:4097",
        username: "opencode",
        directory: "/workspace",
        active: true,
        api: "v2",
        serverVersion: "2.3.2",
      },
    ],
    passwords: { abc123: "s3cret-password" },
    settings: { pageSize: 25, locale: "system", notifications: { sessionDone: true } },
    recentDirectories: ["/workspace/one", "/workspace/two"],
  }
}

test("createBackup -> parseBackup roundtrip preserves the full payload", () => {
  const payload = fixture()
  const encoded = createBackup(payload, "pass-1234")
  assert.ok(encoded.startsWith("OCMB1."), "must carry the format prefix")
  assert.notEqual(encoded, createBackup(payload, "pass-1234"), "fresh salt/nonce per export")
  assert.deepEqual(parseBackup(encoded, "pass-1234"), payload)
})

test("whitespace around the pasted string is tolerated", () => {
  const encoded = createBackup(fixture(), "pass-1234")
  assert.deepEqual(parseBackup(`  ${encoded}\n`, "pass-1234"), fixture())
})

test("wrong passphrase fails with code bad-passphrase", () => {
  const encoded = createBackup(fixture(), "pass-1234")
  assert.throws(
    () => parseBackup(encoded, "pass-9999"),
    (e: unknown) => e instanceof BackupError && e.code === "bad-passphrase",
  )
})

test("garbage input fails with code not-backup", () => {
  assert.throws(
    () => parseBackup("hello world", "pass-1234"),
    (e: unknown) => e instanceof BackupError && e.code === "not-backup",
  )
})

test("truncated backup string fails (bad-base64 or bad-passphrase, never succeeds)", () => {
  const encoded = createBackup(fixture(), "pass-1234")
  const cut = encoded.slice(0, encoded.length - 16)
  assert.throws(
    () => parseBackup(cut, "pass-1234"),
    (e: unknown) => e instanceof BackupError && (e.code === "bad-base64" || e.code === "bad-passphrase"),
  )
})

test("payload with the wrong kind marker fails with code bad-payload", () => {
  // Encrypt a structurally-valid JSON blob whose kind is not ours: only a
  // backup string can produce this, so build it through createBackup with a
  // doctored payload and re-decrypt is impossible — instead verify the kind
  // check directly by crafting the ciphertext with the same format.
  const salt = new Uint8Array(16).fill(1)
  const nonce = new Uint8Array(12).fill(2)
  const key = pbkdf2(sha256, new TextEncoder().encode("pass-1234"), salt, { c: 100_000, dkLen: 32 })
  const ct = gcm(key, nonce).encrypt(new TextEncoder().encode(JSON.stringify({ kind: "other-app" })))
  const all = new Uint8Array(salt.length + nonce.length + ct.length)
  all.set(salt, 0)
  all.set(nonce, salt.length)
  all.set(ct, salt.length + nonce.length)
  const b64 = Buffer.from(all).toString("base64")
  assert.throws(
    () => parseBackup(`OCMB1.${b64}`, "pass-1234"),
    (e: unknown) => e instanceof BackupError && e.code === "bad-payload",
  )
})

test("short passphrase is rejected before any crypto", () => {
  assert.throws(
    () => createBackup(fixture(), "x".repeat(MIN_PASSPHRASE_LEN - 1)),
    (e: unknown) => e instanceof BackupError && e.code === "short-passphrase",
  )
})
