// Passphrase-encrypted backup of app data (connections + passwords + settings +
// recent dirs) so a phone change or uninstall is a paste, not a re-setup.
//
// Format: "OCMB1." + base64(salt[16] || nonce[12] || AES-256-GCM ciphertext+tag).
// Key = PBKDF2-SHA256(passphrase, salt, 100k iterations, 32 bytes).
//
// Crypto is pure JS (@noble/hashes + @noble/ciphers) so the exact same code runs
// in the RN bundle and under node --test — backup.test.ts exercises a real
// AES-GCM roundtrip, no mocks. (expo-crypto dropped its cipher APIs in SDK 54.)
import { pbkdf2 } from "@noble/hashes/pbkdf2.js"
import { sha256 } from "@noble/hashes/sha2.js"
import { gcm } from "@noble/ciphers/aes.js"
import { randomBytes } from "@noble/ciphers/utils.js"

const PREFIX = "OCMB1."
const PBKDF2_ITERATIONS = 100_000
const SALT_LEN = 16
const NONCE_LEN = 12
const TAG_LEN = 16
export const MIN_PASSPHRASE_LEN = 4

const encoder = new TextEncoder()
const decoder = new TextDecoder()

export type BackupErrorCode =
  | "short-passphrase"
  | "not-backup"
  | "bad-base64"
  | "bad-passphrase"
  | "bad-payload"

export class BackupError extends Error {
  code: BackupErrorCode
  constructor(code: BackupErrorCode, message: string) {
    super(message)
    this.code = code
  }
}

// Structural (not the app's ServerConnection) so this module has no import edge
// into sdk.ts — it must stay loadable under plain node --test.
export interface BackupPayload {
  kind: "opencode-mobile-backup"
  format: 1
  exportedAt: string
  appVersion: string
  connections: unknown[]
  passwords: Record<string, string>
  settings: unknown
  recentDirectories: string[]
}

function deriveKey(passphrase: string, salt: Uint8Array): Uint8Array {
  return pbkdf2(sha256, encoder.encode(passphrase), salt, { c: PBKDF2_ITERATIONS, dkLen: 32 })
}

// Buffer exists under node; Hermes/RN does not — btoa/atob exist in RN >= 0.73.
function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") return Buffer.from(bytes).toString("base64")
  let bin = ""
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(bin)
}

function base64ToBytes(text: string): Uint8Array {
  if (typeof Buffer !== "undefined") return new Uint8Array(Buffer.from(text, "base64"))
  const bin = atob(text)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

function concat(parts: Uint8Array[]): Uint8Array {
  const len = parts.reduce((n, p) => n + p.length, 0)
  const out = new Uint8Array(len)
  let off = 0
  for (const p of parts) {
    out.set(p, off)
    off += p.length
  }
  return out
}

export function createBackup(payload: BackupPayload, passphrase: string): string {
  if (passphrase.length < MIN_PASSPHRASE_LEN) {
    throw new BackupError("short-passphrase", `passphrase must be at least ${MIN_PASSPHRASE_LEN} characters`)
  }
  const salt = randomBytes(SALT_LEN)
  const nonce = randomBytes(NONCE_LEN)
  const key = deriveKey(passphrase, salt)
  const ct = gcm(key, nonce).encrypt(encoder.encode(JSON.stringify(payload)))
  return PREFIX + bytesToBase64(concat([salt, nonce, ct]))
}

export function parseBackup(text: string, passphrase: string): BackupPayload {
  const trimmed = text.trim()
  if (!trimmed.startsWith(PREFIX)) throw new BackupError("not-backup", "not a backup string")
  let raw: Uint8Array
  try {
    raw = base64ToBytes(trimmed.slice(PREFIX.length))
  } catch {
    throw new BackupError("bad-base64", "not valid base64")
  }
  if (raw.length < SALT_LEN + NONCE_LEN + TAG_LEN) {
    throw new BackupError("bad-base64", "backup string is truncated")
  }
  const salt = raw.subarray(0, SALT_LEN)
  const nonce = raw.subarray(SALT_LEN, SALT_LEN + NONCE_LEN)
  const ct = raw.subarray(SALT_LEN + NONCE_LEN)
  const key = deriveKey(passphrase, salt)
  let pt: Uint8Array
  try {
    pt = gcm(key, nonce).decrypt(ct)
  } catch {
    throw new BackupError("bad-passphrase", "wrong passphrase")
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(decoder.decode(pt))
  } catch {
    throw new BackupError("bad-payload", "backup content is corrupted")
  }
  const p = parsed as Partial<BackupPayload>
  if (!p || p.kind !== "opencode-mobile-backup") {
    throw new BackupError("bad-payload", "backup content is corrupted")
  }
  return p as BackupPayload
}
