import { Hono } from "hono";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { emit, query, queryOne, transaction } from "../db.ts";
import { currentUser, requireAuth } from "../auth.ts";
import {
  assemblePkpass,
  buildPassJson,
  generateAuthToken,
  generateMemberNumber,
} from "../wallet/pass.ts";
import { signManifest, signingMaterialFromEnv, SigningUnavailable } from "../wallet/sign.ts";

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
  return Boolean(signingMaterialFromEnv() && passImages() && passConfig().teamIdentifier);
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

function passImages() {
  const iconPath = process.env.PASS_ICON;
  if (!iconPath) return null;
  try {
    const icon = readFileSync(iconPath);
    return [{ name: "icon.png", data: icon }, { name: "icon@2x.png", data: icon }];
  } catch (error) {
    console.error(`[wallet] could not read PASS_ICON: ${(error as Error).message}`);
    return null;
  }
}

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

// ---------------------------------------------------------------- issuing

wallet.post("/apple", requireAuth, async (c) => {
  const user = currentUser(c);

  const material = signingMaterialFromEnv();
  const images = passImages();

  if (!material || !images || !passConfig().teamIdentifier) {
    // An unsigned pass is not a pass — the device rejects it with no useful message. Say
    // so plainly here rather than shipping something that silently fails on the phone.
    console.error("[wallet] signing material, icon or team id is not configured");
    return c.json({ error: "not_configured" }, 503);
  }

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
    const memberNumber = existing?.member_number ?? generateMemberNumber();

    // The token rotates on every issue: a pass that has been re-downloaded invalidates
    // whatever the previous copy was carrying.
    const authToken = generateAuthToken();

    if (existing) {
      await tx.query(
        `UPDATE wallet_passes
            SET auth_token_hash = $2, revision = revision + 1, state = 'active', updated_at = now()
          WHERE id = $1`,
        [existing.id, hashToken(authToken)],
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

    return { serialNumber, memberNumber, authToken };
  });

  const profile = await queryOne<{ display_name: string | null }>(
    `SELECT display_name FROM users WHERE id = $1`,
    [user.id],
  );

  try {
    const pkpass = await assemblePkpass({
      passJson: buildPassJson(
        {
          memberNumber: issued.memberNumber,
          displayName: profile?.display_name ?? "TREYN member",
          statusLabel: "Member",
          planLabel: user.plan === "member" ? "Free" : user.plan === "plus" ? "Plus" : "777",
          authenticationToken: issued.authToken,
          serialNumber: issued.serialNumber,
        },
        passConfig(),
      ),
      images,
      sign: (manifest) => signManifest(manifest, material),
    });

    return new Response(pkpass, {
      headers: {
        "content-type": "application/vnd.apple.pkpass",
        "content-disposition": `attachment; filename="treyn.pkpass"`,
      },
    });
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
): Promise<{ id: string; user_id: string } | null> {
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

  return { id: pass.id, user_id: pass.user_id };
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
  const pass = await authenticatePass(c, c.req.param("serial"));
  if (!pass) return c.body(null, 401);

  // Regenerating here needs the same signing material as issuing; until that is wired for
  // the device path this reports honestly rather than returning an unsigned pass the
  // device would reject with no explanation.
  return c.json({ error: "not_implemented" }, 501);
});

/** Apple posts device-side errors here. Logged, never trusted. */
wallet.post("/v1/log", async (c) => {
  const body = await c.req.json().catch(() => ({}) as { logs?: string[] });
  for (const line of (body.logs ?? []).slice(0, 20)) {
    console.warn(`[wallet:device] ${String(line).slice(0, 500)}`);
  }
  return c.body(null, 200);
});
