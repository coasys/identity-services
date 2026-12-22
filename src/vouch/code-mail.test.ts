import { describe, expect, it } from 'vitest';
import { HttpEmailSender } from '../lib/email-sender';
import { codeMessage } from './code-mail';

describe('the code mail', () => {
  const mail = codeMessage('a@example.org', '042917');

  it('has the code in the subject, the text and the HTML', () => {
    expect(mail.subject).toContain('042917');
    expect(mail.text).toContain('042917');
    expect(mail.html).toContain('>042917<');
  });

  it('loads nothing and names no address', () => {
    expect(mail.html).not.toMatch(/<img|<script|<link|url\(|src=/i);
    expect(mail.html).not.toContain('a@example.org');
  });

  it('refuses a code that is not six digits', () => {
    expect(() => codeMessage('a@example.org', '<b>1</b>')).toThrow();
  });

  it.each(['json', 'mailgun'] as const)('sends both parts in the %s style', async (style) => {
    let body = '';
    const fetcher = (async (_url: unknown, init?: RequestInit) => {
      body = String(init?.body);
      return new Response(null, { status: 200 });
    }) as typeof fetch;
    await new HttpEmailSender('https://mail.example', 'k', 'id@example.org', fetcher, style).send(mail);
    const part = (name: string) =>
      style === 'json' ? (JSON.parse(body) as Record<string, string>)[name] : new URLSearchParams(body).get(name);
    expect(part('text')).toBe(mail.text);
    expect(part('html')).toBe(mail.html);
  });
});
