/**
 * Outgoing mail for the email check.
 *
 * - `HttpEmailSender`: POSTs `{from, to: [address], subject, text, html}` as JSON
 *   with `Authorization: Bearer <EMAIL_API_KEY>` to `EMAIL_API_URL`. That is
 *   the request shape of most transactional email APIs (Resend's
 *   `POST /emails`, for one); any provider that accepts it works by setting
 *   the URL and key, no code change.
 * - `HttpEmailSender` with `EMAIL_API_STYLE=mailgun`: Mailgun's `POST /v3/<domain>/messages`,
 *   which takes a form (`from`, `to`, `subject`, `text`, `html`) with HTTP Basic auth `api:<EMAIL_API_KEY>`
 *   (EU region: `https://api.eu.mailgun.net/v3/<domain>/messages`; set the URL).
 * - `AllowListEmailSender`: a closed test. Only addresses on `EMAIL_ALLOWLIST`
 *   (exact addresses, or `@domain` for a whole domain) reach the inner
 *   sender; the rest are dropped with a log line that does not name them.
 * - `LogEmailSender`: dev and tests. Writes the message, code included, to
 *   the worker log. Never configure it on a deployed environment.
 *
 * `EMAIL_SENDER` (`http` | `allowlist` | `log`) picks one; there is no
 * default, so a deployed worker without mail configuration refuses to start
 * an email check instead of silently logging codes.
 */

export interface EmailMessage {
  to: string;
  subject: string;
  /** The plain text part, always sent. */
  text: string;
  /** The HTML part, for clients that show it. */
  html?: string;
}

export interface EmailSender {
  send(message: EmailMessage): Promise<void>;
}

export class EmailConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EmailConfigError';
  }
}

/** How the HTTP email API takes a message: `json` (Resend-like) or `mailgun` (form, Basic auth). */
export type EmailApiStyle = 'json' | 'mailgun';

export class HttpEmailSender implements EmailSender {
  constructor(
    private readonly apiUrl: string,
    private readonly apiKey: string,
    private readonly from: string,
    // A wrapper, never `fetch` itself: called as `this.fetcher(...)` the global gets another
    // `this`, which workerd refuses ("Illegal invocation").
    private readonly fetcher: typeof fetch = (input, init) => fetch(input, init),
    private readonly style: EmailApiStyle = 'json',
  ) {}

  async send(message: EmailMessage): Promise<void> {
    const response = await this.fetcher(this.apiUrl, {
      method: 'POST',
      ...(this.style === 'mailgun' ? this.mailgunRequest(message) : this.jsonRequest(message)),
    });
    if (!response.ok) {
      // The provider's answer may echo the address; keep only the status.
      await response.body?.cancel();
      throw new Error(`email API answered ${response.status}`);
    }
    await response.body?.cancel();
  }

  private jsonRequest(message: EmailMessage): { headers: Record<string, string>; body: string } {
    return {
      headers: { Authorization: `Bearer ${this.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: this.from,
        to: [message.to],
        subject: message.subject,
        text: message.text,
        ...(message.html === undefined ? {} : { html: message.html }),
      }),
    };
  }

  /** Mailgun: a urlencoded form and `Authorization: Basic base64("api:<key>")`. */
  private mailgunRequest(message: EmailMessage): { headers: Record<string, string>; body: string } {
    return {
      headers: {
        Authorization: `Basic ${btoa(`api:${this.apiKey}`)}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        from: this.from,
        to: message.to,
        subject: message.subject,
        text: message.text,
        ...(message.html === undefined ? {} : { html: message.html }),
      }).toString(),
    };
  }
}

/** Parses `EMAIL_ALLOWLIST`: comma- or whitespace-separated addresses and `@domain`s. */
export function parseAllowList(value: string | undefined): string[] {
  return (value ?? '')
    .split(/[\s,]+/)
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry.length > 0);
}

export function isAllowed(address: string, allowList: string[]): boolean {
  const lower = address.trim().toLowerCase();
  const at = lower.lastIndexOf('@');
  const domain = at >= 0 ? lower.slice(at) : null;
  return allowList.some((entry) =>
    entry.startsWith('@') ? domain === entry : entry === lower,
  );
}

export class AllowListEmailSender implements EmailSender {
  constructor(
    private readonly inner: EmailSender,
    private readonly allowList: string[],
  ) {}

  async send(message: EmailMessage): Promise<void> {
    if (!isAllowed(message.to, this.allowList)) {
      console.log(
        JSON.stringify({ level: 'info', msg: 'email dropped: address not on EMAIL_ALLOWLIST' }),
      );
      return;
    }
    await this.inner.send(message);
  }
}

export class LogEmailSender implements EmailSender {
  async send(message: EmailMessage): Promise<void> {
    console.log(
      JSON.stringify({
        level: 'info',
        msg: 'email (log sender, not delivered)',
        to: message.to,
        subject: message.subject,
        text: message.text,
      }),
    );
  }
}

export interface EmailEnv {
  EMAIL_SENDER?: string;
  EMAIL_API_URL?: string;
  EMAIL_API_KEY?: string;
  EMAIL_API_STYLE?: string;
  EMAIL_FROM?: string;
  EMAIL_ALLOWLIST?: string;
}

function httpSender(env: EmailEnv): HttpEmailSender {
  const missing = (['EMAIL_API_URL', 'EMAIL_API_KEY', 'EMAIL_FROM'] as const).filter(
    (name) => !env[name],
  );
  if (missing.length > 0) {
    throw new EmailConfigError(`EMAIL_SENDER needs ${missing.join(', ')}`);
  }
  let url: URL;
  try {
    url = new URL(env.EMAIL_API_URL!);
  } catch {
    throw new EmailConfigError('EMAIL_API_URL is not a URL');
  }
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) {
    throw new EmailConfigError('EMAIL_API_URL must be https (http only on localhost)');
  }
  const style = env.EMAIL_API_STYLE ?? 'json';
  if (style !== 'json' && style !== 'mailgun') {
    throw new EmailConfigError('EMAIL_API_STYLE must be json or mailgun');
  }
  return new HttpEmailSender(url.toString(), env.EMAIL_API_KEY!, env.EMAIL_FROM!, undefined, style);
}

/** The sender `EMAIL_SENDER` names, built from the environment. */
export function emailSenderFromEnv(env: EmailEnv): EmailSender {
  switch (env.EMAIL_SENDER) {
    case 'http':
      return httpSender(env);
    case 'allowlist': {
      const allowList = parseAllowList(env.EMAIL_ALLOWLIST);
      if (allowList.length === 0) {
        throw new EmailConfigError('EMAIL_SENDER=allowlist needs EMAIL_ALLOWLIST');
      }
      return new AllowListEmailSender(httpSender(env), allowList);
    }
    case 'log':
      return new LogEmailSender();
    default:
      throw new EmailConfigError('EMAIL_SENDER must be one of http, allowlist, log');
  }
}
