import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import {
  decryptSecret,
  encryptSecret,
  SecretUnavailable,
  setKeyRingForTesting,
} from "../src/lib/secrets.ts";

const KEY_A = randomBytes(32);
const KEY_B = randomBytes(32);

beforeEach(() => setKeyRingForTesting([KEY_A]));

test("a secret round trips", () => {
  const token = "1//0gRefreshTokenThatWouldReadSomebodysMailbox";
  assert.equal(decryptSecret(encryptSecret(token)), token);
});

test("the ciphertext does not contain the plaintext", () => {
  const token = "very-secret-refresh-token";
  const stored = encryptSecret(token);
  assert.ok(!stored.includes(token));
  assert.ok(!Buffer.from(stored).includes(Buffer.from(token)));
});

test("encrypting the same value twice gives different ciphertexts", () => {
  // A fresh IV each time, so an attacker with the table cannot tell which users share a
  // value — or notice when one changes back to a previous one.
  assert.notEqual(encryptSecret("same"), encryptSecret("same"));
});

test("a tampered ciphertext fails rather than decrypting to something else", () => {
  const stored = encryptSecret("token");
  const parts = stored.split(".");
  // Flip a byte in the ciphertext.
  const body = Buffer.from(parts[3]!, "base64url");
  body[0] = body[0]! ^ 0xff;
  parts[3] = body.toString("base64url");

  assert.throws(
    () => decryptSecret(parts.join(".")),
    (e: SecretUnavailable) => e.name === "SecretUnavailable",
  );
});

test("a tampered auth tag fails", () => {
  const parts = encryptSecret("token").split(".");
  const tag = Buffer.from(parts[2]!, "base64url");
  tag[0] = tag[0]! ^ 0xff;
  parts[2] = tag.toString("base64url");
  assert.throws(() => decryptSecret(parts.join(".")), SecretUnavailable);
});

test("a value encrypted under a retired key is refused, not silently wrong", () => {
  const stored = encryptSecret("token");
  // Rotate so the original key is gone entirely.
  setKeyRingForTesting([KEY_B]);
  assert.throws(() => decryptSecret(stored), SecretUnavailable);
});

test("rotation keeps old values readable while new ones use the new key", () => {
  const old = encryptSecret("written-before-rotation");

  // New key first, old key kept for reads. This is the whole point of a key ring: a
  // rotation is a config change, not a migration over every stored token.
  setKeyRingForTesting([KEY_B, KEY_A]);

  const fresh = encryptSecret("written-after-rotation");
  assert.equal(decryptSecret(fresh), "written-after-rotation");
  assert.equal(decryptSecret(old), "written-before-rotation", "the old key still reads");

  // The new value names the new key, so dropping the old one does not orphan it.
  setKeyRingForTesting([KEY_B]);
  assert.equal(decryptSecret(fresh), "written-after-rotation");
  assert.throws(() => decryptSecret(old), SecretUnavailable, "retired key, honest failure");
});

test("storing tokens is refused outright when no key is configured", () => {
  // Failing closed. A connector that quietly writes plaintext because nobody set a key is
  // the worst possible outcome.
  setKeyRingForTesting(null);
  const previous = process.env.TOKEN_ENCRYPTION_KEYS;
  delete process.env.TOKEN_ENCRYPTION_KEYS;
  try {
    assert.throws(() => encryptSecret("token"), SecretUnavailable);
  } finally {
    if (previous) process.env.TOKEN_ENCRYPTION_KEYS = previous;
  }
});

test("a malformed stored value is rejected", () => {
  for (const bad of ["", "not-a-secret", "v0.only.three", "x0.a.b.c"]) {
    assert.throws(() => decryptSecret(bad), SecretUnavailable, `expected rejection for ${bad}`);
  }
});

test("a key of the wrong length is refused at load", () => {
  // The test seam bypasses validation on purpose, so this exercises the parser path.
  setKeyRingForTesting(null);
  const previous = process.env.TOKEN_ENCRYPTION_KEYS;
  process.env.TOKEN_ENCRYPTION_KEYS = randomBytes(16).toString("hex");
  try {
    assert.throws(() => encryptSecret("x"), /32 bytes/);
  } finally {
    if (previous) process.env.TOKEN_ENCRYPTION_KEYS = previous;
    else delete process.env.TOKEN_ENCRYPTION_KEYS;
    setKeyRingForTesting([KEY_A]);
  }
});
