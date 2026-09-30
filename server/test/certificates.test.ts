import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/**
 * Apple's certificates reach the box as base64 in the environment, and start.sh writes
 * them to disk before either role starts.
 *
 * These tests run the real script in a shell and read back what it exported.
 */

const script = path.join(import.meta.dirname, "..", "bin", "certificates.sh");
const b64 = (text: string) => Buffer.from(text).toString("base64");

function boot(env: Record<string, string>) {
  const dir = mkdtempSync(path.join(tmpdir(), "treyn-boot-"));
  const run = spawnSync("sh", ["-c", `. "${script}" && env`], {
    env: { PATH: process.env.PATH ?? "", TMPDIR: dir, ...env },
    encoding: "utf8",
  });
  const exported = new Map<string, string>();
  for (const line of run.stdout.split("\n")) {
    const at = line.indexOf("=");
    if (at > 0) exported.set(line.slice(0, at), line.slice(at + 1));
  }
  return { status: run.status, stderr: run.stderr, exported, cleanup: () => rmSync(dir, { recursive: true }) };
}

test("each certificate lands where the code reads it, readable only by the server", () => {
  const run = boot({
    PASS_CERTIFICATE_BASE64: b64("certificate"),
    PASS_KEY_BASE64: b64("private key"),
    PASS_WWDR_BASE64: b64("intermediate"),
    APPLE_ROOT_CERTS_BASE64: `${b64("root one")},${b64("root two")}`,
  });
  try {
    assert.equal(run.status, 0);
    for (const [name, content] of [
      ["PASS_CERTIFICATE", "certificate"],
      ["PASS_KEY", "private key"],
      ["PASS_WWDR", "intermediate"],
    ] as const) {
      const file = run.exported.get(name);
      assert.ok(file, `${name} is exported`);
      assert.equal(readFileSync(file, "utf8"), content);
      assert.equal(statSync(file).mode & 0o777, 0o600, `${name} is private`);
    }
    const roots = run.exported.get("APPLE_ROOT_CERTS")?.split(",") ?? [];
    assert.deepEqual(roots.map((file) => readFileSync(file, "utf8")), ["root one", "root two"]);
  } finally {
    run.cleanup();
  }
});

test("a path that is already set wins over the encoded copy", () => {
  const run = boot({ PASS_KEY: "/etc/treyn/pass-key.pem", PASS_KEY_BASE64: b64("other key") });
  try {
    assert.equal(run.exported.get("PASS_KEY"), "/etc/treyn/pass-key.pem");
  } finally {
    run.cleanup();
  }
});

test("a value that will not decode is skipped with a warning, and the boot goes on", () => {
  const run = boot({ PASS_KEY_BASE64: "***not base64***", PASS_WWDR_BASE64: b64("intermediate") });
  try {
    assert.equal(run.status, 0);
    assert.equal(run.exported.has("PASS_KEY"), false);
    assert.match(run.stderr, /PASS_KEY_BASE64 did not decode/);
    assert.ok(run.exported.get("PASS_WWDR"), "the good one is still written");
  } finally {
    run.cleanup();
  }
});

test("with nothing configured, nothing is written and only the icon is pointed at", () => {
  const run = boot({});
  try {
    assert.equal(run.status, 0);
    for (const name of ["PASS_CERTIFICATE", "PASS_KEY", "PASS_WWDR", "APPLE_ROOT_CERTS"]) {
      assert.equal(run.exported.has(name), false, `${name} stays unset`);
    }
    assert.match(run.exported.get("PASS_ICON") ?? "", /assets\/wallet\/icon\.png$/);
  } finally {
    run.cleanup();
  }
});
