// Tests of scripts/copy-check.mjs: `pnpm copy:test` (node's test runner, no dependency).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { RULES, scanHtml, scanSite, scanSource } from './copy-check.mjs';

const phrases = (found) => found.map((f) => f.phrase.toLowerCase());

/** Each rule: a UI string that breaks it, and the word the finding names. */
const BAD = [
  ["paragraph('Go on when you are ready.')", 'go on', 'Continue'],
  ["button('Proceed', next)", 'proceed', 'Continue'],
  ["paragraph('Unlink this browser.')", 'unlink', 'remove'],
  ["paragraph('Pick a node to sign in to.')", 'node', 'host'],
  ["problem('Please try again.')", 'please', 'drop it'],
  ["problem('That code is invalid.')", 'invalid', 'say what is wrong'],
  ["quiet('Apps act as you here.')", 'act as you', 'sign in as you'],
  ["quiet('Every device counts as you.')", 'counts as you', 'your devices'],
  ["quiet('Your phrase will bring back your ID.')", 'bring back', 'restore'],
  ["paragraph('Write down the mnemonic.')", 'mnemonic', 'recovery phrase'],
  ["paragraph('Write down the seed phrase.')", 'seed phrase', 'recovery phrase'],
  ["paragraph('Rotate your master key.')", 'rotate', 'replace'],
  ["paragraph('Your 12 words are secret.')", '12 words', 'recovery phrase'],
  ["paragraph('It’s still on this device, but the live server doesn’t have it.')", 'live server', 'name no server'],
  ["paragraph('Done — now sign in.')", '—', 'full stop'],
];

for (const [code, phrase, fix] of BAD) {
  test(`flags ${phrase}`, () => {
    const found = scanSource('x.ts', `${code};\n`);
    assert.deepEqual(phrases(found), [phrase]);
    assert.equal(found[0].line, 1);
    assert.ok(found[0].message.includes('x.ts:1'));
    assert.ok(found[0].fix.includes(fix), found[0].fix);
  });
}

test('flags every way to name a server or the old "Coasys can’t find"', () => {
  for (const bad of [
    'No ID on the development server.',
    'Not on the staging server.',
    'Removed when the test server was cleaned.',
    'Not on the production server.',
    'Not on the prod server.',
    'Not on the dev server.',
    'Not on the live server.',
    'Coasys can’t find this ID.',
    'This ID isn’t on Coasys.',
  ])
    assert.equal(scanSource('x.ts', `paragraph(${JSON.stringify(bad)});`).length, 1, bad);
  assert.deepEqual(scanSource('x.ts', "paragraph('Can’t find this ID.');"), []);
});

test('every rule has a case above', () => {
  assert.equal(BAD.length, RULES.length);
});

test('flags a template literal and gives its line', () => {
  const found = scanSource('x.ts', 'const a = 1;\nconst text = `Open ${name}\nand please wait`;\n');
  assert.deepEqual(phrases(found), ['please']);
  assert.equal(found[0].line, 2);
});

test('flags a sentence outside a UI helper, but not one that is code', () => {
  assert.deepEqual(phrases(scanSource('x.ts', "const text = 'Your node is down.';")), ['node']);
  assert.deepEqual(scanSource('x.ts', "const css = 'translate(1px,2px) rotate(5deg)';"), []);
  assert.deepEqual(scanSource('x.ts', 'const css = `rotate(${angle}deg)`;'), []);
});

test('flags "12 words" as a noun after have or check', () => {
  for (const bad of ['Do you have your 12 words?', 'Check your 12 words are safe.']) {
    assert.deepEqual(phrases(scanSource('x.ts', `paragraph(${JSON.stringify(bad)});`)), ['12 words'], bad);
  }
});

test('allows "12 words" as a count or after an instruction', () => {
  for (const ok of ['Enter the 12 words from your paper.', '3 of 12 words', '`${n} of 12 words`', 'Type your 12 words once.']) {
    assert.deepEqual(scanSource('x.ts', `paragraph(${JSON.stringify(ok)});`), [], ok);
  }
});

test('flags a colon in a button label, and only there', () => {
  assert.deepEqual(phrases(scanSource('x.ts', "button('Step: next', go);")), [': ']);
  assert.deepEqual(phrases(scanSource('x.ts', "linkTo('Step: next', '/x');")), [': ']);
  assert.deepEqual(scanSource('x.ts', "paragraph('Step: next');"), []);
});

test('honours the ignore comment on the line or the line before', () => {
  assert.deepEqual(scanSource('x.ts', "paragraph('Please wait.'); // ui-copy-ignore\n"), []);
  assert.deepEqual(scanSource('x.ts', "// ui-copy-ignore\nparagraph('Please wait.');\n"), []);
  assert.equal(scanSource('x.ts', "// ui-copy-ignore\n\nparagraph('Please wait.');\n").length, 1);
  assert.equal(scanSource('x.ts', "const a = 1; // ui-copy-ignore\nparagraph('Please wait.');\n").length, 1);
});

test('ignores strings that are not UI', () => {
  const code = [
    "// Please do not rotate a node here — a comment",
    '/* invalid mnemonic */',
    "import { node } from '../look/parts';",
    "console.log('invalid node, please retry');",
    "document.querySelector('.node-list');",
    "const url = 'https://example.com/invalid/node';",
    "const id = 'node';",
    "el.className = 'invalid node';",
    "const key = 'rotate';",
    "type Op = 'incept' | 'rotate';",
    "const re = /please go on/i;",
    "fetch('/api/vouch/please');",
  ].join('\n');
  assert.deepEqual(scanSource('x.ts', code), []);
});

test('reads a template inside a UI call, a nested one, and stage.show/stage.wait', () => {
  const code = [
    'stage.show(`Open ${a ? `the node` : "b"}`);',
    'stage.wait("Please hold on");',
    'const css = `rotate(${(w * (i + 1)) / 12}deg)`;',
    'const re = /[\'"]please/; paragraph("Please wait.");',
  ].join('\n');
  assert.deepEqual(
    scanSource('x.ts', code).map((f) => [f.line, f.phrase.toLowerCase()]),
    [
      [1, 'node'],
      [2, 'please'],
      [4, 'please'],
    ],
  );
});

test('scans HTML text nodes and the attributes a person reads', () => {
  const html = [
    '<!doctype html>',
    '<title>Rotate your key</title>',
    '<p class="node">Please wait</p>',
    '<img alt="a mnemonic" src="/invalid/node.png">',
    '<button aria-label="Go on">x</button>',
  ].join('\n');
  const found = scanHtml('x.html', html);
  assert.deepEqual(
    found.map((f) => [f.line, f.phrase.toLowerCase()]),
    [
      [2, 'rotate'],
      [3, 'please'],
      [4, 'mnemonic'],
      [5, 'go on'],
    ],
  );
});

test('ignores HTML comments, scripts, styles and urls; honours the ignore comment', () => {
  const html = [
    '<!-- please rotate the node -->',
    '<script>const a = "please invalid";</script>',
    '<style>.node { content: "—"; }</style>',
    '<a href="/node/invalid">Home</a>',
    '<!-- ui-copy-ignore -->',
    '<p>Please wait</p>',
    '<p>Please wait</p> <!-- ui-copy-ignore -->',
  ].join('\n');
  assert.deepEqual(scanHtml('x.html', html), []);
});

test('the identity site itself has no forbidden phrase', () => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  assert.deepEqual(scanSite(root).map((f) => f.message), []);
});
