/**
 * The canonical form of an address: the key under which one mailbox counts as one, whatever alias
 * was typed. It is only ever hashed (`emailHmac`), never mailed to: the code goes to the address
 * as the person typed it.
 *
 * The rule merges two addresses only when the provider itself delivers both to one mailbox and
 * lets nobody else own the other. Anywhere else a `+` or a dot can belong to a different person,
 * and merging would lock that person out, so every domain not listed here is only lowercased.
 * docs/canonical-email.md ("One identity per address") states what this does not catch.
 */

/**
 * Consumer domains where `name+tag` always reaches `name`. Only domains whose mailboxes are all
 * the provider's own: a company domain hosted by the same provider may turn this off, so it is not
 * covered. (iCloud, Outlook.com, Proton Mail, Fastmail: https://en.wikipedia.org/wiki/Email_address#Sub-addressing)
 */
const PLUS_TAG_DOMAINS: ReadonlySet<string> = new Set([
  'outlook.com',
  'hotmail.com',
  'live.com',
  'msn.com',
  'icloud.com',
  'me.com',
  'mac.com',
  'proton.me',
  'protonmail.com',
  'pm.me',
  'protonmail.ch',
  'fastmail.com',
  'fastmail.fm',
]);

/** Gmail also ignores dots (https://support.google.com/mail/answer/7436150); googlemail.com is the same mailbox. */
const GMAIL_DOMAINS: ReadonlySet<string> = new Set(['gmail.com', 'googlemail.com']);

/** Proton treats `.`, `_` and `-` in a username as transparent, and no other account can take a variant
 * (https://proton.me/support/change-username). Its four domains stay apart (docs/canonical-email.md). */
const PROTON_DOMAINS: ReadonlySet<string> = new Set(['proton.me', 'protonmail.com', 'pm.me', 'protonmail.ch']);

export function canonicalEmail(email: string): string {
  const address = email.trim().toLowerCase();
  const at = address.lastIndexOf('@');
  if (at < 1) return address;
  const local = address.slice(0, at);
  const domain = address.slice(at + 1);

  const gmail = GMAIL_DOMAINS.has(domain);
  if (!gmail && !PLUS_TAG_DOMAINS.has(domain)) return address;

  const plus = local.indexOf('+');
  let mailbox = plus < 0 ? local : local.slice(0, plus);
  if (gmail) mailbox = mailbox.replaceAll('.', '');
  if (PROTON_DOMAINS.has(domain)) mailbox = mailbox.replace(/[._-]/g, '');
  // `+tag@…` names no mailbox: keep it apart from every other address.
  if (mailbox === '') return address;
  return `${mailbox}@${gmail ? 'gmail.com' : domain}`;
}
