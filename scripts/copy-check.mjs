#!/usr/bin/env node
/**
 * The UI copy check of the identity site (docs/ui-copy.md).
 *
 *   pnpm copy:check          scan apps/identity-site and exit 1 with file:line, the phrase and the right word
 *
 * It reads the user-visible strings only: literals of apps/identity-site/src/**\/*.ts that go to a UI helper
 * (`button('...')`, `paragraph('...')`, `node('p', '...')`) or read as a sentence, and the text, `title`, `alt`,
 * `aria-label` and `placeholder` of apps/identity-site/**\/*.html. Comments, imports, tests and everything
 * that does not read as prose (urls, class names, ids, selectors, css) are not read. A string that must keep
 * a forbidden phrase carries `// ui-copy-ignore` on its line or the line before (`<!-- ui-copy-ignore -->` in HTML).
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// The root workspace has TypeScript 7, which has no JavaScript API; the site pins one that has.
const ts = createRequire(new URL('../apps/identity-site/package.json', import.meta.url))('typescript');

/** Phrases that must not reach a screen. `fix` is what to write instead. */
export const RULES = [
  { name: 'Go on', re: /\bgo on\b/i, fix: 'Continue' },
  { name: 'proceed', re: /\bproceed(?:s|ed|ing)?\b/i, fix: 'Continue' },
  { name: 'unlink', re: /\bunlink(?:s|ed|ing)?\b/i, fix: 'remove' },
  { name: 'node', re: /\bnodes?\b/i, fix: 'host' },
  { name: 'please', re: /\bplease\b/i, fix: 'drop it' },
  { name: 'invalid', re: /\binvalid\b/i, fix: 'say what is wrong' },
  { name: 'act as you', re: /\b(?:acts?|acting) as you\b/i, fix: 'do everything in your name, or sign in as you' },
  { name: 'counts as you', re: /\bcounts? as you\b/i, fix: 'your devices' },
  { name: 'bring back', re: /\b(?:brings?|bringing) back\b/i, fix: 'restore' },
  { name: 'mnemonic', re: /\bmnemonic\b/i, fix: 'recovery phrase' },
  { name: 'seed phrase', re: /\bseed phrase\b/i, fix: 'recovery phrase' },
  { name: 'rotate', re: /\brotat(?:e|es|ed|ing)\b/i, fix: 'replace' },
  { name: '12 words', re: /\b12 words\b/i, fix: 'recovery phrase', allow: 'instruction' },
  {
    name: 'a named server',
    re: /\b(?:development|dev|staging|production|prod|live|test) server\b|\bCoasys can[’']t find\b|\bisn[’']t on Coasys\b/i,
    fix: 'name no server: "Can’t find this ID", "No ID uses this recovery phrase"',
  },
  { name: '— (em dash)', re: /—/, fix: 'a full stop' },
];

/** "12 words" is allowed as a count ("3 of 12 words") and after an instruction verb ("Enter the 12 words"). */
const WORDS_OK = [
  /\bof 12 words\b/i,
  /\b(?:enter|type|write|give|read|copy|paste|spell|find)\s+(?:in\s+)?(?:the |your |all |these )?12 words\b/i,
  /\b12 words (?:in order|from your paper|one by one)\b/i,
];

/** Calls whose string arguments the person reads. */
const UI_CALLS = new Set([
  'button', 'linkTo', 'paragraph', 'quiet', 'why', 'caution', 'status', 'problem', 'bold', 'node', 'filled',
  'field', 'form', 'step', 'more', 'appCard', 'items', 'choices', 'unseen', 'textContent', 'setAttribute',
  'beside', 'actions', 'show', 'wait', 'say', 'title',
]);
/** Calls whose string arguments never reach a screen. */
const QUIET_CALLS = new Set([
  'log', 'warn', 'info', 'debug', 'error', 'querySelector', 'querySelectorAll', 'getElementById', 'import', 'require',
  'describe', 'it', 'test', 'expect', 'toBe', 'toEqual', 'toContain', 'toThrow', 'URL', 'fetch', 'addEventListener',
  'matchMedia', 'getItem', 'setItem', 'removeItem', 'has', 'get', 'set', 'delete', 'startsWith', 'endsWith', 'includes',
  'replace', 'replaceAll', 'split', 'join', 'padStart', 'padEnd', 'RegExp', 'Symbol', 'animate', 'resolve',
  'postMessage', 'open', 'sign', 'digest', 'importKey', 'generateKey', 'encode', 'atob', 'btoa', 'assert',
]);
/** Calls that make a button: a label there must not chain with a colon. */
const BUTTON_CALLS = new Set(['button', 'linkTo']);

/** Does this text read as a sentence a person sees: two or more words of plain letters and punctuation? */
const reads = (text) => /^[A-Z0-9_][A-Za-z0-9_\s,.'’!?:;()\-—/&%"“”]*$/.test(text) && /\S\s+\S/.test(text) && /[A-Za-z]{2}/.test(text);

/** Is this literal one the person reads? `calls` are the names of the calls it sits in, innermost last. */
function isUi(text, calls) {
  if (!text.trim()) return false;
  // CSS and code: `rotate(5deg)`, `translate(1px,2px)`, `fn(a)`; a sentence has a space before its bracket.
  if (/\w\([^)\s]*\)/.test(text)) return false;
  if (calls.some((c) => UI_CALLS.has(c))) return true;
  if (calls.some((c) => QUIET_CALLS.has(c))) return false;
  if (/^(?:https?:|\/|\.|#|data:)/.test(text)) return false;
  return reads(text);
}

/** The name a call goes by: `button` in `button(...)`, `show` in `stage.show(...)`, `URL` in `new URL(...)`. */
function calleeName(call) {
  const e = call.expression;
  if (ts.isIdentifier(e)) return e.text;
  if (ts.isPropertyAccessExpression(e)) return e.name.text;
  return e.kind === ts.SyntaxKind.ImportKeyword ? 'import' : '';
}

/** Lines a `ui-copy-ignore` comment covers: its own, and the next when the comment stands alone. */
function ignoredLines(source) {
  const ignored = new Set();
  source.split('\n').forEach((text, i) => {
    if (!/(?:\/\/|\/\*).*ui-copy-ignore/.test(text)) return;
    ignored.add(i + 1);
    if (/^\s*(?:\/\/|\/\*)/.test(text)) ignored.add(i + 2);
  });
  return ignored;
}

function check(text) {
  const found = [];
  for (const rule of RULES) {
    const m = rule.re.exec(text);
    if (!m) continue;
    if (rule.allow === 'instruction' && WORDS_OK.some((ok) => ok.test(text))) continue;
    found.push({ phrase: m[0], rule });
  }
  return found;
}

const finding = (file, line, phrase, rule) => ({
  file,
  line,
  phrase,
  fix: rule.fix,
  message: `${file}:${line}: "${phrase}" -> ${rule.fix}`,
});

/** Findings of one TypeScript file: the string and template literals the person reads. */
export function scanSource(file, source) {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const ignored = ignoredLines(source);
  const out = [];

  function literal(node, text) {
    // Not prose: module specifiers, property names, type literals (`'a' | 'b'`).
    const p = node.parent;
    if (ts.isImportDeclaration(p) || ts.isExportDeclaration(p) || ts.isExternalModuleReference(p)) return;
    if (ts.isLiteralTypeNode(p) || ts.isImportTypeNode(p) || ts.isModuleDeclaration(p)) return;
    if ((ts.isPropertyAssignment(p) || ts.isPropertyDeclaration(p) || ts.isEnumMember(p)) && p.name === node) return;
    const calls = [];
    for (let n = node; n.parent; n = n.parent) {
      const up = n.parent;
      if ((ts.isCallExpression(up) || ts.isNewExpression(up)) && up.expression !== n) calls.unshift(calleeName(up));
    }
    if (!isUi(text, calls)) return;
    const line = tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1;
    if (ignored.has(line)) return;
    for (const { phrase, rule } of check(text)) out.push(finding(file, line, phrase, rule));
    if (BUTTON_CALLS.has(calls[calls.length - 1]) && p.arguments?.[0] === node && /:\s/.test(text)) {
      out.push({
        file,
        line,
        phrase: ': ',
        fix: 'a plain verb of one to three words',
        message: `${file}:${line}: ": " in a button label -> a plain verb of one to three words`,
      });
    }
  }

  (function walk(node) {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) literal(node, node.text);
    else if (ts.isTemplateExpression(node)) {
      // The text parts, with `_` where a `${}` sits; the `${}` expressions are walked on their own below.
      literal(node, node.head.text + node.templateSpans.map((s) => `_${s.literal.text}`).join(''));
    }
    ts.forEachChild(node, walk);
  })(tree);
  return out.sort((a, b) => a.line - b.line);
}

/** Findings of one HTML file: text nodes and the attributes a person reads. */
export function scanHtml(file, source) {
  const out = [];
  const lineAt = (index) => source.slice(0, index).split('\n').length;
  const ignoredLines = new Set();
  for (const m of source.matchAll(/<!--([\s\S]*?)-->/g)) {
    if (!m[1].includes('ui-copy-ignore')) continue;
    const first = lineAt(m.index);
    const last = lineAt(m.index + m[0].length - 1);
    ignoredLines.add(first);
    ignoredLines.add(last + 1);
    // A comment on its own line covers the next line; one after text covers its own.
    ignoredLines.add(last);
  }
  const report = (text, index) => {
    const base = lineAt(index);
    for (const { phrase, rule } of check(text)) {
      const line = base + (text.slice(0, text.search(/\S/)).match(/\n/g)?.length ?? 0);
      if (ignoredLines.has(line)) continue;
      out.push(finding(file, line, phrase, rule));
    }
  };
  const blank = (m) => m.replace(/[^\n]/g, ' ');
  const clean = source
    .replace(/<!--[\s\S]*?-->/g, blank)
    .replace(/<script\b[\s\S]*?<\/script>/gi, blank)
    .replace(/<style\b[\s\S]*?<\/style>/gi, blank);
  for (const m of clean.matchAll(/<[a-zA-Z][^>]*>/g)) {
    for (const a of m[0].matchAll(/\s(?:title|alt|aria-label|placeholder|content)\s*=\s*"([^"]*)"/g)) {
      if (/\scontent=/.test(a[0]) && !/\b(?:name|property)="(?:description|og:[a-z:]*|twitter:[a-z:]*)"/.test(m[0])) continue;
      report(a[1], m.index + a.index);
    }
  }
  for (const m of clean.matchAll(/>([^<]+)</g)) report(m[1], m.index + 1);
  return out.sort((a, b) => a.line - b.line);
}

const SKIP_DIRS = new Set(['node_modules', 'e2e', 'tests', 'scripts', '.git']);

function walk(dir, visit) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (SKIP_DIRS.has(name) || name.startsWith('dist')) continue;
      walk(path, visit);
    } else visit(path);
  }
}

/** Scan the identity site under `root` (the repository root). */
export function scanSite(root) {
  const site = join(root, 'apps/identity-site');
  const out = [];
  walk(site, (path) => {
    const rel = relative(root, path);
    if (path.endsWith('.html')) out.push(...scanHtml(rel, readFileSync(path, 'utf8')));
    else if (path.endsWith('.ts') && !path.endsWith('.test.ts') && !path.endsWith('.d.ts') && rel.startsWith('apps/identity-site/src/'))
      out.push(...scanSource(rel, readFileSync(path, 'utf8')));
  });
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const found = scanSite(root);
  for (const f of found) console.error(f.message);
  if (found.length) {
    console.error(`\n${found.length} forbidden phrase(s) in UI strings. See docs/ui-copy.md. A string that must keep one carries "// ui-copy-ignore".`);
    process.exit(1);
  }
  console.log('copy:check: no forbidden phrase in the UI strings.');
}
