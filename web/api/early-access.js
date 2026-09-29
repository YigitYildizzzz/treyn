import { createHmac } from "node:crypto";

/**
 * Early access signups from the landing page.
 *
 * The site ships `script-src 'none'` and keeps it, so this is a plain HTML form
 * POST with no JavaScript on the page. Everything HTML cannot express is checked
 * here: "at least one handle" for a creator partnership, the honeypot, and the
 * shape of an address.
 *
 * The list lives in the API's database, not here. It used to be written to this
 * function's log, which the host keeps for hours, so signups were being lost as
 * they arrived. Each one is signed with a secret the site and the API share, and a
 * signup the API could not store is said so to the person, rather than thanked for
 * and dropped.
 */

const MAX = { name: 80, email: 160, handle: 120 };

/** Deliberately loose. The real test of an address is whether mail arrives. */
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function field(body, key, limit) {
  const raw = body?.[key];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return typeof value === "string" ? value.trim().slice(0, limit) : "";
}

/**
 * People paste whole profile URLs, "@name", or bare names. Store the bare name
 * so two spellings of the same creator do not read as two creators.
 */
function handle(value) {
  if (!value) return "";
  let v = value.trim();
  v = v.replace(/^https?:\/\//i, "").replace(/^www\./i, "");
  v = v.replace(/^(youtube\.com|instagram\.com|tiktok\.com)\/?/i, "");
  v = v.replace(/^(@|c\/|channel\/|user\/)/i, "");
  v = v.split(/[/?#]/)[0];
  return v.trim().slice(0, MAX.handle);
}

function page(status, title, message) {
  return { status, html: `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · TREYN</title>
<meta name="robots" content="noindex">
<link rel="icon" href="/assets/favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/styles.css">
</head><body>
<main class="legal"><div class="wrap">
  <p class="eyebrow">TREYN</p>
  <h1>${title}</h1>
  <p class="lede">${message}</p>
  <p style="margin-top:28px"><a class="btn btn-primary" href="/#early">Back to the form</a></p>
</div></main>
</body></html>` };
}

async function store(record) {
  const secret = process.env.EARLY_ACCESS_SECRET;
  if (!secret) return { stored: false, reason: "not_configured" };

  const body = JSON.stringify({
    name: record.name,
    email: record.email,
    updates: record.updates,
    ...(record.youtube ? { youtube: record.youtube } : {}),
    ...(record.instagram ? { instagram: record.instagram } : {}),
    ...(record.tiktok ? { tiktok: record.tiktok } : {}),
  });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");

  try {
    const res = await fetch(`${process.env.TREYN_API_URL || "https://api.treyn.app"}/v1/early-access`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-treyn-signature": signature,
        "x-treyn-timestamp": timestamp,
      },
      body,
      signal: AbortSignal.timeout(8000),
    });
    return res.ok ? { stored: true } : { stored: false, reason: `api_${res.status}` };
  } catch (err) {
    return { stored: false, reason: `api_unreachable_${err?.name || "error"}` };
  }
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    const p = page(405, "Wrong door", "This address only accepts the signup form.");
    res.status(p.status).setHeader("content-type", "text/html; charset=utf-8");
    return res.send(p.html);
  }

  let body = req.body;
  if (typeof body === "string") body = Object.fromEntries(new URLSearchParams(body));

  // A bot fills every field it is given. A human never sees this one.
  if (field(body, "company", 200)) {
    res.status(303).setHeader("location", "/thanks");
    return res.end();
  }

  const name = field(body, "name", MAX.name);
  const email = field(body, "email", MAX.email);

  if (name.length < 2) {
    const p = page(400, "We need a name", "Two characters or more, so we know who to write to.");
    res.status(p.status).setHeader("content-type", "text/html; charset=utf-8");
    return res.send(p.html);
  }
  if (!EMAIL.test(email)) {
    const p = page(400, "That address looks wrong", "Check it and send the form again. It is the only way we can reach you.");
    res.status(p.status).setHeader("content-type", "text/html; charset=utf-8");
    return res.send(p.html);
  }

  const youtube = handle(field(body, "youtube", MAX.handle));
  const instagram = handle(field(body, "instagram", MAX.handle));
  const tiktok = handle(field(body, "tiktok", MAX.handle));

  // One handle is enough to count as a creator application; none means they
  // simply did not apply, which is not an error.
  const creator = Boolean(youtube || instagram || tiktok);

  const record = {
    type: "early_access",
    name,
    email,
    updates: field(body, "updates", 10) === "yes",
    creator,
    youtube,
    instagram,
    tiktok,
    at: new Date().toISOString(),
  };

  const saved = await store(record);
  if (!saved.stored) {
    // Logged in full, so it can be recovered by hand while the log lasts, and said to the
    // person: "thanks" for a signup nobody kept is the one answer this form must not give.
    console.error(JSON.stringify({ ...record, type: "early_access_not_stored", reason: saved.reason }));
    const p = page(503, "That didn't go through", "We couldn't save your request just now. Please send the form again in a minute.");
    res.status(p.status).setHeader("content-type", "text/html; charset=utf-8");
    return res.send(p.html);
  }

  res.status(303).setHeader("location", "/thanks");
  return res.end();
}
