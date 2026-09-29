import { env } from "../env.ts";

/**
 * Outbound email.
 *
 * Only transactional mail goes through here, and at the moment that is exactly one
 * message: the sign-in code. There is no template engine and no marketing path, because
 * the day this file grows one is the day someone accidentally sends a campaign from the
 * same domain the archive depends on.
 */

export class MailNotSent extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "MailNotSent";
    this.code = code;
  }
}

/**
 * Send the sign-in code.
 *
 * With no provider configured this logs the code instead of failing. That is deliberate
 * and scoped to development: a local checkout should be able to sign in without an API
 * key, and `assertMailConfigured` keeps the same shortcut from ever running in production.
 */
export async function sendLoginCode(email: string, code: string): Promise<void> {
  const key = env().RESEND_API_KEY;
  const from = env().MAIL_FROM;

  if (!key || !from) {
    if (env().NODE_ENV === "production") {
      throw new MailNotSent("not_configured", "No mail provider configured");
    }
    console.log(`[mail] (dev) sign-in code for ${email}: ${code}`);
    return;
  }

  let res: Response;
  try {
    res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({
        from,
        to: [email],
        subject: `${code} is your TREYN sign-in code`,
        text: loginCodeText(code),
        html: loginCodeHtml(code),
      }),
    });
  } catch (error) {
    throw new MailNotSent("network", `Could not reach the mail provider: ${String(error)}`);
  }

  if (!res.ok) {
    // The body often says exactly what is wrong (unverified domain, bad key), and losing
    // it means guessing later.
    const detail = await res.text().catch(() => "");
    throw new MailNotSent("rejected", `Mail provider returned ${res.status}: ${detail.slice(0, 300)}`);
  }
}

/**
 * A short note to the people running TREYN, never to a user: "somebody asked for the
 * beta". Best effort: the caller has already stored whatever the note is about.
 */
export async function sendTeamNote(to: string, subject: string, text: string, replyTo?: string): Promise<boolean> {
  const key = env().RESEND_API_KEY;
  const from = env().MAIL_FROM;
  if (!key || !from) return false;
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ from, to: [to], subject, text, ...(replyTo ? { reply_to: replyTo } : {}) }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Whether mail can actually be sent.
 *
 * Checked by the route, not at boot. Sign-in is one feature among several, and an
 * unconfigured mail provider should cost exactly that feature: taking the whole API down
 * over it would mean journeys, imports and the wallet all stop because of a missing
 * variable none of them use.
 *
 * In development this is always true, because the code is logged instead of sent.
 */
export function canSendMail(): boolean {
  if (env().NODE_ENV !== "production") return true;
  return Boolean(env().RESEND_API_KEY && env().MAIL_FROM);
}

/**
 * The code goes in the subject line as well as the body, so it is readable from the
 * notification without opening anything.
 */
function loginCodeText(code: string): string {
  return [
    `Your TREYN sign-in code is ${code}`,
    "",
    "Type it into the app. It expires in 15 minutes and works once.",
    "",
    "If you did not ask to sign in, you can ignore this. Nobody can get in with",
    "your address alone, and no account was created.",
  ].join("\n");
}

function loginCodeHtml(code: string): string {
  return `<!doctype html>
<html><body style="margin:0;background:#FAF7F2;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',system-ui,sans-serif;color:#17191C">
  <div style="max-width:440px;margin:0 auto;padding:40px 24px">
    <p style="font-size:12px;letter-spacing:.14em;text-transform:uppercase;color:#656A70;margin:0 0 28px">TREYN</p>
    <h1 style="font-size:22px;font-weight:600;margin:0 0 10px">Your sign-in code</h1>
    <p style="font-size:15px;line-height:1.6;color:#4F545B;margin:0 0 24px">
      Type this into the app. It expires in 15 minutes and works once.
    </p>
    <p style="font-family:ui-monospace,'SF Mono',Menlo,monospace;font-size:34px;font-weight:600;
              letter-spacing:.22em;margin:0 0 28px;color:#123328">${code}</p>
    <p style="font-size:13px;line-height:1.6;color:#656A70;margin:0;padding-top:20px;border-top:1px solid #E4DFD6">
      If you did not ask to sign in, ignore this. Nobody can get in with your address
      alone, and no account was created.
    </p>
  </div>
</body></html>`;
}
