import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createPrivateKey, createSign, X509Certificate } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { JwsInvalid, unsafeDecodePayload, verifyJws } from "../src/billing/jws.ts";

/**
 * Apple's signed transactions, against a real certificate chain.
 *
 * The fixtures are a genuine ECDSA P-256 chain generated with openssl — root, intermediate
 * and leaf — plus an attacker's own chain whose certificates claim to be Apple's. That
 * second chain is the whole point: it is internally valid and verifies perfectly against
 * itself, so any implementation that forgets to pin the root accepts it.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const certDir = path.join(here, "fixtures", "certs");
const read = (name: string) => readFileSync(path.join(certDir, name));

const ROOT = read("root.pem");
const INTER = read("inter.pem");
const LEAF = read("leaf.pem");
const LEAF_KEY = read("leaf.key");
const EVIL_ROOT = read("evilroot.pem");
const EVIL_LEAF = read("evilleaf.pem");
const EVIL_LEAF_KEY = read("evilleaf.key");

/** DER, base64, exactly as `x5c` carries it. */
function x5c(pem: Buffer): string {
  return new X509Certificate(pem).raw.toString("base64");
}

function makeJws(
  payload: unknown,
  chain: readonly Buffer[],
  signingKey: Buffer,
  algorithm = "ES256",
): string {
  const header = { alg: algorithm, x5c: chain.map(x5c) };
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");

  const signingInput = `${encode(header)}.${encode(payload)}`;
  const signer = createSign("SHA256");
  signer.update(signingInput);
  signer.end();
  const signature = signer.sign({
    key: createPrivateKey(signingKey),
    dsaEncoding: "ieee-p1363",
  });

  return `${signingInput}.${signature.toString("base64url")}`;
}

const TRANSACTION = {
  transactionId: "2000000512345678",
  originalTransactionId: "2000000512345678",
  bundleId: "app.treyn.ios",
  productId: "plus_monthly",
  purchaseDate: 1_760_000_000_000,
  expiresDate: 1_762_592_000_000,
  environment: "Production",
};

// ---------------------------------------------------------------- the happy path

test("a properly signed transaction verifies and yields its payload", () => {
  const token = makeJws(TRANSACTION, [LEAF, INTER, ROOT], LEAF_KEY);
  const result = verifyJws<typeof TRANSACTION>(token, { rootCertificates: [ROOT] });

  assert.equal(result.payload.transactionId, "2000000512345678");
  assert.equal(result.payload.productId, "plus_monthly");
  assert.equal(result.signedBy, "TREYN Test Signing Leaf");
});

// ---------------------------------------------------------------- the attacks

test("an attacker's own chain is rejected even though it verifies against itself", () => {
  // The forged certificates are named "Apple Root CA - G3" and "Apple Worldwide Developer
  // Relations". Everything about this token is internally consistent; the only thing wrong
  // with it is that we never agreed to trust that root. Without pinning, this is a free
  // lifetime subscription for anyone who can run openssl.
  const forged = makeJws(
    { ...TRANSACTION, productId: "tier777_monthly", expiresDate: 4_000_000_000_000 },
    [EVIL_LEAF, EVIL_ROOT],
    EVIL_LEAF_KEY,
  );

  // It really is self-consistent — this proves the fixture is a fair test.
  assert.doesNotThrow(() => verifyJws(forged, { rootCertificates: [EVIL_ROOT] }));

  assert.throws(
    () => verifyJws(forged, { rootCertificates: [ROOT] }),
    (e: JwsInvalid) => e.code === "untrusted_root",
  );
});

test("a tampered payload is rejected", () => {
  const token = makeJws(TRANSACTION, [LEAF, INTER, ROOT], LEAF_KEY);
  const [header, , signature] = token.split(".") as [string, string, string];

  const swapped = Buffer.from(
    JSON.stringify({ ...TRANSACTION, productId: "tier777_monthly" }),
  ).toString("base64url");

  assert.throws(
    () => verifyJws(`${header}.${swapped}.${signature}`, { rootCertificates: [ROOT] }),
    (e: JwsInvalid) => e.code === "bad_signature",
  );
});

test("a token signed by the wrong key is rejected", () => {
  // The right chain is presented, but the signature was made with someone else's key.
  const token = makeJws(TRANSACTION, [LEAF, INTER, ROOT], EVIL_LEAF_KEY);
  assert.throws(
    () => verifyJws(token, { rootCertificates: [ROOT] }),
    (e: JwsInvalid) => e.code === "bad_signature",
  );
});

test("alg: none is refused rather than treated as unsigned-but-fine", () => {
  const token = makeJws(TRANSACTION, [LEAF, INTER, ROOT], LEAF_KEY, "none");
  assert.throws(
    () => verifyJws(token, { rootCertificates: [ROOT] }),
    (e: JwsInvalid) => e.code === "bad_algorithm",
  );
});

test("a chain with the intermediate removed is rejected", () => {
  // Leaf straight to root: the leaf was not issued by the root, so the chain is broken.
  const token = makeJws(TRANSACTION, [LEAF, ROOT], LEAF_KEY);
  assert.throws(
    () => verifyJws(token, { rootCertificates: [ROOT] }),
    (e: JwsInvalid) => e.code === "broken_chain",
  );
});

test("a token with no chain at all is rejected", () => {
  const encode = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
  const token = `${encode({ alg: "ES256" })}.${encode(TRANSACTION)}.AAAA`;
  assert.throws(
    () => verifyJws(token, { rootCertificates: [ROOT] }),
    (e: JwsInvalid) => e.code === "no_chain",
  );
});

test("verification fails closed when no trust anchor is configured", () => {
  // An empty root list must never mean "skip the check".
  const token = makeJws(TRANSACTION, [LEAF, INTER, ROOT], LEAF_KEY);
  assert.throws(
    () => verifyJws(token, { rootCertificates: [] }),
    (e: JwsInvalid) => e.code === "no_trust_anchor",
  );
});

test("a certificate outside its validity window is rejected", () => {
  const token = makeJws(TRANSACTION, [LEAF, INTER, ROOT], LEAF_KEY);
  // Ten years on, the leaf has long expired.
  assert.throws(
    () =>
      verifyJws(token, {
        rootCertificates: [ROOT],
        now: new Date(Date.now() + 10 * 365 * 24 * 3600 * 1000),
      }),
    (e: JwsInvalid) => e.code === "certificate_expired",
  );
});

test("malformed tokens are rejected without throwing something unexpected", () => {
  for (const bad of ["", "a.b", "a.b.c.d", "not-base64.at-all.nope"]) {
    assert.throws(
      () => verifyJws(bad, { rootCertificates: [ROOT] }),
      (e: unknown) => e instanceof JwsInvalid,
      `expected JwsInvalid for ${JSON.stringify(bad)}`,
    );
  }
});

// ---------------------------------------------------------------- the unsafe helper

test("unsafeDecodePayload reads without verifying, and is named so nobody mistakes it", () => {
  const forged = makeJws(TRANSACTION, [EVIL_LEAF, EVIL_ROOT], EVIL_LEAF_KEY);
  // It happily returns a payload from a token we would never trust. That is the point of
  // the name: it exists for logging a rejected token, never for granting anything.
  assert.equal(unsafeDecodePayload<typeof TRANSACTION>(forged)?.productId, "plus_monthly");
  assert.equal(unsafeDecodePayload("garbage"), null);
});
