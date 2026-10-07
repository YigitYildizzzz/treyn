import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createZip } from "../src/wallet/zip.ts";
import {
  assemblePkpass,
  assertNoSensitiveFields,
  buildManifest,
  buildPassJson,
  generateAuthToken,
  generateMemberNumber,
} from "../src/wallet/pass.ts";

const CONFIG = {
  passTypeIdentifier: "pass.app.treyn.membership",
  teamIdentifier: "ABCDE12345",
  organizationName: "TREYN",
  webServiceURL: "https://api.treyn.app/v1/wallet",
  benefitsUrl: "https://treyn.app/membership",
};

const INPUT = {
  memberNumber: "4820 7731 0094",
  holderName: null as string | null,
  holderLocale: null as string | null,
  tier: "explorer" as const,
  statusLabel: "Explorer",
  planLabel: "Plus",
  authenticationToken: "test-token",
  serialNumber: "abc123",
};

// ---------------------------------------------------------------- zip

test("the archive is a real ZIP that unzip can read", () => {
  const zip = createZip([
    { name: "pass.json", data: Buffer.from('{"formatVersion":1}') },
    { name: "icon.png", data: Buffer.from([0x89, 0x50, 0x4e, 0x47]) },
  ]);

  const dir = mkdtempSync(path.join(tmpdir(), "treyn-zip-"));
  try {
    const file = path.join(dir, "test.zip");
    writeFileSync(file, zip);
    // The real check: a third-party implementation agrees this is a valid archive.
    const listing = execFileSync("unzip", ["-l", file], { encoding: "utf8" });
    assert.match(listing, /pass\.json/);
    assert.match(listing, /icon\.png/);

    execFileSync("unzip", ["-t", file], { encoding: "utf8" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("extracted contents match what went in", () => {
  const payload = Buffer.from("the quick brown fox ünïcödé 🎫", "utf8");
  const zip = createZip([{ name: "data.txt", data: payload }]);

  const dir = mkdtempSync(path.join(tmpdir(), "treyn-zip-"));
  try {
    const file = path.join(dir, "t.zip");
    writeFileSync(file, zip);
    const extracted = execFileSync("unzip", ["-p", file, "data.txt"]);
    assert.ok(extracted.equals(payload), "bytes survived the round trip");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the same input produces the same bytes", () => {
  // Reproducibility matters because the manifest hashes these files; a timestamp baked
  // into the archive would make an unchanged pass look changed.
  const entries = [{ name: "a.txt", data: Buffer.from("hello") }];
  assert.ok(createZip(entries).equals(createZip(entries)));
});

test("an entry name that could escape on extraction is refused", () => {
  assert.throws(() => createZip([{ name: "../escape.txt", data: Buffer.alloc(1) }]), /Unsafe/);
  assert.throws(() => createZip([{ name: "/abs.txt", data: Buffer.alloc(1) }]), /Unsafe/);
});

test("duplicate entries are refused", () => {
  assert.throws(
    () =>
      createZip([
        { name: "a.txt", data: Buffer.from("1") },
        { name: "a.txt", data: Buffer.from("2") },
      ]),
    /Duplicate/,
  );
});

// ---------------------------------------------------------------- pass contents

test("the pass carries the membership and nothing else", () => {
  const pass = buildPassJson(INPUT, CONFIG) as any;
  const serialised = JSON.stringify(pass);

  assert.equal(pass.passTypeIdentifier, CONFIG.passTypeIdentifier);
  assert.equal(pass.serialNumber, "abc123");
  assert.match(serialised, /Explorer/);
  assert.match(serialised, /PLUS/);

  // The things a lock screen must never show.
  for (const forbidden of ["PNR", "roomNumber", "@", "passport"]) {
    assert.ok(
      !serialised.toLowerCase().includes(forbidden.toLowerCase()),
      `pass must not contain ${forbidden}`,
    );
  }
});

test("the card wears its tier's colours, the same ones the app's card uses", () => {
  const passenger = buildPassJson({ ...INPUT, tier: "passenger" }, CONFIG) as any;
  const explorer = buildPassJson(INPUT, CONFIG) as any;
  assert.equal(passenger.backgroundColor, "rgb(239, 233, 221)");
  assert.equal(passenger.foregroundColor, "rgb(23, 25, 28)");
  assert.equal(explorer.backgroundColor, "rgb(18, 51, 40)");
  assert.equal(explorer.labelColor, "rgb(217, 166, 92)");
});

test("the person's name above the member number, cased as the app's card cases it", () => {
  const pass = buildPassJson({ ...INPUT, holderName: "Ali Demir", holderLocale: "tr" }, CONFIG) as any;
  const [number] = pass.storeCard.secondaryFields;
  // Given on a Turkish phone: a dotted İ, not the default I.
  assert.equal(number.label, "ALİ DEMİR");
  assert.equal(number.value, INPUT.memberNumber);
});

test("without a name yet: the line the app prints there, then the member number", () => {
  const pass = buildPassJson(INPUT, CONFIG) as any;
  const [number] = pass.storeCard.secondaryFields;
  assert.equal(number.label, "WINDOW SEAT, ALWAYS");
  assert.equal(number.value, INPUT.memberNumber);
  assert.equal(pass.storeCard.headerFields[0].value, "PLUS");
  assert.equal(pass.storeCard.auxiliaryFields[0].value, "Explorer");
  // Nothing over the strip: Wallet would set it in white.
  assert.equal(pass.storeCard.primaryFields, undefined);
});

test("the barcode carries only the member number", () => {
  const pass = buildPassJson(INPUT, CONFIG) as any;
  assert.equal(pass.barcodes[0].message, INPUT.memberNumber);
});

test("a pass carrying a sensitive field is refused rather than built", () => {
  // The guard is what stops a future "just add the booking reference, it's handy" change
  // from putting a PNR on a lock screen.
  assert.throws(
    () =>
      assertNoSensitiveFields({
        generic: { primaryFields: [{ key: "pnr", label: "Booking", value: "8KQ2ZP" }] },
      }),
    /sensitive/i,
  );

  assert.throws(
    () => assertNoSensitiveFields({ generic: { roomNumber: "412" } }),
    /sensitive/i,
  );
});

test("an ordinary pass passes the guard", () => {
  assert.doesNotThrow(() => assertNoSensitiveFields(buildPassJson(INPUT, CONFIG)));
});

// ---------------------------------------------------------------- manifest

test("the manifest hashes every file", () => {
  const files = [
    { name: "pass.json", data: Buffer.from("{}") },
    { name: "icon.png", data: Buffer.from([1, 2, 3]) },
  ];
  const manifest = JSON.parse(buildManifest(files).toString());

  assert.equal(Object.keys(manifest).length, 2);
  // SHA-1, as the pass format specifies.
  assert.match(manifest["pass.json"], /^[0-9a-f]{40}$/);
  assert.notEqual(manifest["pass.json"], manifest["icon.png"]);
});

test("changing one byte changes that file's hash and no other", () => {
  const before = JSON.parse(
    buildManifest([
      { name: "pass.json", data: Buffer.from("{}") },
      { name: "icon.png", data: Buffer.from([1, 2, 3]) },
    ]).toString(),
  );
  const after = JSON.parse(
    buildManifest([
      { name: "pass.json", data: Buffer.from("{ }") },
      { name: "icon.png", data: Buffer.from([1, 2, 3]) },
    ]).toString(),
  );

  assert.notEqual(before["pass.json"], after["pass.json"]);
  assert.equal(before["icon.png"], after["icon.png"]);
});

// ---------------------------------------------------------------- assembly

test("a pass bundle contains exactly the files Apple expects", async () => {
  const pkpass = await assemblePkpass({
    passJson: buildPassJson(INPUT, CONFIG),
    images: [{ name: "icon.png", data: Buffer.from([0x89, 0x50, 0x4e, 0x47]) }],
    sign: async () => Buffer.from("fake-detached-signature"),
  });

  const dir = mkdtempSync(path.join(tmpdir(), "treyn-pkpass-"));
  try {
    const file = path.join(dir, "treyn.pkpass");
    writeFileSync(file, pkpass);
    const listing = execFileSync("unzip", ["-l", file], { encoding: "utf8" });

    for (const required of ["pass.json", "manifest.json", "signature", "icon.png"]) {
      assert.match(listing, new RegExp(required.replace(".", "\\.")));
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the manifest inside the bundle matches the bundle's own files", async () => {
  const passJson = buildPassJson(INPUT, CONFIG);
  const icon = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

  let signedManifest: Buffer | null = null;
  const pkpass = await assemblePkpass({
    passJson,
    images: [{ name: "icon.png", data: icon }],
    sign: async (manifest) => {
      signedManifest = manifest;
      return Buffer.from("sig");
    },
  });

  const dir = mkdtempSync(path.join(tmpdir(), "treyn-pkpass-"));
  try {
    const file = path.join(dir, "t.pkpass");
    writeFileSync(file, pkpass);

    const manifestInZip = execFileSync("unzip", ["-p", file, "manifest.json"]);
    // What we signed is byte-for-byte what shipped. If these ever diverge, every pass is
    // rejected by the device with no useful error.
    assert.ok(manifestInZip.equals(signedManifest!), "signed the exact bytes that shipped");

    const manifest = JSON.parse(manifestInZip.toString());
    const passInZip = execFileSync("unzip", ["-p", file, "pass.json"]);
    const { createHash } = await import("node:crypto");
    assert.equal(manifest["pass.json"], createHash("sha1").update(passInZip).digest("hex"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a pass without an icon is refused", async () => {
  await assert.rejects(
    assemblePkpass({
      passJson: buildPassJson(INPUT, CONFIG),
      images: [],
      sign: async () => Buffer.from("sig"),
    }),
    /icon/,
  );
});

// ---------------------------------------------------------------- identifiers

test("member numbers and tokens are unpredictable", () => {
  const numbers = new Set(Array.from({ length: 200 }, generateMemberNumber));
  assert.equal(numbers.size, 200, "no collisions across 200 draws");
  assert.match([...numbers][0]!, /^\d{4} \d{4} \d{4}$/);

  const tokens = new Set(Array.from({ length: 200 }, generateAuthToken));
  assert.equal(tokens.size, 200);
  assert.ok([...tokens][0]!.length >= 32, "long enough to resist guessing");
});
