import { createHash, randomBytes } from "node:crypto";
import { createZip, type ZipEntry } from "./zip.ts";
import { printedName } from "../domain/display-name.ts";

/**
 * Building a TREYN membership pass.
 *
 * What is on the card is a privacy decision, not a design one. A Wallet pass is visible on
 * a locked phone, in someone else's hand, over a shoulder on a train. So the card carries
 * the membership and nothing else: no next hotel, no room number, no booking reference, no
 * home address. Those live in the app, behind the lock screen.
 *
 * The member number on the pass is opaque — generated, not derived from the account — so
 * that a photograph of the card reveals no user id, email or anything joinable.
 *
 * It is the same card as the one in the app: same colours per tier, the person's name above
 * the same number. A name is not one of the things above: the pass sets no place or time
 * that would bring it onto the lock screen by itself, so it shows only when its owner opens
 * Wallet. Somebody who has not given a name gets the line the app prints in its place.
 */

export type PassTier = "passenger" | "explorer" | "cartographer" | "archivist";

/** Printed where the name goes when there is none yet, as on the app's card. */
export const HOLDER_LINE = "Window Seat, Always";

/**
 * One set of colours per tier, the app's own (MembershipTier.swift): stone for Passenger,
 * forest, navy and near-black above it, brass on the light card and gold on the dark ones.
 */
const TIER_COLOURS: Record<PassTier, { background: string; foreground: string; label: string }> = {
  passenger: { background: "rgb(239, 233, 221)", foreground: "rgb(23, 25, 28)", label: "rgb(138, 95, 34)" },
  explorer: { background: "rgb(18, 51, 40)", foreground: "rgb(244, 240, 233)", label: "rgb(217, 166, 92)" },
  cartographer: { background: "rgb(23, 54, 94)", foreground: "rgb(244, 240, 233)", label: "rgb(217, 166, 92)" },
  archivist: { background: "rgb(26, 28, 32)", foreground: "rgb(244, 240, 233)", label: "rgb(217, 166, 92)" },
};

export interface PassInput {
  /** Opaque, stable, meaningless outside our own database. */
  memberNumber: string;
  /** The name the person gave for their card; null until they have. */
  holderName: string | null;
  /** The language the name was given in, which decides its capitals. */
  holderLocale: string | null;
  /** Picks the colours and the artwork. */
  tier: PassTier;
  /** The tier's printed name: "Passenger", "Explorer"… */
  statusLabel: string;
  planLabel: string;
  /** Stable per pass, used by the update web service to authenticate a device. */
  authenticationToken: string;
  serialNumber: string;
}

export interface PassConfig {
  passTypeIdentifier: string;
  teamIdentifier: string;
  organizationName: string;
  /** Where the device asks for updates. Must be HTTPS in production. */
  webServiceURL: string;
  benefitsUrl: string;
}

/**
 * Fields that must never appear on a pass, checked rather than trusted.
 *
 * A key here is a mistake somebody made once. The check costs nothing and the failure mode
 * it prevents — a PNR on a lock screen — cannot be taken back once a pass is distributed.
 */
const FORBIDDEN_KEYS = [
  "pnr",
  "bookingreference",
  "confirmationnumber",
  "roomnumber",
  "address",
  "passport",
  "email",
  "phone",
  "cardnumber",
];

export function buildPassJson(input: PassInput, config: PassConfig): Record<string, unknown> {
  const pass = {
    formatVersion: 1,
    passTypeIdentifier: config.passTypeIdentifier,
    teamIdentifier: config.teamIdentifier,
    organizationName: config.organizationName,
    serialNumber: input.serialNumber,
    description: "TREYN membership",

    // A store card because it is the only style with a full-width strip image, which is
    // where the app card's engraved arcs go. Nothing is placed over the strip: Wallet sets
    // text there in white whatever the card's colours, which vanishes on the light card.
    // So the member number, under the name as the app prints it above, comes after the
    // strip, then the status, with the plan top right.
    storeCard: {
      headerFields: [
        { key: "plan", label: "Plan", value: input.planLabel.toUpperCase() },
      ],
      secondaryFields: [
        {
          key: "number",
          label: input.holderName
            ? printedName(input.holderName, input.holderLocale)
            : HOLDER_LINE.toUpperCase(),
          value: input.memberNumber,
        },
      ],
      auxiliaryFields: [
        { key: "status", label: "Status", value: input.statusLabel },
      ],
      backFields: [
        {
          key: "benefits",
          label: "Your membership",
          value: config.benefitsUrl,
        },
        {
          key: "notice",
          label: "About this card",
          value:
            "This card represents a TREYN membership. It is not an identity document, a travel ticket, a hotel status or a payment card.",
        },
      ],
    },

    barcodes: [
      {
        format: "PKBarcodeFormatQR",
        // The member number and nothing else. A barcode is a thing strangers scan, and a
        // static code is an identifier, never an authorisation — the server decides what
        // any scan is allowed to do.
        message: input.memberNumber,
        messageEncoding: "iso-8859-1",
      },
    ],

    backgroundColor: TIER_COLOURS[input.tier].background,
    foregroundColor: TIER_COLOURS[input.tier].foreground,
    labelColor: TIER_COLOURS[input.tier].label,

    webServiceURL: config.webServiceURL,
    authenticationToken: input.authenticationToken,
  };

  assertNoSensitiveFields(pass);
  return pass;
}

export function assertNoSensitiveFields(pass: unknown): void {
  const offenders: string[] = [];

  const walk = (node: unknown, path: string): void => {
    if (Array.isArray(node)) {
      node.forEach((item, i) => walk(item, `${path}[${i}]`));
      return;
    }
    if (node && typeof node === "object") {
      for (const [key, value] of Object.entries(node)) {
        const normalised = key.toLowerCase().replace(/[^a-z]/g, "");
        if (FORBIDDEN_KEYS.includes(normalised)) offenders.push(`${path}.${key}`);

        // Field objects carry their name in `key`, so the check has to look there too.
        if (key === "key" && typeof value === "string") {
          const fieldKey = value.toLowerCase().replace(/[^a-z]/g, "");
          if (FORBIDDEN_KEYS.includes(fieldKey)) offenders.push(`${path}.${value}`);
        }
        walk(value, `${path}.${key}`);
      }
    }
  };

  walk(pass, "pass");

  if (offenders.length > 0) {
    throw new Error(
      `Refusing to build a pass carrying sensitive fields: ${offenders.join(", ")}. ` +
        `A Wallet pass is visible on a locked device.`,
    );
  }
}

/**
 * The manifest: SHA-1 of every file in the bundle.
 *
 * SHA-1 because that is what the pass format specifies — it is Apple's integrity check,
 * not ours, and the security of a pass rests on the PKCS#7 signature over this file.
 */
export function buildManifest(files: readonly ZipEntry[]): Buffer {
  const manifest: Record<string, string> = {};
  for (const file of files) {
    manifest[file.name] = createHash("sha1").update(file.data).digest("hex");
  }
  return Buffer.from(JSON.stringify(manifest, Object.keys(manifest).sort(), 2));
}

export interface AssembleInput {
  passJson: Record<string, unknown>;
  /** icon.png, logo.png and their @2x variants. Apple requires at least an icon. */
  images: readonly ZipEntry[];
  /** Detached PKCS#7 signature over manifest.json. */
  sign: (manifest: Buffer) => Promise<Buffer>;
}

export async function assemblePkpass(input: AssembleInput): Promise<Buffer> {
  const hasIcon = input.images.some((i) => i.name === "icon.png");
  if (!hasIcon) throw new Error("A pass needs an icon.png");

  const files: ZipEntry[] = [
    { name: "pass.json", data: Buffer.from(JSON.stringify(input.passJson, null, 2)) },
    ...input.images,
  ];

  const manifest = buildManifest(files);
  const signature = await input.sign(manifest);

  return createZip([
    ...files,
    { name: "manifest.json", data: manifest },
    { name: "signature", data: signature },
  ]);
}

/**
 * A pass's own authentication token.
 *
 * The device sends this to the update web service, so it is a credential: random, stored
 * hashed, and rotatable by reissuing the pass.
 */
export function generateAuthToken(): string {
  return randomBytes(24).toString("base64url");
}

/**
 * The member number printed on the card.
 *
 * Deliberately not derived from the user id: a photographed card should reveal nothing
 * that can be joined against anything else.
 */
export function generateMemberNumber(): string {
  const digits = randomBytes(6).readUIntBE(0, 6).toString().padStart(12, "0").slice(-12);
  return `${digits.slice(0, 4)} ${digits.slice(4, 8)} ${digits.slice(8, 12)}`;
}
