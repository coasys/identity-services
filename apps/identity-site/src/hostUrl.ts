/**
 * The address a person's text names, as the origin the executor is dialed at: `https://host[:port]`.
 * A bare `host:port` is https; `wss:` is `https:`; plain `http:` and `ws:` are for this machine only,
 * because the statement and the executor's code travel in the clear on them.
 */
export function hostUrl(text: string): string {
  const typed = text.trim();
  if (!typed) throw new Error('Enter the address of a host.');
  const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(typed) ? typed : `https://${typed}`);
  const secure = url.protocol === 'https:' || url.protocol === 'wss:';
  const plain = url.protocol === 'http:' || url.protocol === 'ws:';
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.hostname.endsWith('.localhost');
  if (!secure && !(plain && loopback)) throw new Error('Enter a secure host address.');
  return `${secure ? 'https:' : 'http:'}//${url.host}`;
}

/**
 * Whether an address (with or without a scheme) can only be reached on a private network: this machine, an RFC 1918
 * range (10.x, 172.16-31.x, 192.168.x), a `.local` name, or Tailscale (100.64.0.0/10, `*.ts.net`). Guidance only: it
 * never blocks anything.
 */
export function isPrivateAddress(address: string): boolean {
  let name: string;
  try {
    name = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(address) ? address : `https://${address}`).hostname.toLowerCase();
  } catch {
    return false;
  }
  name = name.replace(/\.$/, '');
  if (name === 'localhost' || name === '[::1]' || name === '::1') return true;
  if (['.localhost', '.local', '.ts.net'].some((end) => name.endsWith(end))) return true;
  const parts = name.split('.');
  if (parts.length !== 4 || !parts.every((part) => /^\d{1,3}$/.test(part))) return false;
  const [a, b] = parts.map(Number);
  if ([a, b].some((n) => n > 255) || parts.some((part) => Number(part) > 255)) return false;
  return (
    a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127)
  );
}
