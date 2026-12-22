import type { EmailMessage } from '../lib/email-sender';

/**
 * The mail with the code, in the look of coasys.id: lavender on indigo, and indigo on a pale page.
 *
 * Mail clients keep only simple HTML: tables, inline styles, no script. The light colours are
 * inline, so a client that drops the `<style>` block still shows a readable mail; the block adds
 * the dark colours for clients that follow the device. Nothing is loaded from the network: no
 * image, no font and no tracking pixel.
 */

const FONT = "'Bricolage Grotesque',system-ui,-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const MONO = "ui-monospace,'SF Mono',Menlo,Consolas,monospace";

const DARK = `@media (prefers-color-scheme:dark){
.page{background:#131533!important}
.card{background:#1b1e45!important;border-color:#373b63!important}
.text{color:#ffffff!important}
.muted,.muted a{color:#c7c9dc!important}
.accent{color:#b8c3ff!important}
.code{background:#131533!important;border-color:#b8c3ff!important;color:#ffffff!important}
}`;

function html(code: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>Your Coasys ID code</title>
<style>${DARK}</style>
</head>
<body class="page" style="margin:0;padding:0;background:#f1f2fa">
<table role="presentation" class="page" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f1f2fa">
<tr><td align="center" style="padding:40px 16px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:480px">
<tr><td class="text" style="padding:0 4px 20px;font-family:${FONT};font-size:24px;font-weight:700;letter-spacing:-0.5px;color:#1b1d2a">coasys<span class="accent" style="padding-left:6px;font-size:16px;letter-spacing:0;color:#4a4f8a">ID</span></td></tr>
<tr><td class="card" style="padding:32px 28px;background:#ffffff;border:1px solid #d9dbef;border-radius:18px">
<h1 class="text" style="margin:0 0 20px;font-family:${FONT};font-size:26px;line-height:1.2;font-weight:400;color:#1b1d2a">Here is your code</h1>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
<tr><td class="code" align="center" style="padding:20px 8px;background:#f1f2fa;border:2px solid #4a4f8a;border-radius:12px;font-family:${MONO};font-size:36px;line-height:1;font-weight:700;letter-spacing:8px;color:#1b1d2a">${code}</td></tr>
</table>
<p class="muted" style="margin:20px 0 0;font-family:${FONT};font-size:16px;line-height:1.5;color:#555a6b">Type it on the page you came from. It works for 30 minutes.</p>
</td></tr>
<tr><td class="muted" style="padding:20px 4px 0;font-family:${FONT};font-size:14px;line-height:1.5;color:#555a6b">You did not ask for this? Then ignore this mail. Never give the code to anybody.<br>Coasys ID is built by <a href="https://coasys.org" style="color:#555a6b">Coasys</a>.</td></tr>
</table>
</td></tr>
</table>
</body>
</html>
`;
}

/** The mail with the code. `code` is the six digits the service made. */
export function codeMessage(to: string, code: string): EmailMessage {
  if (!/^\d{6}$/.test(code)) throw new Error('a code is six digits');
  return {
    to,
    subject: `Your Coasys ID code: ${code}`,
    text: [
      `Your Coasys ID code is ${code}.`,
      '',
      'Type it on the page you came from. It works for 30 minutes.',
      '',
      'You did not ask for this? Then ignore this mail. Never give the code to anybody.',
      'Coasys ID is built by Coasys: https://coasys.org',
    ].join('\n'),
    html: html(code),
  };
}
