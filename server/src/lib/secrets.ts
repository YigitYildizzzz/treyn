import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

/**
 * Encrypting OAuth tokens at rest.
 *
 * A refresh token is a standing grant to read somebody's mailbox until they revoke it.
 * Stored in plaintext, a database dump — a backup on a laptop, a misconfigured replica, a
 * support export — hands over every connected inbox at once. That is a category of
 * incident worth spending twenty lines to avoid.
 *
 * AES-256-GCM, so the ciphertext is authenticated: a tampered value fails to decrypt
 * rather than silently returning different bytes.
 *
 * Keys are versioned. Rotating means putting a new key at the front; old ciphertexts keep
 * decrypting under the key they were written with, so a rotation is not a migration.
 */

export class SecretUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SecretUnavailable";
  }
}

interface KeyRing {
  /** Newest first. The first key encrypts; any of them may decrypt. */
  keys: Buffer[];
  /** Fingerprint -> key, so a stored value finds the key it was written with. */
  byFingerprint: Map<string, Buffer>;
}

/**
 * A short, non-reversible label for a key.
 *
 * The stored value is tagged with this rather than with the key's position in the list.
 * Position was the obvious choice and it is wrong: after a rotation, position 0 means a
 * different key, so every value written before the rotation would be decrypted with the
 * wrong key and fail — which defeats the entire point of keeping old keys around.
 */
function fingerprint(key: Buffer): string {
  return createHash("sha256").update(key).digest("hex").slice(0, 8);
}

let ring: KeyRing | null = null;

/**
 * Keys come from `TOKEN_ENCRYPTION_KEYS`: comma-separated 32-byte hex values, newest
 * first. Generate one with `openssl rand -hex 32`.
 */
export function keyRing(): KeyRing {
  if (ring) return ring;

  const raw = process.env.TOKEN_ENCRYPTION_KEYS;
  if (!raw) {
    throw new SecretUnavailable(
      "TOKEN_ENCRYPTION_KEYS is not set. Refusing to store tokens in plaintext.",
    );
  }

  const keys = raw
    .split(",")
    .map((k) => k.trim())
    .filter(Boolean)
    .map((k, i) => {
      const key = Buffer.from(k, "hex");
      if (key.byteLength !== 32) {
        throw new SecretUnavailable(`TOKEN_ENCRYPTION_KEYS[${i}] is not 32 bytes of hex`);
      }
      return key;
    });

  if (keys.length === 0) {
    throw new SecretUnavailable("TOKEN_ENCRYPTION_KEYS contained no usable keys");
  }

  ring = { keys, byFingerprint: new Map(keys.map((k) => [fingerprint(k), k])) };
  return ring;
}

/** Test seam. */
export function setKeyRingForTesting(keys: Buffer[] | null): void {
  ring = keys ? { keys, byFingerprint: new Map(keys.map((k) => [fingerprint(k), k])) } : null;
}

/**
 * Wire format: `<key fingerprint>.<iv>.<tag>.<ciphertext>`.
 *
 * The fingerprint identifies which key wrote the value, so adding a new key at the front
 * changes nothing about existing rows — they still name the key they were written with.
 */
export function encryptSecret(plaintext: string): string {
  const [key] = keyRing().keys;
  if (!key) throw new SecretUnavailable("No encryption key available");

  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();

  return [
    fingerprint(key),
    iv.toString("base64url"),
    tag.toString("base64url"),
    ciphertext.toString("base64url"),
  ].join(".");
}

export function decryptSecret(value: string): string {
  const parts = value.split(".");
  if (parts.length !== 4 || !/^[0-9a-f]{8}$/.test(parts[0]!)) {
    throw new SecretUnavailable("Stored secret is not in the expected format");
  }

  const key = keyRing().byFingerprint.get(parts[0]!);
  if (!key) {
    throw new SecretUnavailable(
      "Stored secret was written with a key that is no longer configured",
    );
  }

  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(parts[1]!, "base64url"));
  decipher.setAuthTag(Buffer.from(parts[2]!, "base64url"));

  try {
    return Buffer.concat([
      decipher.update(Buffer.from(parts[3]!, "base64url")),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    // GCM's tag check failed: the value was altered, or the wrong key was used. Either
    // way it is not safe to return anything.
    throw new SecretUnavailable("Stored secret failed authentication");
  }
}

/**
 * Whether encryption is usable at all. Checked at startup so a misconfiguration is a
 * refusal to boot rather than a connector that fails for the first user who tries it.
 */
export function encryptionAvailable(): boolean {
  try {
    keyRing();
    return true;
  } catch {
    return false;
  }
}
