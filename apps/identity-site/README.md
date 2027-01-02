# identity-site

The static site behind the Coasys identity domain. It serves these routes:

- `/connect`: the Connect page. An app opens it as a top-level popup (`window.opener`); the person agrees, the master key signs a web login, and the page answers the app with a one-time code. It is never framed. While it asks a new host how it takes people (`host.info`, up to 8 seconds) it shows "Checking the host…".
- `/create`: makes a new identity: checks the email, shows the 12 words once, checks the person's paper, publishes the key log and seals the master key in this browser. **Phone only** (below).
- `/email`: the email check for the Coasys app on this device, which cannot show the captcha. It holds no key and opens no vault.
- `/email/done`: the address that a phone hands to the Coasys app with the answer of `/email`. The page itself shows only when no app took it.
- `/restore`: puts an existing identity's master key in this browser with its recovery phrase. A lost phone is locked out on the way. `#change` changes the key on a phone that is still there; `#list` only opens the list of devices. **Phone only.** The phrase goes into twelve numbered fields with words of the BIP-39 list to tap (`src/wordFields.ts`; the list is asked from the core, `src/wordList.ts`). **The page never acts for the person:** a field holds what they typed, tapped or pasted, and no word is completed for them. A tapped word fills its field and the focus stays there. The focus moves only on the key for next or a space, and to the field that a failed send names; never because a word or all twelve are in, so the keyboard stays open (the twelfth word is read out, without the focus). A paste of the phrase into any field fills all twelve, and the focus stays where it was. On the last field, done sends twelve list words and does nothing else. A try that does not work says why, with a short code that holds nothing secret (`src/restoreProblem.ts`); the words stay in the fields until the person leaves, the time limit ends or the restore is done.
- `/link`: on a computer, gives this browser a key of its own for the person's identity, with a QR code ("Use your ID in this browser"). It needs the person's phone, and no app on the computer.
- `/d`: on the phone, scans that code, or the code of a Coasys app on a computer, and approves the link. The code's own address. It also takes the QR code of an `/invite` link of this site (`ownInvite`) and goes to that page.
- `/me`: a person's own page: what counts as them, by name, with Remove; "Add a host", which takes an address or an invite link to `/invite`; their key log; saving the log. A linked browser has the same page and only reads.
- `/invite#host=<host origin>&secret=<secret>`: an operator's invite link to a host. Both are in the fragment, which the page reads and then removes from the address (`history.replaceState`) before anything else. A phone with the master key first finishes an open key change (`resumeChange`), follows a removal of the ID in another tab (`followRemoval`: "This ID was removed"), and looks in the person's host list: a host in it gets "This host is already one of your devices." and "Add it again", for a host that lost the person (with the same step for a new host). A host not in it that refuses the join with `already-a-tenant` (a join still pending, or a removal it has not seen yet) gets "This host still has an earlier entry for you. Try again in a few minutes." and "Try again". Otherwise it shows the step for a new host (`Screen.newHost`: the whole address, "It becomes one of your devices", the tick; an address that works only on a private network says so), then joins the host with the secret. A phone with no ID is sent to create one. Any other browser (none, or a linked one) cannot add a host: it shows a QR code of the whole link for the phone. Both of these screens say "Have an ID already? Open the link in the browser that holds it.", since a camera app opens the link in the phone's default browser. A reload loses the link (it must): the page then says "Open the invite link again, or ask the host's operator for a new one." The refusal code of a `host.join` error (the text before the first `:`) is read by `refusalCode` in `src/session.ts`. No text of the link is shown but the address. The host's refusals are shown in words (`JOIN_REFUSED` in `src/session.ts`). Headers: route type `join` in `headers.ts` (wasm, `no-referrer`, `no-store`, any `https:`/`wss:` host), one rule per spelling.
- `/o`: hands an offer link to the `coasys://link` handler of the Coasys app. It does nothing else.
- `/`: for a visitor, what Coasys ID is. A person whose identity this browser holds a key of (the sealed master key, or a linked browser's own) goes on to `/me`.
- `/how-it-works`: the longer explanation, with a chain the visitor can break.

## Phone and computer

Identities are made on a phone. A computer creates and restores nothing:

- **A computer** (`/create`, `/restore`) shows "Do this on your phone" with a QR code of the page's address (no query or fragment) and the address in words. Under it, "Use my ID here" goes to `/link`.
- **A phone** sees the pages as built.
- **`/connect`** in a browser with no key gives it one first, in the same window: a phone creates an identity or brings one back, a browser on a computer is linked ("An app sent the person here", below).

The check is guidance only (`src/device.ts`, `looksLikePhone`): the browser's own mobile flag, else the user agent, else a touch Mac (an iPad), else a coarse pointer that cannot hover. It is not a security rule: a person can still reach the pages from a computer by changing what the browser reports, and nothing here relies on that being impossible. The QR code is drawn here (`src/qr.ts`, `qrcode-generator`, an SVG as a `data:` image).

**Development switch.** The `development` and `e2e` builds show create and restore on any device: open any page with `?coasys-any-device=1` (kept in `localStorage`; `?coasys-any-device=0` clears it). The `production` and `staging` builds do not contain the switch: its code and its name are removed at build time (`__DEV_SWITCH__` in `vite.config.ts`), and `tests/build.test.ts` checks that the name is in no file of those two builds and is in the other two.

The site has no backend. It talks to the identity store, the identity services (the email check) and the executor, all over HTTP or WebSocket from the browser.

## The app and the browser on one phone

The person's ID is in the Coasys ID app, and an app's page in the phone's browser wants a sign-in. The browser gets a key of its own, as a computer does; no key passes between the two.

1. The browser shows "Open the Coasys ID app" in place of the QR code: `<appScheme>://d?here=1#coasys:device:1:…`, the link of the QR code. `appScheme` is in `config/<env>.json` and is the id of the app. Without it, on a computer, and inside the app there is no such button (`phoneApp` in `src/appLink.ts`).
2. The app asks "Sign in with your browser?", with the site's name and the warning. After the yes it sends the offer and shows the ID.
3. The person goes back to the browser, which asks "Is this your ID?", then shows the code.
4. The person types the code in the app, which adds the key, and goes back to the browser. It goes on by itself.

A host that does not know the person takes the same way, with `<appScheme>://invite?here=1#host=…` and no code. A phone's browser with no ID that opens a computer's code or an invite link has the button too, without `here`; so does a linked browser that opens an invite link, because it cannot add a host. **An invite with a secret has no button:** another app could take the secret and use the invite. The page says so, and has the QR code, with the secret in it, for the app to scan from another screen; a browser with no ID can also go on by itself. What may go through the scheme is a list (`publicPart` in `src/appLink.ts`): a browser's code, or `host` alone.

**Why a scheme.** iOS keeps a link to the page's own domain in the browser, so a universal link does not open the app from here. A second domain would, but it needs a host, a certificate and the Apple Team ID. Universal links are for a mail or another app.

**What another app can do that registers the same scheme.** It can take the link. In it are the browser's public keys, a nonce, a commitment and an end time; for a host, its address.

| It tries to | What stops it |
| --- | --- |
| sign in as the person | It has no key: the browser's private key stays there and cannot be exported, the master key is in the app |
| link the browser to an ID of its own | "Is this your ID?" shows another ID than the person's app |
| open the real app with a link of its own (any web page can do that, too) | The person typed no code yet: the code belongs to the link, and the person's browser shows none for a link that is not its own |

**The code** protects the same as between two devices: it ties the identity, the offer and the key of this very browser together, and only the browser that made the link can show it. A page that shows the person a code of its own remains the limit, as with a QR code. So the app says on which page the code is.

**Limits.** A page cannot ask whether an app is there: 2.5 s after the press, with the page still in front, it says "Nothing opened?". The QR code and "Back" (create, restore) are on the same screen. iOS has no way for the app to send the person back; the app says where to tap. Both systems stop a page that is not in front, so both sides make a failed call to the store again.

## The visitor pages and the look

`index.html` and `how-it-works/index.html` hold all their text, so they can be read without a script. `/` asks the browser for a key first and stays blank until it knows (`src/holder.ts`, `data-who` in `src/site/home.css`); without a script, or after 2 s, the visitor's page shows.

`/` is one thing that the visitor operates (`src/site/you.ts`): devices hang from you, a cut one falls, the recovery phrase restores the ID. Each act is a line of a **practice list** (`src/site/practice.ts`), signed for real with a key that is made in the page and gone with it. The practice list is no key log: it has its own format, says so on the page and in the file it saves, and touches no vault, store or storage. `/how-it-works` has a list the visitor can break (`src/site/chain.ts`). A visitor who touches nothing sees short demonstrations, once (`src/site/show.ts`).

**Colours of these two pages** (`src/site/site.css`): mint is you. Each key has a hue, on its device and as a line inside you: orange is the phone, cyan the laptop, pale blue the server. Grey no longer counts or is not there yet. Coral is loss. Paper is what the person keeps. `/` has at most 90 words, without the footer. "Coasys hosts it" always stands with "Beta", and Holochain with "Later" and "Not built yet".

Every claim on these pages is checked against what is built. Three limits must stay in the text until they change: today's store can be offline or hold back the newest line; an identity cannot be brought back from a saved key log; apps on a locked-out device can take several minutes to sign out.

`src/look/` is for every page:

| File                   | What it is                                                                                                                                                                |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tokens.css`           | Colours (dark and light, by the device's setting), the typeface and the shapes, with the colours of the key log and the paper.                                            |
| `base.css`             | Type, the header with the logo, `btn`, `txt`, `pill` and `strand` (the key log).                                                                                          |
| `flow.css`             | The screens: fields, lists, choices, the QR code, the two columns of `/me`.                                                                                               |
| `parts.ts`             | Makes every element of a screen, and `Stage`, which shows one screen at a time: title, focus, page title.                                                                 |
| `logo.ts`, `head.html` | The logo and the shared `<head>`; `sharedParts` in `site-build.ts` puts them in each page's HTML (`<!-- site:head -->`, `<!-- site:logo -->`, `<!-- site:logo-link -->`). |
| `strand.ts`            | Draws a key log from an `<ol class="strand">`; `ring` draws one ring.                                                                                                     |
| `fonts/`               | Bricolage Grotesque (latin, variable) with its licence, the SIL Open Font License 1.1. The build ships the licence, and the footer links to it.                           |

**A new screen** is a call of `stage.show(title, ...parts)` with the parts of `parts.ts`; a new page imports `tokens.css`, `base.css` and `flow.css` in that order. One main button on a screen. In `e2e/`, `shot(page, name)` checks each screen from 320 px up, in both schemes, and with `SHOTS=<folder>` takes its pictures.

**One palette** for every page (`tokens.css`): deep mint on navy, dark and light by the device's setting. Mint is you and what counts as you, coral is loss and danger, and orange is never either: it is the phone of the visitor pages. `--accent` is a fill with dark text on it. Text, thin lines and outlines take `--accent-ink`, which is darker on a light page.

**Text:** a screen says what the person needs for its one step, and what can go wrong. No reasons nobody asked for, no invented people, no sayings.

The share image is a picture of the first screen (1200x630). Take it again when that screen changes.

## Keys

1. **A device key lives in an executor or in a linked browser.** An executor is the desktop app, the phone app or a host. A linked browser has a key of its own on this origin (`src/browserKey.ts`): a WebCrypto key that cannot be exported. The page with the master key has one too, only to read the private record (below). An app's page never gets one.
2. **The master key lives on the person's own devices:** the desktop app, the phone app and this site. Whether a copy may be held anywhere else is a product decision that may change, so no code or text here rules it out. Here it is sealed in the browser (`src/masterVault.ts`) as the derived `{index, secret}` only, never the 16-byte entropy. The words are shown once, at creation; a restore asks for them again. It signs key-log events and web sign-ins.

## A browser on a computer (`/link`, `/d`)

A browser without the master key gets a key of its own from the phone that holds it:

1. `/link` on the computer makes a key and shows its device link as a QR code, good for 5 minutes.
2. `/d` on the phone warns that this signs in another browser, scans the code with the camera and sends an offer that only that key can take. The phone's own camera app opens the same page with the link in the fragment; the page takes it out of the address, shows the same warning and waits for the person's yes. A phone with no identity creates one or brings one back first, on this page.
3. The computer shows which identity it would join. After the person's yes it claims the offer and shows a match code. This yes is a step of its own on purpose: without it, somebody else's phone that scans the code could join this browser to an identity that is not the person's, with no act of the person at the computer.
4. The person types that code on the phone: one try, within 3 minutes. The master key then signs the `add`. A wrong code, a late one or Cancel deletes the offer.
5. The browser replays the key log, finds its key there and saves it.

The QR code commits to a value that only the claim reveals, and the match code covers it, so nobody who swaps the QR code can search for an offer that gives the same code (`src/linkCode.ts`). The code also says who shows it, a browser or an app. The phone's page reads that first and asks the question for that kind; the core opens nothing for the other kind (`NotASignIn`, `NotAnApp`). The computer's page refuses the offer of an app's key (`NotASignInOffer`).

From then on `/connect` in that browser signs web sign-ins with that key. It ends when the phone removes it (`/me`, a `revoke` in the key log) or when the person unlinks it there. The key only signs in on web pages: it is marked as a browser's in the key log, and a host takes no app sign-in from it.

**Hosts.** A linked browser signs in only to a host that already knows the person, because a new host needs an `add` by the master key. For another host the window of `/connect` shows the QR code of that host's `/invite` link and waits (`Screen.addOnPhone`, `phone` in `frame.ts`): the phone scans it on `/d`, asks the person about the host on `/invite` and adds it, the key log gets the host's key (`keyWatch.ts` looks every 2 seconds), and the window goes on with the same request. The host may still finish the join then, so for 30 seconds "not known" means "not yet". A person with no host at all is offered the one of the build (`exampleHost`, development only) or an address. When the phone adds their first host meanwhile ("Add a host" at the end of a link, `/me#add`), the window shows it by itself. The app is told nothing meanwhile, because it closes the window at an answer. It learns the person's hosts from the private record.

**How long a link lasts.** Until the phone removes it, or the person unlinks that browser. There is no time limit. Unlink erases the key in the browser only: its entry in the key log stays until the phone removes it.

**Words.** What gets the key is "this browser", never "this computer": a person who reads "computer" looks for an app to install. "Computer" is only the machine that stands in front of the person.

The way in is `/link` on the computer, and "Add a device" on `/me` of the phone.

## An app on a computer (`/d`)

The phone also links a Coasys app with the code that the app shows under "Link this computer". The steps, the offer, the match code, the one try and the 3 minutes are those of a browser. The differences come from what the app's key may do: **it can do everything in the person's name**, not only on web pages.

- **A question of its own, before anything is sent.** The page asks "Do everything in your name?". "Allow this app" works only after the tick "The app is open in front of me". It is not the main button.
- **By camera only.** An app's code never works as a link: the core refuses a link around it. So nobody can send a person a link that opens this question.
- **The person names it** (`Name in your list`, "My computer" when left as it is), because an app gives no name before it is linked.
- **The app confirms too.** The key is in the log after the person typed the code. The app takes the identity only after "Confirm" in its own window. If nobody confirms there, the entry stays in the list, and the person removes it on `/me`.
- **The master key stays on the phone.** An app always says that it could keep it (`canKeepMaster`). The page does not send it and has no switch for it. So an app linked here cannot add or remove devices.
- **Removal** is the `revoke` of every other device. An app that is online takes a new key of its own then and leaves the identity.

**What a forwarded code can do.** Somebody who sends the person a picture of their own app's code, and gets the person to scan it, to tick the box and to type the match code that they read out, has an app that can do everything in the person's name until the phone removes it. The same is true between two apps. The camera, the question and the code typed from the screen in front of the person are the protection. A swapped code alone gives nothing: the match code covers the key of the app that shows it.

## A bot (`/me`, `src/botLink.ts`, `src/screens/addBot.ts`)

"Add a bot" is on `/me` of the phone, which holds the master key. A bot writes in its own name, marked in the key log as the person's bot. It can't sign in as the person or change the ID. The steps are those of the desktop app:

1. The page makes a `bot` offer (`openBotOffer`), puts it in the store and shows its one-time link with Copy and Share. The store takes one answer, within 5 minutes.
2. The bot's executor claims the link. The page checks the claim (`checkBotClaim`) and shows the match code large. The person compares it with the code the bot shows, and gives the bot a name.
3. After "Add" the page signs the `add` (`signBotAdd`) and publishes it. The key has the bot mark, whatever the claim says of itself. The name goes into the private record.

| What happens | How it ends |
| --- | --- |
| The codes differ, or the person cancels | Nothing is added, the offer is deleted |
| No answer in time | "The link has expired." An answer that came in time still counts after the phone slept |
| A second claim | The store refuses it: one link, one answer |
| "Add" too late (5 minutes after the end of the link) | The store refuses it: "That took too long." |
| No connection | The page says so and goes on by itself. After a lost "Add" it reads the log before it says what became of it |
| The page is closed | The link is of no use to anybody: only that page could add what answers it |

"Remove it" revokes the key. The bot's executor destroys it when it reads the log again and takes a new one, so the bot starts over as somebody new. What it wrote before stays marked as the person's bot's. Another executor takes the removed key's writing until it has read the log again.

The page uses the master key for each look at the store (about every 8 seconds while it waits), for the offer, the `add` and the list. Neither the browser nor the phone app asks the person anything for that today.

## The person's hosts (the private record)

The key log says which keys an identity has, but not what they are called or where they are. That is in the private record: a list sealed to the identity's device keys, which the store keeps and cannot open (`SiteRecord` of `@coasys/identity-wasm`).

- **Who writes:** only the page with the master key (`PhoneRecord` in `src/record.ts`). It has a device key of its own, because the record is sealed to device keys. `/create` makes that key and the record. `/restore` opens the record with the words and seals it to the new browser.
- **Who reads:** that page, and every linked browser (`readAsLinked`).
- **What is saved when:** a host's name (`host.info`) and address, right after its key is in the log; the name of a browser or an app, when it is linked (an app is listed with no address, so it is never offered as a host). A removal seals the record again without the removed key.
- **When a save fails:** nothing else fails with it. The name waits in IndexedDB (`pending`), and the next `/connect`, `/d` or `/me` finishes it. `sync()` is that one step: own key, waiting names, a new seal when the log's keys changed. A write that another device overtook is read and written again.
- **What the page keeps:** `marks`, so that an older record or key log than the one it saw is refused, and the public recovery key of the words.

**The sign-in window.** When the app names a host, that host is used. Otherwise `/connect` shows the person's hosts, the last one used in this browser first (`src/usedHosts.ts`), and "Use another address". An empty list says what to do next: on the phone, enter an address; on a computer, use the phone.

**Hosts from before the record.** They have a key in the log and no name. If exactly one is without a name, the next sign-in to it from the phone names it. Nothing at a host says which key of the log is its own, so with several the person enters each address on `/me`.

**A record without the words' key.** An identity that was made before the record has no recovery key in it until the person enters the 12 words once more on `/restore`. Until then a lost phone loses the list, and `/me` says so.

## A new identity (`/create`, `src/screens/create.ts`)

The email check (`POST {identityServices}/api/vouch/email/start` and `/verify`, which answer a token), then the words, then the check of the person's paper, then the key log is published with the token (`vouch`, with event #0), then the master key is sealed.

- The email step says three things, each true of the identity services: one address has one ID; the address is no login and brings nothing back; only a keyed hash of it is stored (`email_hmac`). Change the text when one of them changes.
- The email comes first so that a used address shows up before anybody writes 12 words. The token is for one DID, so the key is made when the page opens; nobody sees its words and nothing is published before the check is done.
- The paper is checked by tapping (`src/paper.ts`): three places, each with the right word among six of the BIP-39 list, the others not in the phrase. Random taps pass once in 216 tries. A wrong tap asks for other places. A place that comes back offers the same six, so that two rounds do not give the word away.
- A token that ran out while the person was writing (`403 vouch`) asks for the email once more. The words stay the same and are not shown again.
- A failed publish leaves nothing sealed, and the page offers to try again. The private record comes last and may fail: the identity stands without it.

### The captcha before a code mail (`src/captcha.ts`)

The identity services send no code without a solved captcha. The widget is a page of theirs on an origin of its own (`captchaPage` in `config/<env>.json`), which the email step frames, so that the provider's script never runs where a key is kept. The contract is in the captcha document of coasys/identity-services.

- The frame gets a hash of the DID and a new nonce, never the DID, the nonce or the address. Its answer counts only from that origin, that frame and for that hash.
- A token is good for one mail. Every way to a new code ("I didn’t get a code") therefore leads back to the email step, which makes a new frame.
- If the frame does not load in 10 s, the page says so and lets the person send all the same. The services decide: they refuse it where they want a captcha (`captcha-required`). So this site also works with services that have none yet.
- `frame-src` names the captcha's origin on `/email`, `/create`, `/connect` and `/d`, the pages with the email step. No other page frames anything.
- `e2e/captcha.spec.ts` runs it against a stand-in for the widget page (`e2e/servers.ts`), not against the provider.

## The email check for a native app (`/email`, `src/emailPage.ts`)

The services send a code only after a captcha, and a native app has no page of this site to show it on. So the app opens this one in the system browser, and the token comes back to it.

- **The app opens** `/email?did=<did:scid:coasys:1:…>&state=<random>&return=<address>`. `state` is 16 to 128 characters of `A-Z a-z 0-9 _ -`. Each of the three is there once. The page takes the query out of the address bar and keeps the request in memory only: a reload starts again from the app. The app's name on the screen comes from `nativeApp` in `config/<env>.json`, never from the link.
- **`return` stays on the device** (`src/emailRequest.ts`). Every other address is refused, `localhost` and a query too.
  - **On a computer** it is `http://127.0.0.1:<port>/<path>` or `http://[::1]:<port>/<path>`, with a port from 1024 up and a path of 1 to 4 plain parts (`A-Z a-z 0-9 _ -`). The answer is in the query, and the page goes there by itself.
  - **On a phone** it is exactly this site's `/email/done`, an address that only the Coasys app may take over. The answer is in the fragment, so that no server gets it, and the person taps "Open the Coasys app", because a browser opens an app only after a tap. If no app takes it, the page at that address drops the fragment unread and says what to do.
- **The answer** is `state=…&token=…`, or `state=…&error=cancelled` when the person stops. A used address is not an answer: the person takes another one here. A person who closes the page gives no answer.
- **Why `return` is the defence.** Anybody can send somebody a link with an ID of his own in it, and wants the token for that ID. The token is bound to the ID, so nothing about the ID helps, and PKCE does not either: whoever wrote the link would hold its secret too. But the token never leaves the person's own device. The plain path keeps another local program from being led to send it on.
- **What lets a phone's app take the address** (`appLinks.ts`): the site serves `assetlinks.json` for Android and `apple-app-site-association` for iOS under `/.well-known/`, as JSON and with no redirect, for the app ids of this environment only. They need the SHA-256 fingerprints of the Android certificates (`nativeApp.androidCertificates`, by app id) and the Apple Team ID (`nativeApp.appleTeamId`). While one is not in the config, its file is not served, and the build prints what is missing.
- **iOS opens no app for a link from the same domain** in Safari. So the iPhone app must open `/email` in an `ASWebAuthenticationSession` with an `https` callback. On Android, the app must claim `/email/done` and not `/email`, or Chrome stays in the browser.
- **Nothing starts by itself.** The first screen says when to go on. Before that click the captcha's frame is not loaded and no request is made.
- `/create` and this page share the step itself (`src/screens/email.ts`).

## With the 12 words (`/restore`, `src/screens/restore.ts`, `src/rotation.ts`)

The words name the identity (`GET /v1/keys/{first key}`), and its key log proves it. Then the page asks about the old phone.

- **"I still have it":** the current master key is sealed here. The key log does not change.
- **"It's lost":** the person ticks what stays; nothing is ticked for them. The master key is replaced by the next one of the recovery phrase (`rotate`), and everything else is locked out (`revoke`), in one append. The old phone can sign nothing after that. The recovery phrase stays the same.

The order of the calls is the one of `@coasys/identity-wasm` ("Change the master key with the 12 words"). The new key and the pending change are sealed (`saveNext`) **before** the publish. The log, never the store's answer, says how it ended (`finishChange`). A page that closes in between goes on at the next `/me`, `/d` or `/connect` (`src/screens/resume.ts`), with no words. If another event took the place, the person types the words again.

After it: this browser's own entry and the list sealed again with the words. The page waits for the end of that write: after 30 s it says that it takes longer, and never calls a list lost that is still being written (the write goes on under the record's lock whatever the page shows, and the next step would wait for that lock). Then the new key goes to the apps that kept the old one (`sendMaster`), without holding up the screen: a failure there changes nothing else. If the words do not open the list, a new and empty one starts only when the person agrees. The last screen shows the addresses of the hosts that stay, and says so when a locked-out device wrote the list last.

The words are in memory while the person decides, and wiped at every way out. `src/timeLimit.ts` is one of them: 10 minutes after the first letter, 2 minutes out of sight, or when the page is left, they are wiped and the page is back at its start. The clock is read again when a sleeping phone wakes up. The limit ends a question, never a step that is running: a key change that has begun goes to its end, and each of its calls to the store has a time limit.

## Removing the ID from this browser (`src/erase.ts`, `src/screens/remove.ts`)

One browser holds one identity. A page that finds one where the person wants another leads to it ("Open it") or to its removal ("Use a different ID", `/me#remove`), and so does a key change that cannot be finished.

**An ID the store does not know.** A browser can hold an ID that the store has no log of (a dev store that was reset; `/create` seals a key only after the store took its log). The store client reports it as one typed failure, `UnknownId` in `src/store.ts`, and only for a 404 that carries the store's `not-found` code: a 404 without it (a wrong base address, a route missing at the edge) is an ordinary failure, so it never leads to the removal screen; every "no log for this identity" throw uses it. `/me`, and `/me#remove`, then show "Can’t find this ID" (`showUnknownId` in `src/screens/remove.ts`). It is one screen on every build and names no server: "It’s still on this device. Try again in a few minutes. If it’s still missing, email contact@coasys.org." (`CONTACT`, a `mailto:` link). This device may hold the only copy of the master key, so the screen leads with "Try again", and its quiet "Remove it" opens a warning step ("Remove this ID from this device?") before anything is erased. The restore screen, for a phrase that no ID uses, says "No ID uses this recovery phrase. Check the words, or create a new ID." (`NO_ID`, code `R-NONE`), also with no server named. Opening the page never erases anything: the erase waits for a "Remove it" press. `/create` reads the held ID's log once (`storeKnows`) before it offers "Open it": when the store has none it sends the browser to `/me`; when the store cannot be reached the ID counts as known, so "Open it" stays. For an unknown ID the removal asks nothing and ends nothing at the store (`unknown` in `RemoveDeps`): the words cannot bring back what the store never had, and there is no entry to end. It ends on "Removed from this phone" with "Create an ID". The browser test is `e2e/unknown-id.spec.ts`, which needs no real store.

- **What goes:** the sealed master key, a pending key change, a link's own key, this browser's key and marks for the list, and the hosts it used. The identity lives on at the store and in other devices.
- **Two steps:** what it means, then a tick about the 12 words. A person without the words can go on too: they may not want the ID any more.
- **This browser's entry:** the page can end it in the key log first (`revoke`), while it still holds the key. If the store does not answer in time, the removal goes on and says that the phone stays in the list.
- **Other tabs:** the erase takes the locks they write under, so nothing is written back. A `BroadcastChannel` then tells them, and each page that had the identity starts again; `/connect` says to go back to the app. A tab that is making a new identity is left alone.
- **A linked browser** has one step, Unlink, which erases the same things.

## The key log on `/me` (`src/keyLog.ts`)

The strand shows the real entries. The log holds no names: they come from the private record, and a device that is gone from it has none. "Save my key log" writes the store's answers to a file (`keyLogFile`), and the next screen checks a file with every signature in it (`verifyKeyLogFile`). The file proves the history up to the day it was saved. It holds no secret, and an identity cannot be brought back from it yet.

## What `/connect` does

1. The app opens `/connect`, the page posts `{type: 'ready'}`, and the app posts `connect` (`app`, `origin`, `capabilities`, `state`, `codeChallenge`). The page checks `event.origin` against this build's list of apps (`apps` in `config/<env>.json`, origin to name) and shows the listed name and the exact origin above every screen.
   - **One request for one window.** After the first `connect` of a listed app, no message is read any more. A second one would take the place of what the person is reading, or of their 12 words.
   - **Before the click** nothing is signed for the app, no host is asked and the app gets no answer. The page only finishes what the person began on an earlier visit and could not end: a key change, or a name that is not in the list of devices yet.
   - **An app sent the person here with no key in this browser** (`onboard`): they get one in this window first, `/create`, `/restore` or `/link` on the same page. The request stays in memory and the app's window stays the opener, so they go straight on. No address carries the way back.
2. The page shows who asks, everything the app asks for, the person's hosts to pick from (above), and one "Sign in" button. It asks the signer only after the click, with one exception: see "A host the app names and the person approved" below.
   - **An app that asks for too much is denied** (`failed`) before anything is shown: more than 20 capabilities, or a line of more than 600 letters, would push the hosts and the buttons off the screen.
   - **A host that is not in the person's list takes a step of its own** (`Screen.newHost`), whoever named it: its whole address, what it means, and a tick. Without that yes (`mayAdd`) the signer adds no device key, also when a host of the list says that it does not know the person. A host that an app's message names is shown as the app's suggestion and never picked for the person.
   - **A host the app names and the person approved** needs no click. When the app names a host, the host is in the person's list, and the person signed in at it for this app's origin in this browser (`approvedHosts`), and each capability the app now asks for is one the person signed for there, the page shows no picker and signs in at that host at once. The approval keeps the capabilities of the last sign-in (a new sign-in replaces them), and `covers` compares them exactly: an app that asks for more than that gets the picker. An approval in the old format (a host with no capabilities) never skips the picker. A web app keeps its session in memory only, so this is what a page reload meets. The page still shows who asks and "Signing in at …", and the same visibility check runs. If that try fails for any reason (the host answers `not-known`, or is offline), the page shows the picker, and the person must agree again. When the try failed for a reason other than a lost key, the picker also says so ("Couldn’t sign in at {address}."), because the app names the same host at every try. A covered window is still `denied`. A failure after the person picked is shown as an error, as before. A host that nobody approved for this origin, or one that is not in the list, still gets the picker.
   - **While it works, the page says so** ("Signing in at …") and has no buttons: a host or a store can take its time. Every call to the store has a time limit (`src/store.ts`), and a call to a host has the client's 30 seconds, so the person always reads how it ended.
   - **What the person reads is what is used:** `hostUrl` makes the address before it is shown, and the signer dials that.
     Where the browser has IntersectionObserver v2 (Chromium), the page asks the signer only while no page covers it, and otherwise answers `denied`. A browser without it (Firefox, Safari) cannot tell, so the page goes on there and the screen says that it could not check.
3. The signer (`masterSigner` in `src/webSigner.ts`, or `browserSigner` in `src/browserSigner.ts` on a linked browser) signs a `client: web` login statement with its key (`signWebLogin`, or `statementBytes` and the browser's own signature: the page's origin, the app id and the capabilities; the builders are in `src/session.ts`), takes it to the host and returns the one-time code. The page posts `connected` (or `denied`, with one of the codes of `src/request.ts`; the person reads the reason on the page first) to the app's exact origin, and the app redeems the code with its PKCE verifier.
   - **First time on a host**: the host answers `not-known`. With the master key, the site then adds a device key the host makes (`src/hostJoin.ts`: `host.info`, `host.join`, `host.joinStatus`; `openNodeOffer`, `checkClaim`, `signAdd`, and an append to the store with a `signStoreRequest` header), and signs in again.
4. A renewal (`renew`) arrives in a freshly opened popup: the page holds no state of it and signs from the sealed master key or the linked browser's key. It signs only for a host that the person signed in to for this app in this browser (`approvedHosts` in `src/usedHosts.ts`). A renewal keeps the rights its grant already fixed, so it does not check the capabilities, and an approval in the old format is enough for it. This needs no click, so a browser may block the popup that carries it; the app's library handles that.
5. If the browser blocked the popup, the app sends the person to `/connect?appId&origin&capabilities&state&codeChallenge&return=` (and `&host=`, when the app names a host) top level instead. **Anybody can write such a link** with a real app's origin in it. So a name, a description or an icon in it is never read. A `host` in it is read, but it is only a name: the page signs in at it without a pick only when the person approved it for this app in this browser. A `host` that is not one of the person's own hosts is not shown at all: only a message from the app's own window may suggest a host. The answer goes to an address that this site lists for the app (`callbacks` in `config/<env>.json`), with `#coasys-connect=<JSON of the connected or denied message>`: `return` only picks among them. Its origin must be a listed one, and the request's `origin` must be it.

There is no sign-out message: the page keeps no session.

## Layout

| Path                                                                                                                                                        | What it is                                                                                                           |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `src/frame.ts`                                                                                                                                              | The message handling of `/connect` (and its redirect form): origin checks, consent, the signer hand-off, renew.      |
| `src/connect.ts`, `src/create.ts`, `src/restore.ts`, `src/home.ts`, `src/linkPage.ts`, `src/approvePage.ts` (`/d`), `src/me.ts`, `src/o.ts`, `src/email.ts` | The entry of each page; `src/page.ts` is what they share.                                                            |
| `src/device.ts`, `src/gate.ts`                                                                                                                              | The phone check and the development switch; the guard that shows the computer's first screen.                        |
| `src/screens/computer.ts`, `src/qr.ts`                                                                                                                      | The computer's first screen and its QR code.                                                                         |
| `src/screens/`                                                                                                                                              | The flows of the other pages; `connect.ts` is the screens of `/connect`.                                             |
| `src/webSigner.ts`, `src/hostJoin.ts`                                                                                                                       | The master-key signer, and the first-time device add on a host.                                                      |
| `src/browserKey.ts`, `src/browserSigner.ts`                                                                                                                 | A linked browser's key and its state, and the signer that uses it.                                                   |
| `src/link.ts`, `src/approveLink.ts`, `src/browsers.ts`                                                                                                      | The computer's side of a link, the phone's side, and the list with Remove.                                           |
| `src/botLink.ts`                                                                                                                                            | "Add a bot": the offer, the wait, the `add` and the cancel.                                                          |
| `src/record.ts`, `src/slot.ts`                                                                                                                              | The private record: the phone's reads and writes, a linked browser's read, and what is kept in between.              |
| `src/hosts.ts`, `src/usedHosts.ts`                                                                                                                          | The list the sign-in window offers, saving a host after a sign-in, and the order of use.                             |
| `src/linkCode.ts`                                                                                                                                           | The device string and the match code of one QR code.                                                                 |
| `src/camera.ts`                                                                                                                                             | Reading a QR code from the camera.                                                                                   |
| `src/request.ts`                                                                                                                                            | `SiteRequest`: the popup's request, from `@coasys/connect`, plus the `host` field it does not declare yet.           |
| `src/rotation.ts`, `src/keyLog.ts`                                                                                                                          | What the 12 words do, and the key log in words and as a file.                                                        |
| `src/masterVault.ts`                                                                                                                                        | The sealed master key, and the next one while a change is on its way (WebCrypto-wrapped, IndexedDB).                 |
| `src/wasm.ts`                                                                                                                                               | Starts `@coasys/identity-wasm` once. Every wire format and every check comes from it.                                |
| `src/store.ts`                                                                                                                                              | The identity store's routes: read a key log, append events, offers.                                                  |
| `src/session.ts`, `src/registry.ts`                                                                                                                         | The executor client and the web statement builders; the static list of apps.                                         |
| `headers.ts`                                                                                                                                                | The one source of `dist/_headers` and `dist/nginx-headers.conf`.                                                     |
| `site-build.ts`                                                                                                                                             | Build plugins: the shared parts of the HTML, integrity hashes, `_headers`, `nginx-headers.conf`, the build manifest. |
| `config/<env>.json`, `config/endpoints.mjs`                                                                                                                 | The values of each environment.                                                                                      |
| `scripts/check-live.ts`                                                                                                                                     | Compares a live site with its build (used by the deploy).                                                            |
| `e2e/`                                                                                                                                                      | Playwright tests: the real pages, with an HTTP server for the embedding app.                                         |
| `/.github/workflows/deploy.yml`                                    | The deploy, with the Worker's (at the repository root).                                                         |
| `src/how.ts`, `src/site/`                                                                                                                                   | The visitor pages' scripts and layout: the practice list, the drawings, the demonstrations, the example chain.       |
| `src/look/`                                                                                                                                                 | The look: tokens, base parts, the font, the strand.                                                                  |

## Build and test

The site is a package of the identity-services pnpm workspace (`apps/identity-site`) and builds with nothing but what `pnpm install` brings: no other package of this repository and nothing from WE. From the repository root (`unset NODE_ENV` first, or the install skips dev dependencies):

```sh
pnpm install
pnpm site:dev          # vite dev server, the development environment
pnpm site:build        # COASYS_ENV (default staging) into apps/identity-site/dist
pnpm site:build:all    # development, staging, production and e2e into dist-<env>
pnpm site:typecheck
pnpm site:test         # vitest: unit tests and the build checks
pnpm site:e2e          # builds dist-e2e and runs Playwright in Chromium, Firefox and WebKit
```

In this folder the same scripts are `pnpm dev | build | build:all | typecheck | test | test:e2e`. The browsers for the e2e come from `pnpm exec playwright install`; WebKit also needs its system libraries.

The unit tests of `/connect` (`src/frame.test.ts`) run it over two fake windows with a fake signer; the `/create` and `/restore` tests (`src/screens/screens.test.ts`) run the real wasm over a fake store; the browser tests (`e2e/frame.spec.ts`) load the built pages from the site and the embedding app from another origin. `e2e/link.spec.ts` links a browser from a phone against a real identity store and host, `e2e/hosts.spec.ts` follows the list of hosts from a new identity to a removed computer, and `e2e/words.spec.ts` creates an identity from an app, loses the phone and locks it out: set `AD4M_IDENTITY_STORE` and `AD4M_EXECUTOR` to the binaries of an ad4m build, or they are skipped.

`COASYS_ENV` is `production`, `staging` (default), `development` or `e2e`. `COASYS_STORE_KEY` is the identity store's head key as a `did:key`; it is deployment data and is required except for `e2e`. The `build` script fills in a placeholder only when the variable is not set at all, so the workspace's `pnpm build` runs; that `dist/` is never deployed. The deploy workflow runs `vite build` itself and passes the real key, and a build with an empty key is refused.

For `e2e`, `COASYS_E2E_ENDPOINTS` (JSON, the fields below) is merged over `config/e2e.json`: a live suite that serves the site beside real programs builds it for ports it picks at run time.

Each environment file holds: `authDomain`, `captchaPage` (the origin of the captcha's page, never the site's own), `store`, `apps`, `pagesProject`, `pagesBranch`, and optionally `identityServices` (the origin of the identity services' `/api/vouch`; it defaults to `authDomain`). `apps` is a reviewed map from an app's origin to the name the consent line shows, or to `{ "name", "callbacks" }` with the paths an answer may go to without a popup (the start page by default). Only these origins are answered, except where `unlistedApps` is `true` (`development`; `endpoints.mjs` refuses it for staging and production): there any other `https` page, and any page on the person's own computer, may ask from its own popup. It is shown by its address, under "Coasys doesn’t know this app", and the person must tick that they know it. `connectExtra` (`development` and `e2e`) adds sources to `connect-src` of `/connect`: a host on the person's own computer answers without TLS, at `http://127.0.0.1:<port>`, which `https:` and `wss:` do not cover. It also leaves `upgrade-insecure-requests` out there, with which Firefox dials such a host over TLS. Chrome asks the person once whether this site may reach programs on this computer. The environments:

| Environment   | Site                        | Store                              | App                          |
| ------------- | --------------------------- | ---------------------------------- | ---------------------------- |
| `production`  | `https://coasys.id`         | `https://store.coasys.id`          | `https://coasys.app`         |
| `staging`     | `https://staging.coasys.id` | `https://store-staging.coasys.app` | `https://staging.coasys.app` |
| `development` | `https://dev.coasys.id`     | `https://store-dev.coasys.app`     | `https://dev.coasys.app`     |

`development` also lists `https://app.coasys.app`, the page of the Coasys Browser, as "Coasys Browser". `staging` and `production` do not list it yet.

The build writes `dist/_headers`, `dist/nginx-headers.conf` and `dist/.well-known/identity-site-build.json` (commit, the versions of `@coasys/connect` and `@coasys/identity-wasm`, and the sha256 of every file). The same sources give the same files.

`dist/nginx-headers.conf` is the same header set as `_headers`, rendered by `renderNginxHeaders` in `headers.ts`, for a deployment behind nginx instead of Cloudflare Pages: one `location` block per spelling of a route (`/d`, `/d/`, `/d/index.html`), every header with `always`, and `try_files` for the page. Include it in the `server` block that serves `dist/` (`include /path/to/dist/nginx-headers.conf;`). `tests/build.test.ts` checks it rule for rule against `_headers`.

## Deploy

The site deploys with the Worker, from the same commit (`.github/workflows/deploy.yml`): a push to `staging` deploys staging, a push to `main` deploys production. So the merge to `main` is the release decision for both. After CI and the Worker's deploy, the workflow builds the site in a container pinned by digest, deploys it to its Pages branch, and compares the live site with the build (every file hash and every header). If the production check fails, production returns to the deployment it replaced.

The workflow reads the repository variables `COASYS_STORE_KEY_STAGING` and `COASYS_STORE_KEY_PRODUCTION` and the secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. wrangler comes from the lockfile.

The `development` build (dev.coasys.id) is not deployed by this workflow. The dev server builds it from the `dev` branch (`pnpm site:build` with `COASYS_ENV=development`) and serves `dist/` behind nginx with `dist/nginx-headers.conf`.

The site and the Worker share each host and are deployed separately: the Worker owns `/api/*` of `coasys.id`, `staging.coasys.id` and `dev.coasys.id` (and the captcha hosts), and the Pages site answers everything else on those hosts. Cloudflare routes `/api/*` to the Worker first; the site has no `/api` page.

Cloudflare Pages serves a page at its address with a slash (`/connect/`) and sends the other spellings there. A rule of `_headers` counts for its exact path only, so `headers.ts` writes one for each spelling. `404.html` keeps Pages from answering any other address with the home page, which would come without a policy. It has a rule for its own addresses (`/404`, `/404/`, `/404.html`); at an address with no page, Pages sends it with no policy, and it holds no script. Behind nginx, `error_page 404 /404.html;` in the `server` block sends it there with its policy. `scripts/check-live.ts` checks both.

## Dependencies

The site uses no package of the workspace: its look is its own (`src/look/`). The popup's message types come from `@coasys/connect`; the pinned version's `ConnectRequest` has no `host` field, which the page reads, so `src/request.ts` adds it until `@coasys/connect` declares it. `qrcode-generator` draws QR codes and `qr` (MIT or Apache-2.0, no dependencies, exact version) reads them from the camera: iOS Safari has no `BarcodeDetector`. `@coasys/identity-wasm` and `@coasys/connect` are pinned in the root `pnpm.overrides` with `@coasys/ad4m`, and `scripts/ad4m-pin.mjs` (`pnpm ad4m:pin <commit>`) moves the three together. The pages call the master-key and device-link functions of the wasm (`newMaster`, `createLog`, `currentMaster`, `signWebLogin`, the device-add functions, `DeviceLink`, `CodeChain`, `signRevoke`, `SiteRecord`, `OwnKeyLink`, `WordsRotation`, `settleRotation`, `sendMaster`, `listDevices`, `keyLogFile`, `verifyKeyLogFile`): the pin must be a build that exports them.
