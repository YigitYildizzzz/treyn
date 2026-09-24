import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

/**
 * The detached PKCS#7 signature over a pass manifest.
 *
 * Node's crypto has no CMS/PKCS#7, so this shells out to openssl — the same tool Apple's
 * own documentation uses for signing passes. The alternative is a pure-JS ASN.1 stack,
 * and hand-rolling CMS is not a thing to do for a signature that gates a credential.
 *
 * The signing key is read from disk on the server and never leaves it. It is emphatically
 * not shipped in the mobile app: anyone holding it can mint passes for the entire
 * membership.
 */

export interface SigningMaterial {
  /** The pass type certificate, PEM. */
  certificatePath: string;
  /** Its private key, PEM. Kept out of source control and out of the app bundle. */
  keyPath: string;
  /** Apple's WWDR intermediate, PEM. */
  wwdrPath: string;
  /** Passphrase for the key, when it has one. */
  keyPassphrase?: string;
}

export class SigningUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SigningUnavailable";
  }
}

export function signingMaterialFromEnv(): SigningMaterial | null {
  const certificatePath = process.env.PASS_CERTIFICATE;
  const keyPath = process.env.PASS_KEY;
  const wwdrPath = process.env.PASS_WWDR;

  if (!certificatePath || !keyPath || !wwdrPath) return null;

  return {
    certificatePath,
    keyPath,
    wwdrPath,
    keyPassphrase: process.env.PASS_KEY_PASSPHRASE,
  };
}

export async function signManifest(
  manifest: Buffer,
  material: SigningMaterial,
): Promise<Buffer> {
  // A temp directory per signature, removed in `finally`. The manifest is not secret, but
  // leaving files around a shared tmp is a habit worth not forming.
  const dir = await mkdtemp(path.join(tmpdir(), "treyn-pass-"));
  const manifestPath = path.join(dir, "manifest.json");
  const signaturePath = path.join(dir, "signature");

  try {
    await writeFile(manifestPath, manifest);

    const args = [
      "smime",
      "-sign",
      "-binary",
      "-in", manifestPath,
      "-out", signaturePath,
      "-outform", "DER",
      "-signer", material.certificatePath,
      "-inkey", material.keyPath,
      "-certfile", material.wwdrPath,
    ];

    if (material.keyPassphrase) {
      // Via stdin rather than argv — command lines are visible to every process on the box.
      args.push("-passin", "stdin");
    }

    const child = run("openssl", args, { maxBuffer: 8 * 1024 * 1024 });
    if (material.keyPassphrase) {
      // `promisify(execFile)` exposes the child on the returned promise.
      const process_ = (child as unknown as { child: { stdin: NodeJS.WritableStream } }).child;
      process_.stdin.end(`${material.keyPassphrase}\n`);
    }

    await child;
    return await readFile(signaturePath);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new SigningUnavailable(`Pass signing failed: ${detail}`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** True when the box can sign at all. Checked at startup so it fails loudly, not per pass. */
export async function opensslAvailable(): Promise<boolean> {
  try {
    await run("openssl", ["version"]);
    return true;
  } catch {
    return false;
  }
}
