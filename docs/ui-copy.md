# UI copy

How the words on the identity site (`apps/identity-site`) are written: every title, sentence, button, label and message a person reads. `pnpm copy:check` enforces the term list below; the rest is for the writer and the reviewer.

## Rules

1. **Tell the person what to do, not how the system works.** "Enter your recovery phrase" beats "The recovery phrase is verified against the key log".
2. **Buttons are verbs of 1 to 3 words.** "Continue", "Remove device", "Try again". No colon in a button label.
3. **Titles are 2 to 6 words.** They name the screen ("Your devices") or ask its one question ("Is this your phone?").
4. **One idea per sentence** in a description. Two ideas, two sentences.
5. **An error says what happened and what to do.** No blame ("you entered a wrong code"), and no "please", "sorry", "oops" or "invalid". Say what is wrong instead: "That code has expired. Ask for a new one."
6. **Say the consequence of a permanent action plainly**, next to the button: "This phone can't sign in again. You can't undo this."
7. **Everyday verbs.** "Use", "check", "choose", "save"; not "utilise", "verify", "select", "persist".
8. **Sentence case.** No full stop on titles, buttons or menu items. Sentences keep theirs.
9. **Contractions.** "can't", "didn't", "isn't", "you're".
10. **No "we" in errors.** The error is about what the person sees, not about us.
11. **No internals in UI strings:** store, key log, offer, claim, node, executor, vouch.
12. **No colon chains** ("Step: Next: Go"), **no em dashes** (use a full stop), **no "X, not Y" slogans**, **no puffery** ("simply", "seamlessly", "powerful"), **no capitals for emphasis**.

## Terms

| Use                                                                                                                                                                              | Never                                                         |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| **Recovery phrase.** "12 words" only in an instruction ("Enter the 12 words from your paper") and in the word counter ("3 of 12 words").                                         | "12 words" as a noun ("your 12 words"), mnemonic, seed phrase |
| **Master key.** "Replace master key", "Master key replaced".                                                                                                                     | rotate, rotated                                               |
| **ID**, the product noun on this site.                                                                                                                                           | identity (as the thing the person owns)                       |
| **Continue**                                                                                                                                                                     | "Go on", "Proceed"                                            |
| **Restore**                                                                                                                                                                      | "bring back", "brings back"                                   |
| **Remove** a device (from your devices, on a device that holds the master key). **Remove from this browser** when only this browser's copy goes and the device stays on the list | delete, unlink                                                |
| **Lock it out** for a lost or stolen device                                                                                                                                      | cut off, revoke                                               |
| **Host**                                                                                                                                                                         | node                                                          |
| **Do everything in your name** / **Sign in as you**                                                                                                                              | "act as you", "counts as you"                                 |
| **Your devices**                                                                                                                                                                 | "counts as you", "your keys"                                  |
| **No universe, no "the server".** The UI never names where an ID is kept ("Can’t find this ID", "No ID uses this recovery phrase"); one text on every build | "development server", "staging server", "production server", "live server", "test server", "Coasys can’t find", "isn’t on Coasys" |

## Before and after

From the copy pass of commit `1e688a0` and the one before it, in this repository's history.

| Before                                                                  | After                                                                         |
| ----------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Go to the start                                                         | Go to the home page                                                           |
| Could not sign in                                                       | Couldn’t sign in                                                              |
| This browser could not keep its key.                                    | This browser couldn’t save your ID.                                           |
| Your list of devices did not reach it yet.                              | Your list of devices hasn’t reached it yet.                                   |
| Pick the host to sign in at.                                            | Choose a host to sign in to.                                                  |
| Tap the right word for each number.                                     | Choose the right word for each number.                                        |
| Show the words again                                                    | Show the phrase again                                                         |
| Type my 12 words                                                        | Enter recovery phrase                                                         |
| Your 12 words cannot open this list yet. Type them once to change that. | Your recovery phrase can’t open this list yet. Enter it once to fix that.     |
| If this browser is cleared, restore your ID with your 12 words.         | If this browser’s data is cleared, restore your ID with your recovery phrase. |
| Your key was changed with your 12 words on another device.              | Your master key was replaced with your recovery phrase on another device.     |
| Your list of devices is not saved yet. That happens on your next visit. | Your list of devices isn’t saved yet. It’s saved on your next visit.          |
| This browser needs no link.                                             | This browser is already set up.                                               |
| Your phone must show the same one.                                      | Check that your phone shows the same ID.                                      |
| phone, counts as you                                                    | phone, one of your devices                                                    |

## The check

```sh
pnpm copy:check   # scans apps/identity-site, exits 1 on a forbidden phrase
pnpm copy:test    # the check's own tests
```

CI runs both after lint. A finding looks like `apps/identity-site/src/screens/me.ts:115: "12 words" -> recovery phrase`. The forbidden phrases, matched as whole words and without regard to case:

| Phrase                                              | Write instead                                 |
| --------------------------------------------------- | --------------------------------------------- |
| Go on                                               | Continue                                      |
| proceed                                             | Continue                                      |
| unlink, unlinked                                    | remove                                        |
| node, nodes                                         | host                                          |
| please                                              | (drop it)                                     |
| invalid                                             | say what is wrong                             |
| act as you, acts as you                             | do everything in your name, or sign in as you |
| counts as you, count as you                         | your devices                                  |
| bring back, brings back                             | restore                                       |
| 12 words (as a noun)                                | recovery phrase                               |
| mnemonic, seed phrase                               | recovery phrase                               |
| rotate, rotated, rotates                            | replace                                       |
| — (em dash)                                         | a full stop                                   |
| `: ` in the label of `button(...)` or `linkTo(...)` | a verb of 1 to 3 words                        |

"12 words" passes after an instruction verb ("Enter the 12 words", "Write the 12 words") and in "N of 12 words".

### What it reads, so that it rarely cries wolf

It reads **user-visible strings only**:

- In `apps/identity-site/src/**/*.ts` (not `*.test.ts`, `*.d.ts`, `tests/` or `e2e/`), parsed with the TypeScript compiler API (so comments, regular expressions, import specifiers, property names and type literals are never strings to it): a string or template literal (its text parts, `${}` left out) is read when it is an argument of a UI helper (`button`, `linkTo`, `paragraph`, `quiet`, `why`, `caution`, `status`, `problem`, `node`, `field`, `step`, `unseen` and the like, listed in `scripts/copy-check.mjs`), or when it reads as a sentence: two or more words, starting with a capital letter or digit, made of letters and ordinary punctuation. Comments, imports, regular expressions, urls, paths, selectors, class names, ids, CSS values (`rotate(5deg)`), lower-case identifiers and the arguments of `console.*`, `querySelector`, `fetch`, `addEventListener` and similar calls are not read.
- In `apps/identity-site/**/*.html` (not `node_modules`, `dist*`): text nodes, and the `title`, `alt`, `aria-label`, `placeholder` and meta `content` attributes. Comments, `<script>` and `<style>` are not read.

When a string must keep a forbidden phrase (a quoted error from another system, say), put `// ui-copy-ignore` on its line or alone on the line before it (`<!-- ui-copy-ignore -->` in HTML). Use it rarely; reword instead.

The check cannot judge most of the rules above. **Colon chains, tone, sentence length, title length, contractions and "X, not Y" slogans are left to review.** The one colon rule it can test, a colon in a button label, is checked.
