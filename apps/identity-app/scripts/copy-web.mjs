/**
 * Copies the development build of the identity site into `www/` and adds the app shell.
 * The site's own `dist/` is unchanged. Run after `COASYS_ENV=development` vite build.
 */
import { build } from 'esbuild';
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, cpSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.resolve(root, '../identity-site/dist');
const www = path.join(root, 'www');

rmSync(www, { recursive: true, force: true });
mkdirSync(www, { recursive: true });
cpSync(dist, www, { recursive: true });

await build({
  entryPoints: [path.join(root, 'src/appShell.ts')],
  bundle: true,
  format: 'esm',
  platform: 'browser',
  outfile: path.join(www, 'app-shell.js'),
  logLevel: 'silent',
});

/** CSP text from the site's `_headers`, for the page at `pathname`. */
function cspFor(headersText, pathname) {
  const rules = [];
  for (const line of headersText.split('\n')) {
    if (!line.trim()) continue;
    if (!line.startsWith(' ')) rules.push({ path: line.trim(), csp: '' });
    else if (line.includes('Content-Security-Policy:')) rules[rules.length - 1].csp = line.split(': ').slice(1).join(': ').trim();
  }
  const page = pathname.replace(/\/index\.html$/, '').replace(/\/$/, '') || '/';
  const rule = rules.find((r) => r.path === page || r.path === `${page}/` || r.path === pathname);
  if (!rule?.csp) return '';
  // `frame-ancestors` is ignored in a meta policy. Drop it so the rest still applies.
  return rule.csp
    .split('; ')
    .filter((part) => !part.startsWith('frame-ancestors '))
    .join('; ');
}

const headersText = readFileSync(path.join(www, '_headers'), 'utf8');

function filesUnder(dir) {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? filesUnder(full) : [full];
  });
}

for (const file of filesUnder(www).filter((f) => f.endsWith('.html'))) {
  const rel = path.relative(www, file).split(path.sep).join('/');
  const pathname = rel === 'index.html' ? '/' : `/${rel}`;
  let html = readFileSync(file, 'utf8');
  const csp = cspFor(headersText, pathname);
  if (csp) {
    const meta = `<meta http-equiv="Content-Security-Policy" content="${csp.replace(/"/g, '&quot;')}">`;
    html = html.replace('</head>', `    ${meta}\n  </head>`);
  }
  if (html.includes('<script type="module"')) {
    html = html.replace(
      '<script type="module"',
      '<script type="module" src="/app-shell.js"></script>\n    <script type="module"',
    );
  }
  writeFileSync(file, html);
}
