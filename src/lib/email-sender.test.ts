import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  AllowListEmailSender,
  EmailConfigError,
  emailSenderFromEnv,
  HttpEmailSender,
  isAllowed,
  LogEmailSender,
  parseAllowList,
  type EmailMessage,
  type EmailSender,
} from './email-sender';

const MESSAGE: EmailMessage = { to: 'person@example.org', subject: 'Code', text: 'Your code is 123456.' };

class RecordingSender implements EmailSender {
  sent: EmailMessage[] = [];
  async send(message: EmailMessage) {
    this.sent.push(message);
  }
}

afterEach(() => vi.restoreAllMocks());

describe('HttpEmailSender', () => {
  it('POSTs {from, to, subject, text} with the bearer key to the API URL', async () => {
    const requests: Request[] = [];
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push(new Request(input, init));
      return new Response('{"id":"1"}', { status: 200 });
    }) as typeof fetch;
    await new HttpEmailSender('https://mail.example/emails', 'key-1', 'Coasys <no-reply@example.org>', fetcher).send(
      MESSAGE,
    );
    expect(requests).toHaveLength(1);
    const req = requests[0]!;
    expect(req.method).toBe('POST');
    expect(req.url).toBe('https://mail.example/emails');
    expect(req.headers.get('Authorization')).toBe('Bearer key-1');
    expect(req.headers.get('Content-Type')).toBe('application/json');
    expect(await req.json()).toEqual({
      from: 'Coasys <no-reply@example.org>',
      to: ['person@example.org'],
      subject: 'Code',
      text: 'Your code is 123456.',
    });
  });

  it('POSTs a form with Basic api:<key> in the Mailgun style', async () => {
    const requests: Request[] = [];
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push(new Request(input, init));
      return new Response('{"id":"<1@mg>"}', { status: 200 });
    }) as typeof fetch;
    await new HttpEmailSender(
      'https://api.mailgun.net/v3/mg.example.org/messages',
      'key-2',
      'Coasys <no-reply@mg.example.org>',
      fetcher,
      'mailgun',
    ).send(MESSAGE);
    const req = requests[0]!;
    expect(req.method).toBe('POST');
    expect(req.headers.get('Authorization')).toBe(`Basic ${btoa('api:key-2')}`);
    expect(req.headers.get('Content-Type')).toBe('application/x-www-form-urlencoded');
    const form = new URLSearchParams(await req.text());
    expect(Object.fromEntries(form)).toEqual({
      from: 'Coasys <no-reply@mg.example.org>',
      to: 'person@example.org',
      subject: 'Code',
      text: 'Your code is 123456.',
    });
  });

  it('throws on a refusal, naming only the status', async () => {
    const fetcher = (async () => new Response('bad person@example.org', { status: 422 })) as typeof fetch;
    const sender = new HttpEmailSender('https://mail.example/emails', 'k', 'f@example.org', fetcher);
    await expect(sender.send(MESSAGE)).rejects.toThrow(/^email API answered 422$/);
  });

  it('calls the global fetch without another this, as workerd requires', async () => {
    // workerd throws "Illegal invocation" when fetch runs with a `this` other than the global.
    const strictFetch = vi.fn(function (this: unknown) {
      if (this !== undefined && this !== globalThis) throw new TypeError('Illegal invocation');
      return Promise.resolve(new Response('{}', { status: 200 }));
    });
    vi.stubGlobal('fetch', strictFetch);
    try {
      await new HttpEmailSender('https://mail.example/emails', 'k', 'f@example.org').send(MESSAGE);
      expect(strictFetch).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('EMAIL_API_STYLE', () => {
  const base = { EMAIL_SENDER: 'http', EMAIL_API_URL: 'https://api.mailgun.net/v3/mg.example.org/messages', EMAIL_API_KEY: 'k', EMAIL_FROM: 'f@example.org' };
  it('accepts json (the default) and mailgun', () => {
    expect(emailSenderFromEnv(base)).toBeInstanceOf(HttpEmailSender);
    expect(emailSenderFromEnv({ ...base, EMAIL_API_STYLE: 'mailgun' })).toBeInstanceOf(HttpEmailSender);
  });
  it('refuses any other style', () => {
    expect(() => emailSenderFromEnv({ ...base, EMAIL_API_STYLE: 'sendgrid' })).toThrow(EmailConfigError);
  });
});

describe('allow-list', () => {
  it('parses addresses and @domains, case-insensitively', () => {
    const list = parseAllowList(' A@Example.org, @team.example\n b@x.org ');
    expect(list).toEqual(['a@example.org', '@team.example', 'b@x.org']);
    expect(isAllowed('a@EXAMPLE.org', list)).toBe(true);
    expect(isAllowed('anyone@team.example', list)).toBe(true);
    expect(isAllowed('anyone@sub.team.example', list)).toBe(false);
    expect(isAllowed('c@x.org', list)).toBe(false);
    expect(parseAllowList(undefined)).toEqual([]);
  });

  it('passes allowed addresses to the inner sender and drops the rest without naming them', async () => {
    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void logs.push(a.join(' ')));
    const inner = new RecordingSender();
    const sender = new AllowListEmailSender(inner, ['@example.org']);
    await sender.send(MESSAGE);
    await sender.send({ ...MESSAGE, to: 'outsider@elsewhere.net' });
    expect(inner.sent.map((m) => m.to)).toEqual(['person@example.org']);
    expect(logs.join('\n')).toContain('not on EMAIL_ALLOWLIST');
    expect(logs.join('\n')).not.toContain('outsider');
  });
});

describe('LogEmailSender', () => {
  it('writes the whole message to the log', async () => {
    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void logs.push(a.join(' ')));
    await new LogEmailSender().send(MESSAGE);
    expect(JSON.parse(logs[0]!)).toMatchObject({ to: MESSAGE.to, subject: 'Code', text: MESSAGE.text });
  });
});

describe('emailSenderFromEnv', () => {
  const http = { EMAIL_API_URL: 'https://mail.example/emails', EMAIL_API_KEY: 'k', EMAIL_FROM: 'f@example.org' };

  it('builds the sender EMAIL_SENDER names', () => {
    expect(emailSenderFromEnv({ EMAIL_SENDER: 'log' })).toBeInstanceOf(LogEmailSender);
    expect(emailSenderFromEnv({ EMAIL_SENDER: 'http', ...http })).toBeInstanceOf(HttpEmailSender);
    expect(
      emailSenderFromEnv({ EMAIL_SENDER: 'allowlist', EMAIL_ALLOWLIST: '@example.org', ...http }),
    ).toBeInstanceOf(AllowListEmailSender);
  });

  it('refuses a missing or incomplete configuration', () => {
    expect(() => emailSenderFromEnv({})).toThrow(EmailConfigError);
    expect(() => emailSenderFromEnv({ EMAIL_SENDER: 'smtp' })).toThrow(EmailConfigError);
    expect(() => emailSenderFromEnv({ EMAIL_SENDER: 'http', EMAIL_API_URL: 'u' })).toThrow(
      /EMAIL_API_KEY, EMAIL_FROM/,
    );
    expect(() => emailSenderFromEnv({ EMAIL_SENDER: 'allowlist', ...http })).toThrow(/EMAIL_ALLOWLIST/);
    // A placeholder left in wrangler.toml, and plain http off localhost.
    expect(() =>
      emailSenderFromEnv({ EMAIL_SENDER: 'http', ...http, EMAIL_API_URL: 'REPLACE_WITH_EMAIL_API_URL' }),
    ).toThrow(/not a URL/);
    expect(() =>
      emailSenderFromEnv({ EMAIL_SENDER: 'http', ...http, EMAIL_API_URL: 'http://mail.example/emails' }),
    ).toThrow(/https/);
    expect(
      emailSenderFromEnv({ EMAIL_SENDER: 'http', ...http, EMAIL_API_URL: 'http://localhost:9000/emails' }),
    ).toBeInstanceOf(HttpEmailSender);
  });
});
