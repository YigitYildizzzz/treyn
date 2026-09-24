/**
 * Early access signups from the landing page.
 *
 * The site ships `script-src 'none'` and keeps it, so this is a plain HTML form
 * POST with no JavaScript on the page. Everything HTML cannot express is checked
 * here: "at least one handle" for a creator partnership, the honeypot, and the
 * shape of an address.
 *
 * A signup is never dropped because of our own configuration. The record is
 * always written to the function log first, and the email is best effort on top
 * of that, so a missing RESEND_API_KEY costs us the notification, not the lead.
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

async function notify(record) {
  const key = process.env.RESEND_API_KEY;
  const to = process.env.EARLY_ACCESS_TO;
  if (!key || !to) return { sent: false, reason: "not_configured" };

  const lines = [
    `Name:    ${record.name}`,
    `Email:   ${record.email}`,
    `Updates: ${record.updates ? "yes" : "no"}`,
    record.creator
      ? `Creator: ${["youtube", "instagram", "tiktok"]
          .filter((k) => record[k])
          .map((k) => `${k}=${record[k]}`)
          .join("  ")}`
      : "Creator: no",
    `When:    ${record.at}`,
  ];

  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({
        from: process.env.EARLY_ACCESS_FROM || "TREYN <onboarding@resend.dev>",
        to: [to],
        reply_to: record.email,
        subject: `Early access: ${record.name}${record.creator ? " (creator)" : ""}`,
        text: lines.join("\n"),
      }),
    });
    if (!res.ok) return { sent: false, reason: `resend_${res.status}` };
    return { sent: true };
  } catch (err) {
    return { sent: false, reason: `resend_threw_${err?.name || "error"}` };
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

  // Written before the email is attempted, so the lead survives a mail outage.
  console.log(JSON.stringify(record));

  const mail = await notify(record);
  if (!mail.sent) console.warn(JSON.stringify({ type: "early_access_notify_failed", reason: mail.reason, email }));

  res.status(303).setHeader("location", "/thanks");
  return res.end();
}
