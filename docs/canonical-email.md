# One identity per address

One mailbox vouches one identity, whatever alias is typed. The key, never the address a mail goes to,
is made from a canonical form (`src/vouch/canonical-email.ts`):

| Domain | Rule |
|---|---|
| `gmail.com`, `googlemail.com` | drop `+tag`, drop dots, one domain |
| `proton.me`, `protonmail.com`, `pm.me`, `protonmail.ch` | drop `+tag`, drop `.`, `_` and `-` ([Proton](https://proton.me/support/change-username): they are "transparent", and no other account can take a variant); each domain stays apart |
| `outlook.com`, `hotmail.com`, `live.com`, `msn.com`, `icloud.com`, `me.com`, `mac.com`, `fastmail.com`, `fastmail.fm` | drop `+tag` |
| every other domain | trim and lowercase only |

Elsewhere `john+x@` can be a mailbox of its own (the domain's operator decides), and merging it with
`john@` would lock a real person out. So the rule accepts some duplicates rather than one wrong refusal.
The hourly cap per address uses the same key.

It does **not** catch: a person with several mailboxes; a domain with a catch-all; `+tag` at a company
domain, also when Google or Microsoft hosts it; country domains such as `hotmail.fr`; aliases that look
like other addresses (iCloud Hide My Email, Proton and Outlook aliases, `x@name.fastmail.com`,
`me.com` against `icloud.com`); one name on Proton's four domains (`name@pm.me` against `name@proton.me`): we
found no statement of Proton that nobody else can own the other address; disposable mail domains. An email check is a minimal check.
More can be added after the beta.

**Rows from before this rule** keep their old key, `lowercase(trim(address))`. For an address that is
its own canonical form nothing changes. An old row made with an alias (`j.ohn+x@gmail.com`) is no longer
found, so that mailbox could vouch one more identity; a check in progress with such an address answers
`expired` and is started again. The rows cannot be re-keyed, because addresses are not stored. There are
no real users yet, so dev and staging can simply be cleared (the command in coasys/ops runbooks/identity-services-keys.md, "VOUCH_SECRET: do not rotate"). Extending the
domain list later has the same effect on the addresses it newly covers.

**Order of release.** This rule must reach production before the first person checks an address there.
Without it, production would collect rows under the old key.

**Disposable domains (proposal, not built).** The list
[disposable-email-domains](https://github.com/disposable-email-domains/disposable-email-domains)
(CC0, about 12,700 domains, 187 kB, updated daily) could be a file in this repository, checked before
the send with the same `202` answer. The cost: a reviewed update every month or so, new domains that are always
missing, and a real person refused now and then without knowing why. Recommended only if the log shows abuse.
