import type { EmailMessage } from "./sender.js";

/**
 * Email templates: plain, single-column HTML that reads well on a phone, plus a text part.
 * Every value put into HTML is escaped. No tracking pixels, no remote images.
 */

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function layout(input: { preheader: string; body: string; footer: string }): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>Otie</title>
</head>
<body style="margin:0;padding:0;background:#ffffff;color:#25252d;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:16px;line-height:1.5;">
<div style="display:none;max-height:0;overflow:hidden;">${escapeHtml(input.preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
<tr><td align="center" style="padding:24px 16px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:480px;">
<tr><td style="padding-bottom:16px;font-size:20px;font-weight:600;">Otie</td></tr>
<tr><td>${input.body}</td></tr>
<tr><td style="padding-top:32px;font-size:13px;color:#6b6b76;">${input.footer}</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
}

const button = (href: string, label: string) =>
  `<p style="margin:24px 0;"><a href="${escapeHtml(href)}" style="display:inline-block;background:#25252d;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:10px;font-weight:600;">${escapeHtml(label)}</a></p>`;

/** "Your Otie code is 123456. It expires in 10 minutes." */
export function signInCodeEmail(input: {
  to: string;
  code: string;
  minutes: number;
}): EmailMessage {
  if (!/^\d{6}$/.test(input.code)) throw new RangeError("signInCodeEmail: code must be 6 digits");
  const line = `Your Otie code is ${input.code}. It expires in ${input.minutes} minutes.`;
  const ignore = "If you didn't ask for this code, you can ignore this email.";
  return {
    to: input.to,
    category: "sign_in_code",
    subject: `Your Otie code is ${input.code}`,
    text: `${line}\n\n${ignore}\n`,
    html: layout({
      preheader: line,
      body: `<p style="margin:0 0 8px;">Your Otie code is</p>
<p style="margin:0 0 16px;font-size:32px;font-weight:700;letter-spacing:6px;font-family:ui-monospace,Menlo,Consolas,monospace;">${input.code}</p>
<p style="margin:0;">It expires in ${input.minutes} minutes.</p>`,
      footer: escapeHtml(ignore),
    }),
  };
}

/** RFC 8058 one-click unsubscribe headers (Gmail and Yahoo require them for bulk senders). */
export function listUnsubscribeHeaders(unsubscribeUrl: string): Record<string, string> {
  return {
    "List-Unsubscribe": `<${unsubscribeUrl}>`,
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  };
}

/**
 * Setup reminder (24 h, then 72 h after the last setup activity). The link goes to sign-in, which
 * resumes setup where the person stopped; it carries no token that skips sign-in.
 */
export function setupReminderEmail(input: {
  to: string;
  firstName: string | null;
  resumeUrl: string;
  unsubscribeUrl: string;
  /** 1 = first reminder (24 h), 2 = last reminder (72 h). */
  seq: 1 | 2;
}): EmailMessage {
  const hi = input.firstName ? `Hi ${input.firstName},` : "Hi,";
  const lead =
    input.seq === 1
      ? "You started setting up Otie but didn't finish. It only takes a couple of minutes to pick up where you left off."
      : "Your Otie setup is still waiting for you. This is the last reminder we'll send.";
  const subject = input.seq === 1 ? "Finish setting up Otie" : "Your Otie setup is still waiting";
  const stop = "Don't want these reminders?";
  return {
    to: input.to,
    category: `setup_reminder_${input.seq}`,
    subject,
    headers: listUnsubscribeHeaders(input.unsubscribeUrl),
    text: `${hi}\n\n${lead}\n\nContinue setup: ${input.resumeUrl}\n(You'll sign in first.)\n\n${stop} Stop reminders: ${input.unsubscribeUrl}\n`,
    html: layout({
      preheader: lead,
      body: `<p style="margin:0 0 16px;">${escapeHtml(hi)}</p>
<p style="margin:0;">${escapeHtml(lead)}</p>
${button(input.resumeUrl, "Continue setup")}
<p style="margin:0;font-size:14px;color:#6b6b76;">You'll sign in first, then carry on from where you stopped.</p>`,
      footer: `${escapeHtml(stop)} <a href="${escapeHtml(input.unsubscribeUrl)}" style="color:#6b6b76;">Stop reminders</a>`,
    }),
  };
}
