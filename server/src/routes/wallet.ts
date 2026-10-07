import { Hono } from "hono";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { emit, query, queryOne, transaction } from "../db.ts";
import { currentUser, planForUser, requireAuth } from "../auth.ts";
import { memberNumberFor } from "../domain/member-number.ts";
import type { Plan } from "../domain/quota.ts";
import type { Tier } from "../domain/tiers.ts";
import { reconcileTravelAwards, travelStanding } from "../domain/travel-awards.ts";
import { assemblePkpass, buildPassJson, generateAuthToken } from "../wallet/pass.ts";
import { signManifest, signingMaterialFromEnv, SigningUnavailable } from "../wallet/sign.ts";
import type { ZipEntry } from "../wallet/zip.ts";

/**
 * Apple Wallet.
 *
 * Two halves that authenticate completely differently:
 *
 *  - Issuing a pass is a normal authenticated API call — a signed-in user asks for their
 *    own card.
 *  - The update web service is called by the *device*, which has no session. It presents
 *    the pass's own authentication token, so that token is the credential and is stored
 *    hashed like any other.
 */

export const wallet = new Hono();

/**
 * Whether a pass can be issued right now.
 *
 * Asked by the account screen so the Wallet button can say "not yet" before anybody taps
 * it, instead of accepting the tap and then failing. Everything it checks comes from the
 * paid Apple Developer account — the pass type certificate, Apple's intermediate, the team
 * id — so until that account exists, the honest answer is no.
 */
export function walletAvailable(): boolean {
  return Boolean(signingMaterialFromEnv() && passImages("passenger") && passConfig().teamIdentifier);
}

function passConfig() {
  return {
    passTypeIdentifier: process.env.PASS_TYPE_IDENTIFIER ?? "pass.app.treyn.membership",
    teamIdentifier: process.env.APPLE_TEAM_ID ?? "",
    organizationName: "TREYN",
    webServiceURL: process.env.PASS_WEB_SERVICE_URL ?? "https://api.treyn.app/v1/wallet",
    benefitsUrl: "https://treyn.app/membership",
  };
}

/** Each tier's artwork, drawn by assets/wallet/render.swift into a folder beside the icon. */
const TIER_ARTWORK = ["logo.png", "logo@2x.png", "logo@3x.png", "strip.png", "strip@2x.png", "strip@3x.png"];

function passImages(tier: Tier): ZipEntry[] | null {
  const iconPath = process.env.PASS_ICON;
  if (!iconPath) return null;
  let icon: Buffer;
  try {
    icon = readFileSync(iconPath);
  } catch (error) {
    console.error(`[wallet] could not read PASS_ICON: ${(error as Error).message}`);
    return null;
  }
  const images: ZipEntry[] = [{ name: "icon.png", data: icon }, { name: "icon@2x.png", data: icon }];
  // A pass without the logo or the strip is still a valid pass, only a plainer one, so a
  // missing file is skipped rather than refused.
  for (const name of TIER_ARTWORK) {
    try {
      images.push({ name, data: readFileSync(path.join(path.dirname(iconPath), tier, name)) });
    } catch {
      // Plainer, not broken.
    }
  }
  return images;
}

const TIER_NAMES: Record<Tier, string> = {
  passenger: "Passenger",
  explorer: "Explorer",
  cartographer: "Cartographer",
  archivist: "Archivist",
};

const PLAN_NAMES: Record<Plan, string> = { member: "Free", plus: "Plus", tier777: "777" };

/**
 * The pass as things stand now.
 *
 * Plan and tier are read fresh every time, so a card fetched again after a trip or an
 * upgrade shows it, as the app's card does. Null when the box cannot sign.
 */
async function renderPass(pass: {
  userId: string;
  serialNumber: string;
  memberNumber: string;
  authToken: string;
}): Promise<Buffer | null> {
  const material = signingMaterialFromEnv();
  const config = passConfig();
  if (!material || !config.teamIdentifier) return null;

  const plan = await planForUser(pass.userId);
  // Settled first, as the account screen does, so Wallet and the app agree on the tier.
  await reconcileTravelAwards(pass.userId, plan);
  const { tier } = await travelStanding(pass.userId);
  const images = passImages(tier);
  if (!images) return null;
  const holder = await queryOne<{ display_name: string | null; name_locale: string | null }>(
    `SELECT display_name, name_locale FROM users WHERE id = $1`,
    [pass.userId],
  );

  return assemblePkpass({
    passJson: buildPassJson(
      {
        memberNumber: pass.memberNumber,
        holderName: holder?.display_name ?? null,
        holderLocale: holder?.name_locale ?? null,
        tier,
        statusLabel: TIER_NAMES[tier],
        planLabel: PLAN_NAMES[plan],
        authenticationToken: pass.authToken,
        serialNumber: pass.serialNumber,
      },
      config,
    ),
    images,
    sign: (manifest) => signManifest(manifest, material),
  });
}

function pkpassResponse(pkpass: Buffer): Response {
  return new Response(new Uint8Array(pkpass), {
    headers: {
      "content-type": "application/vnd.apple.pkpass",
      "content-disposition": `attachment; filename="treyn.pkpass"`,
      "last-modified": new Date().toUTCString(),
    },
  });
}

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

// ---------------------------------------------------------------- issuing

wallet.post("/apple", requireAuth, async (c) => {
  const user = currentUser(c);

  if (!walletAvailable()) {
    // An unsigned pass is not a pass — the device rejects it with no useful message. Say
    // so plainly here rather than shipping something that silently fails on the phone.
    console.error("[wallet] signing material, icon or team id is not configured");
    return c.json({ error: "not_configured" }, 503);
  }

  // Outside the transaction on purpose; memberNumberFor says why.
  const memberNumber = await memberNumberFor(user.id);

  const issued = await transaction(async (tx) => {
    // One live pass per user per platform. Reissuing keeps the same serial number so the
    // card already in someone's Wallet updates rather than becoming a second card.
    const existing = await tx.queryOne<{
      id: string;
      serial_number: string;
      member_number: string | null;
      revision: number;
    }>(
      `SELECT id, serial_number, member_number, revision
         FROM wallet_passes
        WHERE user_id = $1 AND platform = 'apple' AND voided_at IS NULL
          FOR UPDATE`,
      [user.id],
    );

    const serialNumber = existing?.serial_number ?? randomUUID();

    // The token rotates on every issue: a pass that has been re-downloaded invalidates
    // whatever the previous copy was carrying.
    const authToken = generateAuthToken();

    if (existing) {
      await tx.query(
        `UPDATE wallet_passes
            SET auth_token_hash = $2, member_number = $3, revision = revision + 1,
                state = 'active', updated_at = now()
          WHERE id = $1`,
        [existing.id, hashToken(authToken), memberNumber],
      );
    } else {
      await tx.query(
        `INSERT INTO wallet_passes
           (user_id, platform, external_id, serial_number, auth_token_hash, member_number, state)
         VALUES ($1, 'apple', $2, $2, $3, $4, 'active')`,
        [user.id, serialNumber, hashToken(authToken), memberNumber],
      );
    }

    await emit(tx, {
      aggregateId: user.id,
      type: "wallet.pass_issued",
      payload: { userId: user.id, platform: "apple", serialNumber },
    });

    return { serialNumber, authToken };
  });

  try {
    const pkpass = await renderPass({
      userId: user.id,
      serialNumber: issued.serialNumber,
      memberNumber,
      authToken: issued.authToken,
    });
    if (!pkpass) return c.json({ error: "not_configured" }, 503);
    return pkpassResponse(pkpass);
  } catch (error) {
    if (error instanceof SigningUnavailable) {
      console.error(`[wallet] ${error.message}`);
      return c.json({ error: "signing_failed" }, 503);
    }
    throw error;
  }
});

// ---------------------------------------------------------------- update web service
//
// Apple's device-facing endpoints. The device authenticates with the pass's own token in
// an `ApplePass` authorization header — there is no session here.

async function authenticatePass(
  c: { req: { header: (name: string) => string | undefined } },
  serialNumber: string,
): Promise<{ id: string; user_id: string; token: string } | null> {
  const header = c.req.header("authorization");
  if (!header?.startsWith("ApplePass ")) return null;

  const token = header.slice("ApplePass ".length).trim();
  if (!token) return null;

  const pass = await queryOne<{ id: string; user_id: string; auth_token_hash: string | null }>(
    `SELECT id, user_id, auth_token_hash
       FROM wallet_passes
      WHERE platform = 'apple' AND serial_number = $1 AND voided_at IS NULL`,
    [serialNumber],
  );
  if (!pass?.auth_token_hash) return null;

  const a = Buffer.from(hashToken(token));
  const b = Buffer.from(pass.auth_token_hash);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

  return { id: pass.id, user_id: pass.user_id, token };
}

/** The device asks to be told when this pass changes. */
wallet.post("/v1/devices/:deviceId/registrations/:passTypeId/:serial", async (c) => {
  const serial = c.req.param("serial");
  const pass = await authenticatePass(c, serial);
  if (!pass) return c.body(null, 401);

  const body = await c.req.json().catch(() => ({}) as { pushToken?: string });
  if (!body.pushToken) return c.json({ error: "no_push_token" }, 400);

  const existing = await queryOne(
    `SELECT 1 FROM wallet_registrations WHERE pass_id = $1 AND device_library_id = $2`,
    [pass.id, c.req.param("deviceId")],
  );

  await query(
    `INSERT INTO wallet_registrations (pass_id, device_library_id, push_token)
     VALUES ($1, $2, $3)
     ON CONFLICT (pass_id, device_library_id) DO UPDATE SET push_token = EXCLUDED.push_token`,
    [pass.id, c.req.param("deviceId"), body.pushToken],
  );

  // 201 for a new registration, 200 for one we already had. Apple's spec distinguishes them.
  return c.body(null, existing ? 200 : 201);
});

wallet.delete("/v1/devices/:deviceId/registrations/:passTypeId/:serial", async (c) => {
  const pass = await authenticatePass(c, c.req.param("serial"));
  if (!pass) return c.body(null, 401);

  await query(`DELETE FROM wallet_registrations WHERE pass_id = $1 AND device_library_id = $2`, [
    pass.id,
    c.req.param("deviceId"),
  ]);
  return c.body(null, 200);
});

/** Which of this device's passes changed since it last asked. */
wallet.get("/v1/devices/:deviceId/registrations/:passTypeId", async (c) => {
  const since = c.req.query("passesUpdatedSince");

  const rows = await query<{ serial_number: string; updated_at: Date }>(
    `SELECT p.serial_number, p.updated_at
       FROM wallet_passes p
       JOIN wallet_registrations r ON r.pass_id = p.id
      WHERE r.device_library_id = $1
        AND p.voided_at IS NULL
        AND ($2::timestamptz IS NULL OR p.updated_at > $2::timestamptz)`,
    [c.req.param("deviceId"), since ?? null],
  );

  // 204 means "nothing changed", which is what stops the device polling in a loop.
  if (rows.length === 0) return c.body(null, 204);

  const lastUpdated = rows
    .map((r) => new Date(r.updated_at).toISOString())
    .sort()
    .at(-1)!;

  return c.json({ serialNumbers: rows.map((r) => r.serial_number), lastUpdated });
});

/** The device fetches the current version of a pass. */
wallet.get("/v1/passes/:passTypeId/:serial", async (c) => {
  const serialNumber = c.req.param("serial");
  const pass = await authenticatePass(c, serialNumber);
  if (!pass) return c.body(null, 401);

  try {
    const pkpass = await renderPass({
      userId: pass.user_id,
      serialNumber,
      memberNumber: await memberNumberFor(pass.user_id),
      // The device proved itself with this token, so the new version carries the same
      // one. Rotating it here would strand a device that fails to save what we send.
      authToken: pass.token,
    });
    if (!pkpass) return c.json({ error: "not_configured" }, 503);
    return pkpassResponse(pkpass);
  } catch (error) {
    if (error instanceof SigningUnavailable) {
      console.error(`[wallet] ${error.message}`);
      return c.json({ error: "signing_failed" }, 503);
    }
    throw error;
  }
});

/** Apple posts device-side errors here. Logged, never trusted. */
wallet.post("/v1/log", async (c) => {
  const body = await c.req.json().catch(() => ({}) as { logs?: string[] });
  for (const line of (body.logs ?? []).slice(0, 20)) {
    console.warn(`[wallet:device] ${String(line).slice(0, 500)}`);
  }
  return c.body(null, 200);
});
