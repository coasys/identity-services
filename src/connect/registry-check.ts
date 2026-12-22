import type { ConnectApp } from './registry';

const APP_ID_RE = /^[a-z0-9][a-z0-9-]{1,62}$/;

/** An exact web origin: https, a host, an optional port, nothing else. */
function originProblem(origin: string): string | null {
  if (origin.includes('*')) return 'wildcard';
  if (!origin.startsWith('https://')) return 'not https';
  if (origin.endsWith('/')) return 'trailing slash';
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return 'not a URL';
  }
  return url.origin === origin ? null : 'not an exact origin (path, query or default port)';
}

/** One message per problem; an empty array means the registry is well formed. */
export function validateRegistry(apps: readonly ConnectApp[]): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();
  const origins = new Set<string>();
  apps.forEach((app, i) => {
    const at = `app ${i} (${app.appId})`;
    if (!APP_ID_RE.test(app.appId)) problems.push(`${at}: malformed appId`);
    if (ids.has(app.appId)) problems.push(`${at}: duplicate appId`);
    ids.add(app.appId);
    if (!app.name) problems.push(`${at}: name missing`);
    if (typeof app.firstParty !== 'boolean') problems.push(`${at}: firstParty must be a boolean`);
    if (app.origins.length === 0) problems.push(`${at}: origins must be non-empty`);
    for (const origin of app.origins) {
      const problem = originProblem(origin);
      if (problem) problems.push(`${at}: origin ${origin}: ${problem}`);
      if (origins.has(origin)) problems.push(`${at}: origin ${origin} belongs to another app`);
      origins.add(origin);
    }
  });
  return problems;
}
