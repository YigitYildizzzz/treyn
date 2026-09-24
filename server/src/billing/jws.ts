import { createVerify, X509Certificate } from "node:crypto";

/**
 * Verifying Apple's signed transactions.
 *
 * App Store Server API responses and App Store Server Notifications V2 arrive as JWS:
 * a JWT whose header carries an `x5c` certificate chain. The payload is plain base64 and
 * trivially readable — which is exactly the trap. **Decoding is not verifying.** A server
 * that reads the payload without checking the signature will happily grant a lifetime
 * subscription to anyone who can base64-encode JSON, and that mistake is invisible until
 * somebody notices the revenue does not match the entitlements.
 *
 * So this does the whole job:
 *
 *   1. the chain in `x5c` actually chains — leaf signed by intermediate, intermediate by root
 *   2. the root is the trust anchor we were configured with, compared by raw bytes
 *   3. every certificate is inside its validity window
 *   4. only then, the JWS signature verifies against the leaf's public key
 *
 * Step 2 is the one people skip. Without pinning the root, an attacker supplies their own
 * self-consistent chain in `x5c` and every other check passes.
 */

export class JwsInvalid extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "JwsInvalid";
    this.code = code;
  }
}

export interface VerifyOptions {
  /** Apple Root CA G3, PEM or DER. Published at apple.com/certificateauthority. */
  rootCertificates: readonly Buffer[];
  /** Clock override, for tests. */
  now?: Date;
}

export interface VerifiedJws<T> {
  payload: T;
  /** The leaf certificate's common name, useful for logging which key signed. */
  signedBy: string | undefined;
}

const ALLOWED_ALGORITHMS = new Set(["ES256"]);

export function verifyJws<T = unknown>(token: string, options: VerifyOptions): VerifiedJws<T> {
  const parts = token.split(".");
  if (parts.length !== 3) {
    throw new JwsInvalid("malformed", "A JWS has exactly three parts");
  }
  const [headerPart, payloadPart, signaturePart] = parts as [string, string, string];

  const header = decodeJson<{ alg?: string; x5c?: string[] }>(headerPart, "header");

  // Pinning the algorithm closes the `alg: none` family of attacks, where the token
  // itself tells the verifier not to check anything.
  if (!header.alg || !ALLOWED_ALGORITHMS.has(header.alg)) {
    throw new JwsInvalid("bad_algorithm", `Unsupported algorithm: ${header.alg ?? "none"}`);
  }

  if (!Array.isArray(header.x5c) || header.x5c.length < 2) {
    throw new JwsInvalid("no_chain", "Header carries no certificate chain");
  }

  const chain = header.x5c.map((der, index) => {
    try {
      return new X509Certificate(Buffer.from(der, "base64"));
    } catch {
      throw new JwsInvalid("bad_certificate", `Certificate ${index} does not parse`);
    }
  });

  const now = options.now ?? new Date();
  verifyChain(chain, options.rootCertificates, now);

  const leaf = chain[0]!;
  const signingInput = `${headerPart}.${payloadPart}`;
  const signature = Buffer.from(signaturePart, "base64url");

  // ES256 signatures are raw r||s in JWS, but Node's verifier speaks DER unless told
  // otherwise. Getting this wrong fails every valid token, which at least fails safe.
  const verifier = createVerify("SHA256");
  verifier.update(signingInput);
  verifier.end();

  // Any failure below has to surface as a JwsInvalid, not as a raw crypto error: a
  // caller that only catches JwsInvalid would otherwise let an unexpected throw escape
  // past its "reject the token" branch.
  let ok = false;
  try {
    ok = verifier.verify({ key: leaf.publicKey, dsaEncoding: "ieee-p1363" }, signature);
  } catch (error) {
    throw new JwsInvalid("bad_signature", `Signature could not be checked: ${(error as Error).message}`);
  }
  if (!ok) throw new JwsInvalid("bad_signature", "Signature does not verify against the leaf key");

  return {
    payload: decodeJson<T>(payloadPart, "payload"),
    signedBy: leaf.subject.split("\n").find((line) => line.startsWith("CN="))?.slice(3),
  };
}

function verifyChain(
  chain: readonly X509Certificate[],
  roots: readonly Buffer[],
  now: Date,
): void {
  if (roots.length === 0) {
    throw new JwsInvalid("no_trust_anchor", "No root certificates configured");
  }

  for (const [index, certificate] of chain.entries()) {
    if (new Date(certificate.validFrom) > now || new Date(certificate.validTo) < now) {
      throw new JwsInvalid("certificate_expired", `Certificate ${index} is outside its validity window`);
    }
  }

  for (let i = 0; i < chain.length - 1; i++) {
    const subject = chain[i]!;
    const issuer = chain[i + 1]!;
    let issued = false;
    let verified = false;
    try {
      issued = subject.checkIssued(issuer);
      verified = issued && subject.verify(issuer.publicKey);
    } catch {
      throw new JwsInvalid("broken_chain", `Certificate ${i} could not be checked against its issuer`);
    }
    if (!issued) {
      throw new JwsInvalid("broken_chain", `Certificate ${i} was not issued by certificate ${i + 1}`);
    }
    if (!verified) {
      throw new JwsInvalid("broken_chain", `Certificate ${i} signature does not verify against its issuer`);
    }
  }

  // The chain's own root has to be one we were told to trust. Comparing raw DER rather
  // than a subject name means a certificate that merely *claims* to be Apple's root does
  // not pass.
  const chainRoot = chain[chain.length - 1]!;
  const chainRootDer = chainRoot.raw;

  const trusted = roots.some((root) => {
    try {
      return new X509Certificate(root).raw.equals(chainRootDer);
    } catch {
      return false;
    }
  });

  if (!trusted) {
    throw new JwsInvalid("untrusted_root", "The chain does not terminate at a trusted root");
  }
}

function decodeJson<T>(part: string, what: string): T {
  try {
    return JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as T;
  } catch {
    throw new JwsInvalid("malformed", `JWS ${what} is not valid JSON`);
  }
}

/**
 * Read the payload **without verifying anything**.
 *
 * Only ever for logging an already-rejected token. Never call this on the path that grants
 * an entitlement — the whole point of this module is that you cannot get a payload without
 * paying for the verification first.
 */
export function unsafeDecodePayload<T = unknown>(token: string): T | null {
  const payloadPart = token.split(".")[1];
  if (!payloadPart) return null;
  try {
    return JSON.parse(Buffer.from(payloadPart, "base64url").toString("utf8")) as T;
  } catch {
    return null;
  }
}
