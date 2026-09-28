/**
 * The page an invitation link opens: treyn.app/i/K7Q2M9XD.
 *
 * Every invite link the app shared used to land on a 404. This says what the code is and
 * what to do with it: the app is in beta, and the code is added in the app before the first
 * trip is filed, which is the only time it can count for the friend who sent it.
 *
 * Rendered here rather than as a static page because the code is in the path and the site
 * runs no JavaScript. The code is checked against the alphabet codes are made from before
 * it is written into the page, so nothing else from the address ever reaches the HTML.
 */

/** The invite alphabet: no O/0, no I/1/L. Eight characters. */
const CODE = /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8}$/;

function render(code) {
  const shown = code ? `${code.slice(0, 4)} ${code.slice(4)}` : null;
  const body = shown
    ? `<p class="eyebrow">Invitation</p>
  <h1>You've been invited to TREYN</h1>
  <p class="lede">Your own travel archive. Forward a booking and it becomes a record you keep, on a
  map of everywhere you have been, whichever site you booked it on.</p>
  <div class="callout-box">
    <p>Your invitation code</p>
    <p style="font-family:var(--mono);font-size:30px;letter-spacing:4px;color:var(--ink);margin:6px 0 0">${shown}</p>
  </div>
  <h2>How it works</h2>
  <ul class="plain">
    <li>TREYN is in beta on iPhone. Ask for access below and we will send you an invitation.</li>
    <li>Sign in to the app, open <strong>Card</strong>, and add this code under Invite
        before you archive your first trip.</li>
    <li>When you archive your first trip from a real booking, it counts for the friend who
        invited you.</li>
  </ul>`
    : `<p class="eyebrow">Invitation</p>
  <h1>That invitation link looks incomplete</h1>
  <p class="lede">Invitation codes are eight letters and numbers. Ask your friend to send the link
  again, or copy the code from their message.</p>`;

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${shown ? "You're invited" : "Invitation"} · TREYN</title>
<meta name="robots" content="noindex">
<link rel="icon" href="/assets/favicon.svg" type="image/svg+xml">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Newsreader:opsz,wght@6..72,400;6..72,500;6..72,600&family=Inter:wght@400;500;600&display=swap" rel="stylesheet">
<link rel="stylesheet" href="/styles.css">
</head><body>
<main class="legal"><div class="wrap">
  ${body}
  <p style="margin-top:28px"><a class="btn btn-primary" href="/#early">Ask for early access</a></p>
</div></main>
</body></html>`;
}

export default function handler(req, res) {
  const raw = String(req.query?.code ?? "");
  const code = raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
  const valid = CODE.test(code);
  res.status(valid ? 200 : 404);
  res.setHeader("content-type", "text/html; charset=utf-8");
  res.setHeader("cache-control", "public, max-age=300");
  res.send(render(valid ? code : null));
}
