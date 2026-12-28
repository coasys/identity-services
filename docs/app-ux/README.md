# Coasys ID phone app
Draft for Nico and Josh. 28 December 2026.
The call notes below are decisions. All screen changes below are proposals.
Source quotes are current copy, not proposed copy.
This document uses short, plain English. It does not claim certified ASD dictionary compliance.

## Decided (call notes)
These are Data's notes from the call of Nico and Josh and from Nico at 16:31. They are not direct quotes.
- Identity needs fewer clicks. It remembers your earlier actions. Each step says why it is necessary.
- Your master key belongs on your phone. The main message is: “Your master key lives in this app.”
- Coasys also comes as a mobile app in the stores. It includes identity and the UI. Design for mobile.
- Capacitor packages the phone view of the identity site. The dev page supplies an Android APK. iOS uses TestFlight.
- The QR code opens the app.
- Local apps use the phone to sign in now. Desktop master keys are a later step. This draft does not design them.
- The live phone page links browsers and Coasys apps (#19). Keep the app warning and the tick.
- A reload signs in again without the host picker (#18). Keep this behavior.
- The master key lives in native storage: the iOS Keychain and the Android Keystore, behind one plugin interface (Nico, 28 Dec). The person sees no difference. The words stay "Your master key lives in this app."
- An onboarding tutorial comes later, after the first TestFlight build (Nico, 28 Dec). See phase 2.

## 1. Principles
- Your master key lives in this app on your phone.
- You approve other devices on your phone.
- Your master key and recovery phrase do not leave your phone through a sign-in request.
- You keep your recovery phrase on paper. Email cannot restore your ID.
- You can remove a device from your phone.

“Nothing secret leaves the phone” is too broad. Linked apps receive their own keys or credentials.
Do not use that absolute promise. Your recovery phrase also exists on your paper.

## 2. Flows
Quoted words in this section are proposed exact screen words, unless marked unchanged.
Braces mark values. They are not visible punctuation.
A QR code is a picture that your camera reads.

### a. First run
1. Show “Your master key lives in this app.” Show “Use this phone to sign other devices in and out.”
   Buttons: “Create a new ID” and “Restore with your recovery phrase”.
   Why: You choose whether you need a new ID.
2. For create, show “What’s your email?” Field: “Email address”. Button: “Send me a code”.
   Show “Your email is not your login. It cannot restore your ID.”
   Why: One email address can create one Coasys ID.
3. Show “Enter the code”. Show “We sent it to {address}.” Field: “Code”. Button: “Continue”.
   Offer “I didn’t get a code” and “Use another address”.
   Why: The code checks that you control the email address.
4. Show “Write down your recovery phrase”. Show the 12 words.
   Show “Write these words on paper, in order. You need them if you lose this phone.”
   Show “Keep them secret. Do not take a screenshot or send them to anyone.”
   Button: “I wrote them down”.
   Why: Your paper is the way to restore your ID.
5. Show “Confirm your recovery phrase”. Show “Choose the right word for each number.”
   Keep the existing word-choice check. Buttons: “Done” and “Show the phrase again”.
   Why: This check finds errors before you depend on the paper.
6. Show “Creating your ID”, then open home. Do not require a separate success tap.
   Why: Home shows that your ID is ready.
7. For restore, go directly to flow f. Do not repeat the email check.
   Why: Your recovery phrase proves access to your existing ID.

Remember: Keep the ID in the app vault. Do not repeat first run on each launch.
Keep form values during a retry. Keep the existing expiry handling.
Do not store recovery words for later display.
If creation cannot save the ID, show “Your ID exists, but not here” and “Restore my ID”.
Do not show home as success before the vault saves the ID.
The existing human check stays with email. Native rendering or a browser return needs implementation confirmation.

### b. Home
1. Show “This phone holds your master key”.
   Show “Your master key lives in this app. Use this phone to sign other devices in and out.”
   Show your ID. Buttons: “Sign in another device” and “Signed-in devices”. Link: “Recovery phrase”.
   Why: You can see where your master key is.
2. Open the scanner when you press “Sign in another device”.
   Show “Scan the code” and “Point the camera at the code on your other device.”
   Button: “Cancel”.
   Why: You choose the device to sign in.
3. For “Recovery phrase”, show “Your recovery phrase”.
   Show “It is only on your paper. This app cannot show it again.”
   Show “If you lose the paper and this phone, your ID is gone.” Button: “Back”.
   Why: You know what you must keep safe.

Remember: Open home for an existing ID. A pending code opens the approval flow instead.
Keep the existing resume checks for an unfinished key change.
Keep the remembered host on reload. Do not show the host picker again without a reason.

### c. Sign in another device
Keep the matching-code steps. The tick and red button do not complete linking by themselves.
1. On the desktop, show “Sign in with your phone”.
   Show “Open Coasys ID on your phone. Scan this code.”
   Show “Your master key stays on your phone.” Show the QR and “Waiting for your phone…”.
   Button: “Cancel”.
   Why: You start the request on the device in front of you.
2. Scan inside the app, or open a supported QR link with the system camera.
   For an opened link, show “Is the computer in front of you?”
   Buttons: “Yes, it’s in front of me” and “Stop”.
   Show “If someone sent you this code or link, stop here.”
   Why: A received link must not approve a remote request.
3. For an app, show “Let an app act as you?”
   Show “It can do everything in your name: write, sign and join.”
   Show “This lasts until you remove it on this phone.”
   Show “Is the code on a web page, or did someone send it to you? Then stop.”
   Checkbox: “The app is open in front of me, and I chose ‘Link this computer’ in it”.
   Red button: “Let it act as me”. Secondary button: “Stop”.
   Show “Your master key stays on this phone.”
   Why: You explicitly allow the greater access that an app receives.
4. Show “Look at the computer”. Show your ID and “Waiting for the computer…”.
   Desktop: “Is this your ID?” and “Check that your phone shows the same ID.”
   Buttons: “Yes, it’s mine” and “No”.
   Why: You check which ID the device will use.
5. Desktop: “Type this code on your phone”. Show the matching code.
   Phone: “Type the code from the computer”. Fields: “Code on the computer” and, for apps, “Name in your list”.
   Buttons: “Add this app” or “Add this browser”, and “Cancel”.
   Show “You have one try at the code.”
   Why: This check connects the request to the screen in front of you.
6. For an app, show “App added” and “Now confirm on the computer too. The app joins only after that.”
   Keep desktop confirmation: “Is this your identity?” and “Confirm”.
   After both ends finish, desktop shows “This computer is linked”.
   Show “It does not have the master key. Use your phone to add or remove devices.”
   Phone button: “Done”, which opens home.
   For a browser, show “Browser added”. Desktop shows “This browser is linked”.
   Why: Neither end reports completion before the required confirmation.
7. For refusal, desktop shows “Your phone didn’t approve” and “This device was not linked.”
   For timeout, show “This code expired” and “Show a new code”.
   For cancel, show “Linking cancelled” and “This device was not linked.”
   Phone: “Not linked” with the actual cause and “Scan again”.
   Why: You know that approval did not complete.
8. For a network error, show “Couldn’t save the link” and “Try again”.
   Keep the pending request until the protocol determines its result.
   Why: A missing network response does not prove that linking failed.

Device and app names: Show known names when the protocol supplies them.
Label supplied names “Name reported by the device”. Do not claim that a name proves identity.
Today, app offers do not supply a verified app name. They use “My computer” and ask you to name it.
For this version, show “App on your computer” until the name is available.
A named app and device before the red button needs protocol support. It is an open question, not current behavior.

Browser warning: “This lets another browser sign in as you, on web pages only, until you remove it.”
Do not replace this with the app warning.
App QR links need a deliberate change. Today app codes are bare text, not /d links.
Keep their restriction to the app window. Do not silently convert every code to a trusted link.

### d. Signed-in devices
1. Open “Signed-in devices”. Show “This phone” with “Has your master key”.
   List each app, browser, or host by its saved name. Add “Remove” beside removable entries.
   For no other entries, show “No other devices are signed in.”
   Why: You can see which devices act as you.
2. Press “Remove”. Show “Remove {name}?”
   For a browser, show “Once removed, it can’t sign in as you.”
   For an app, show “Once removed, it stops working for you until you add it again.”
   Show “Apps on it can take several minutes to sign out.”
   Buttons: red “Remove it” and “Keep it”.
   Why: You confirm the device before access changes.
3. After the store confirms removal, return to the list. Show “{name} removed”.
   On failure, show “Couldn’t remove it”, “Try again”, and “Back”.
   Why: You can distinguish a saved removal from a failed request.

Remember: Keep device names in the existing protected list.
Do not treat “Remove this ID from this phone” as a device-list action. Keep its separate recovery warning.

### e. Local apps: Coasys Browser and WE desktop
1. Keep the first-run door “Link to another device”.
   Detail: “Use your phone to sign in. Your master key stays in the Coasys ID app.”
   In Coasys Browser, retain its existing action label “Link this computer”.
   Why: You can use the phone without placing the master key on the desktop.
2. Show the QR and waiting words from flow c in the local identity window.
   Do not show the code on a normal web page as an app offer.
   Why: The app warning depends on where you see the code.
3. Under the QR, show “No ID on your phone yet?”
   Show “Install Coasys ID on your phone. Create an ID or restore it with your recovery phrase.”
   Links: “Android APK” and “iOS TestFlight”, using the actual dev distribution addresses.
   Do not invent store availability or URLs.
   Why: You know how to prepare your phone.
4. If the code opens an empty phone app, show “First you need an ID”.
   Show “Create an ID or restore it on this phone. Then sign in your other device.”
   Keep the pending destination through first run. Resume only if the request remains valid.
   Otherwise show “This code expired. Show a new code on your computer.”
   Why: You do not need to discover the same route again.
5. For an already linked desktop, resume its sign-in. Do not ask you to scan again on every launch.
   If a device was removed, show “This device was removed. Use your phone to sign in again.”
   Why: A saved device choice remains useful until you remove it.

Today WE also offers desktop create and restore. Coasys Browser also offers desktop master-key actions.
Those existing doors do not match the phone-first decision.
For this release, route identity setup to the phone. Leave “Skip for now” where identity is optional.
Do not design or add desktop master-key custody in this proposal.
Keep unavailable capabilities disabled with a reason.

### f. Recovery and a lost phone
1. Install the app on your new phone. Press “Restore with your recovery phrase”.
   Show “Enter your recovery phrase”. Field: “Recovery phrase”.
   Show “Enter the 12 words from your paper, in order.”
   Show “Enter it only on your own phone. We never ask for it in a message.”
   Button: “Restore my ID”.
   Why: Your paper restores the same ID without email.
2. Show “Where is your old phone?” and “It can still do everything in your name.”
   Buttons: “Lock it out” and “I still have it”.
   Why: Restore alone does not remove the old phone.
3. For “Lock it out”, show “What do you still have?”
   Show “Tick what you have. Everything else is locked out.”
   Show “Leave the lost phone unticked.”
   Button: “Lock out the rest”.
   Why: You choose which existing devices remain trusted.
4. Wait for the key change. Show “Old phone locked out”.
   Show “Your recovery phrase stays the same.”
   Show “Apps there can take several minutes to sign out.”
   Open home after completion.
   Why: The new master key stops the lost phone from controlling your ID.
5. For “I still have it”, show “Welcome back”, then home.
   Show “Both phones keep working.”
   Why: You deliberately retain the old phone.
6. If the device list cannot open, keep the current warning before “Start a new list”.
   Show “In a new list all names and addresses are lost. Your devices stay.”
   Why: A new list does not remove device keys.

**What the system does today:** Restore can keep the current master key without changing the log.
In that case, the old phone and its signed-in devices stay active.
“Lock it out” changes the master key and revokes devices you do not select.
Selected devices remain. Recovery does not automatically remove every device.
The old phone no longer holds the current master key.
A device list can arrive late. Keep the existing retry and address-check warnings.
Evidence: site screens/restore.ts:149–165, 194–258 and rotation.ts:183–194, 229–237.

### Exceptional state: an ID missing from the store
Keep PR #12 separate from normal recovery.
Show “It’s still on this device, but Coasys can’t find it.”
Show “Remove it here and make a new one.”
Offer “Remove it”, then the existing confirmation.
Why: Repeated loading cannot fix an ID that the store does not know.
Do not erase a local ID because of a timeout. PR #12 distinguishes absence from a network failure.

## Phase 2: onboarding tutorial (after the first TestFlight build)
Nico asked for this on 28 December. It is not part of the first build.
1. When: the first start of the app, before "Create a new ID" or "Restore". You can skip it, and Settings shows it again under "How Coasys ID works".
2. What it says, in three or four short cards. Each card has one picture or a short animation:
   - Why this app: "Your master key lives in this app." The key stays on this phone, and only this phone can say yes for you.
   - What it does: "Use this phone to sign other devices in and out." A desktop shows a QR code, you scan it, and you say yes here.
   - Keep it safe: "Write down your recovery phrase." It is the only way back if you lose this phone. Email cannot restore your ID.
   - Ready: the buttons "Create a new ID" and "Restore with your recovery phrase".
3. Words: take them from the website and the site screens (#11 copy) where they exist, so the app and the site say the same thing.
4. Media: simple infographics first. A short video (under 60 seconds) is optional, and plays only when you tap it. No autoplay sound.
5. Proposal: the cards use the same layout as the wireframes in this folder, one card per screen, with a "Skip" link at the top.

## 3. Changes from today
| today (site) | app | why |
|---|---|---|
| A /d# link opens a browser page | Universal Links on iOS and App Links on Android open the app | Your master key is in the app |
| The site already has a camera scan | Use the same scan flow with native camera permission | Keep the flow small |
| /me shows devices and the key log | Home leads with the master key and two actions | You can find the next action |
| A completed create flow asks “See my ID” | Open home after confirmed success | Remove one unnecessary tap |
| App approval has a warning and a tick | Keep both and the red button | Preserve deliberate consent |
| Matching code and desktop confirmation | Keep both | Do not weaken the existing checks |
| App offers use bare codes | Add app-opening links only after protocol and safety review | Preserve the app-window boundary |
| Device detail has “Remove it” | Add a “Remove” entry, then keep confirmation | Make removal easier to find |
| Local apps offer desktop create and restore | Direct setup to the phone | Desktop custody is later |
| Reload can reuse the host (#18) | Keep that choice | Do not repeat setup |
| Current site vault is browser storage | Prove app-vault persistence and migration separately | Packaging alone does not move an existing key |

## 4. Open questions for Nico and Josh
1. Is “Coasys ID” the app name, or is identity inside the main Coasys mobile app?
2. Which existing desktop setup doors should disappear in the phone-first release?
3. Can the app show a verified app name before consent? The current offer does not prove one.
4. Should a system-camera link open an app offer? Today app offers deliberately have no URL.
5. How does an existing site ID move to the app? Restore is the current supported route. Do not copy browser storage silently.
6. Does the Capacitor shell use native protected storage, or the existing web vault? Who verifies backup and reinstall behavior?
7. Can the native shell show the current human check, or must email use a browser return?
8. What does the dev page show when the app is not installed? Confirm Android and TestFlight destinations.
9. Does “Signed-in devices” include hosts and browsers under one name? This draft keeps the existing entries.
10. Should first run also offer the wider Coasys UI? Keep identity setup independent of that decision.

## 5. Mock screens
These are static wireframes, not product screenshots. Names and device counts are examples.
The QR is a placeholder. It contains no request or key.
All frames are 390 × 844. The desktop state uses the same compact size for review.
Colors come from the current site tokens. Coral marks app consent and removal.
- [First run SVG](first-run.svg) · [PNG](first-run.png)
- [Home SVG](home.svg) · [PNG](home.png)
- [Approve sign-in SVG](approve.svg) · [PNG](approve.png)
- [Devices SVG](devices.svg) · [PNG](devices.png)
- [Desktop waiting SVG](desktop-waiting.svg) · [PNG](desktop-waiting.png)

## 6. Current words and source evidence
Read-only snapshot. No fetch, checkout, branch change, push, or external message occurred.
Paths below are relative to the named repository.
Line numbers refer to the branch stated beside each quote.
The copy branches predate #19. Use their word changes, not their older browser-only implementation.
Do not replace current app support with their older flow.

Pinned references:
- identity-services origin/dev: 9aa98be36ddc990103e6870d53e36db9d358dc18
- #11 origin/copy/recovery-phrase: ee3d02ee2c22374482645c7635ba52e64e728afb
- #12 origin/fix/unknown-id-screen: bf2641157a9dfa5d1262175238a8981924041049
- WE origin/dev: 9f8a2f31aeddb6f1201be0e4b00baecb1c860ff1
- Coasys Browser origin/main: 3a2dc6a2d008a0cfd507a451fcbb57d5d71ee53d
- Coasys Browser commit 3a2dc6a changes only the linking explanation in web/src/machine/host.ts.

### Phone site: newest copy (#11)
Prefix: apps/identity-site/src/ on origin/copy/recovery-phrase.
| Screen | Current exact words | Source |
|---|---|---|
| Create: email first | “What’s your email?” | screens/email.ts:62 |
| Email explanation | “One email address, one Coasys ID.” | screens/email.ts:64 |
| Email warning | “This only checks that you’re a person. It isn’t your login and can’t restore your ID.” | screens/email.ts:65 |
| Email storage | “We store only a fingerprint of the address.” | screens/email.ts:66 |
| Email code | “Send me a code” / “Enter the code” / “Continue” | screens/email.ts:69,94,98 |
| Email used | “This address belongs to another ID” | screens/email.ts:113 |
| Recovery paper | “Write down your recovery phrase” | screens/create.ts:127 |
| Paper instruction | “Write these words on paper, in order. You need them to restore your ID if you lose this phone. They’re shown only once.” | screens/create.ts:129 |
| Paper safety | “Keep them secret. Don’t take a screenshot or send them to anyone.” | screens/create.ts:131 |
| Paper check | “Confirm your recovery phrase” / “Choose the right word for each number.” | screens/create.ts:168,170 |
| Success | “Your ID is ready” / “See my ID” | screens/create.ts:217,222 |
| Restore | “Enter your recovery phrase” / “Recovery phrase” | screens/restore.ts:44,76 |
| Restore instruction | “Enter the 12 words from your paper, in order.” | screens/restore.ts:89 |
| Restore safety | “Enter it only on your own phone. We never ask for it in a message.” | screens/restore.ts:92 |
| Restore old phone | “Where is your old phone?” / “It can still do everything in your name.” | screens/restore.ts:150–151 |
| Restore choice | “Lock it out” / “I still have it” | screens/restore.ts:153–154 |
| Restore selection | “What do you still have?” / “Tick what you have. Everything else is locked out.” | screens/restore.ts:243–244 |
| Device list | “Your Coasys ID” / “Your devices” / “Add a browser” | screens/me.ts:243,214,216 |
| Phone key | “This phone” / “Has your master key” | screens/me.ts:208–209 |
| Phone detail | “It has your master key.” | screens/me.ts:291 |
| Remove browser | “Once removed, it can’t sign in as you.” | screens/me.ts:326 |
| Remove app | “Once removed, it stops working for you until you add it again.” | screens/me.ts:327 |
| Removal delay | “Apps on it can take several minutes to sign out.” | screens/me.ts:329 |
| Confirmation | “Remove it” / “Keep it” | screens/me.ts:331,333 |
| Scanner | “Is the computer in front of you?” / “Scan the code” | screens/approve.ts:82,86 |
| Camera hint | “Point the camera at the code on the computer.” | screens/approve.ts:105 |
| Browser-only scope | “For sign-in on web pages only. You have one try.” | screens/approve.ts:207 |
| Native email handoff | “Are you setting up your ID in the {app} app?” | emailPage.ts:54, template value |
| Native email safety | “Continue only if you’re setting up your ID in the {app} app right now. If someone sent you this link, close this page.” | emailPage.ts:57, template value |

### Current master-key approval page (#19 on dev)
Prefix: apps/identity-site/src/ on origin/dev.
- approvePage.ts:14–20 reads /d# and removes the fragment from history. A second fragment reloads the flow.
- approvePage.ts:27–28: “First you need an ID” and “This phone has no ID yet. Set one up, then add the device.”
- screens/approve.ts:186: “Let an app act as you?”
- screens/approve.ts:189–190: “It can do everything in your name: write, sign and join.” / “ This lasts until you remove it on this phone.”
- screens/approve.ts:178: “The app is open in front of me, and I chose “Link this computer” in it”.
- screens/approve.ts:193–194: “The app shows its code in its own window. ” / “Is the code on a web page, or did someone send it to you? Then stop.”
- screens/approve.ts:198–201: “Let it act as me” / “Stop” / “Your master key stays on this phone.”
- screens/approve.ts:267–277: “Type the code from the computer” / “Add this app” / “It can act as you everywhere. You have one try at the code.”
- screens/approve.ts:317–319: “App added” / “Now confirm on the computer too.” / “ The app joins only after that.”
- screens/approve.ts:71–72 explicitly states that an app shows a bare code, never a link.

### Missing ID (#12)
Prefix: apps/identity-site/src/ on origin/fix/unknown-id-screen.
- screens/me.ts:106 routes UnknownId to the dedicated screen, not an ordinary loading retry.
- screens/remove.ts:46–47: “It’s still on this device, but Coasys can’t find it.” / “Remove it here and make a new one.”
- screens/remove.ts:39–41 describes local removal followed by creation. It is not a recovery promise.
- screens/remove.ts:35–36 retains the ID on a network failure. An absent log is a different result.

### Desktop site
Prefix: apps/identity-site/src/ on origin/copy/recovery-phrase.
- screens/link.ts:122: “Use your ID in this browser”.
- screens/link.ts:128: “This browser can sign in as you. Your master key stays on your phone, and you can remove this browser there at any time.”
- screens/link.ts:131: “Waiting for your phone…”.
- screens/link.ts:140–145: “Is this your ID?” / “Check that your phone shows the same ID.” / “Yes, it’s mine” / “No”.
- screens/link.ts:155–158: “Type this code on your phone” / “Enter it only on your own phone. Don’t read it out to anyone.” / “Waiting for your phone…”.
- screens/link.ts:81–82: “This browser is linked” / “If you lose this computer, remove the browser on your phone.”
- screens/link.ts:179: “This code expired” / “Codes work for a few minutes. Show a new one.”
- screens/link.ts:180: “Your phone didn’t approve” / “The code was wrong, or you cancelled on your phone.”
- screens/link.ts:181: “Linking cancelled” / “This browser wasn’t linked.”

### Local apps today
WE origin/dev:
- packages/templates/cartridges/src/coasys/firstRun.ts:134: “Set up Coasys”.
- firstRun.ts:142,150–151: “Create new identity” / “Link to another device” / “Show a code to scan on a device that has your master key.”
- firstRun.ts:90: “No email or password needed.” This differs from the identity site's email check.
- firstRun.ts:158–167: “Restore with recovery phrase” / “Start now” / “Use Coasys on this computer alone. Create an identity later to share spaces.”
- packages/templates/cartridges/src/coasys/base.ts:303–306: “Link to another device”. Computer detail: “Show a code to scan on a device that has your master key.” Phone detail: “Enter the code from a computer that has your master key.”
- packages/identity-portal/src/screens.ts:428–429: “Link this {noun}” / “On your other device, go to Settings > Devices, choose Enter link and paste this link.”
- screens.ts:435–436: “This {noun} is linked” / “It doesn't have the master key, so it can't add or remove devices.”
- screens.ts:620–623: “Is this your identity?” / “If the code matches your other device, confirm on both.”
- screens.ts:629–631: “Waiting for your other device…” / “Waiting for both devices…”.
- The portal already draws a QR for a device code. window.ts and window.test.ts cover the drawing.
- This is not yet a unified phone-app entry flow. The proposed QR words must replace the older paste-link instructions.

Coasys Browser origin/main, web/src/machine/host.ts:
- :120: “Make a new identity” and “Twelve words are shown once, to write on paper. Then a page of Coasys ID opens in your browser and checks your email address”.
- :121: “Link this computer”.
- :121, changed by 3a2dc6a: “For an identity in the Coasys app on another computer: that app scans a code from here. If your identity is in the browser of your phone, this does not work yet: take “Bring one back””.
- :122: “Bring one back” / “With the twelve words you wrote down”.
- :126 exposes existing desktop master-key actions. Do not carry those actions into this phone-first proposal.
- :133: “none yet: this computer speaks only for itself”.

### Existing create and recovery behavior
identity-services origin/dev, apps/identity-site/src/:
- screens/create.ts:112–120 starts email as step 1 of 3, then shows recovery words after its token arrives.
- rotation.ts:183–186 keeps the current master key without changing the log.
- rotation.ts:189–194 changes the master key and locks out the unselected device keys.
- rotation.ts:229–237 restores the protected list and shares the current master where the existing system permits it.
The existing system can therefore contain other master holders. Phone-only custody is a product direction, not a retroactive fact about all IDs.

### Visual source
identity-services origin/dev, apps/identity-site/src/look/tokens.css:
- :15–20: navy #0d0f26, surface #1b1e45, white text, mint #4fd6a0.
- :25: coral #ff9a9a for danger.
Wireframes use these values and a system font. No fonts or external assets were copied.
