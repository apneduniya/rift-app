# ADR-0017: Vault — Rift can use a secret but never read it

- **Status:** Proposed — scope "v1 as briefed" chosen by Adarsh (2026-10-11); product decisions pending Shaurya (see §Open)
- **Date:** 2026-10-11
- **Deciders:** Adarsh (design), Shaurya (product scope)
- **Notion record:** Vault brief (Notion, Oct 2026); reverses the "password-manager vaults off" item of RIFT-4 for logins and personal details; to be logged
- **Related:** ADR-0007 (encryption), ADR-0010 (approvals), ADR-0015 (signed links), ADR-0016 (boxes), ADR-0018 (agent browser)


> **As built (2026-10-18):** the MVP slice (children's school logins, vault service, pasted-secret scrubbing, Pause all, activity log) is recorded in [ADR-0025](0025-vault-and-school-portal-browser.md).

## Context

The Vault brief (Shaurya, Oct 2026) sets one rule: **"Rift can use a secret. Rift cannot read a secret."** A secret is a password, card number, authenticator code or ID number. It never goes in the chat, never to the AI model (in phase 1 the user's own Claude or ChatGPT plan, so this also keeps secrets away from those companies), and the user sees every item and every use, and can remove an item or pause the vault.

Evidence in the brief: Instinct refuses secrets in chat and sends one form link (32% of its users share a login; it adds authenticator codes and 1Password; card payments via Stripe Link one-time cards) but shows no proof of how it protects secrets; Town stores website logins per exact address in the portal and never checks them. Published designs that keep secrets from the model (1Password agent autofill, Skyvern, TinyFish) all use the same method: **code fills the secret; the model gets a name only.** A report says some Instinct users revoked access over account-access worries — trust is fragile.

Adarsh chose to ship the brief's version-1 scope in v1.

## Decision

### Scope (v1)

| Part | v1 | Next | Later |
|---|---|---|---|
| Logins | Add via chat link or portal; bound to one exact website; verified by one sign-in after save; ask before first use per site; remove; pause | Authenticator (TOTP) codes | — |
| Personal details | Save (ID numbers, address, etc.) and fill in forms on approved sites | — | — |
| Cards | **None.** Rift sends the merchant's payment link (or a merchant checkout handoff such as Shopify's `continue_url`); the user pays | Wallet partner one-time cards; YES per payment. Stripe Link's agent wallet pays only in the US and Canada today, so SG/IN need another partner | Spending limits |
| Bulk import | — | **Import from a password-manager export (P1)**, see §Import | — |
| Password managers | A placeholder on the Vault page | 1Password agent autofill (partner access needed; early access via Browserbase) | Bitwarden (Agent Access is alpha) |

Rift **never stores card numbers** (PCI DSS stays with a wallet partner).

### Components

```mermaid
flowchart LR
    U(["User's phone browser"]) -- "single-use link (10 min)<br/>HTTPS form POST" --> VS["vault service<br/>(own ECS service, own KMS key)"]
    VS --> VDB[("vault tables<br/>ciphertext + wrapped data key")]
    CLI["user's box<br/>(Claude Code / Codex)"] -- "MCP: vault_list, browser_fill_login(item)<br/>names only" --> TH["toolhost"]
    TH -- "fill request (item, task, origin)" --> VS
    VS -- "mTLS via boxd/vsock:<br/>secret delivered to filler" --> BV["browser VM<br/>(ADR-0018)"]
    BV -- "redacted snapshots only" --> TH
    VS --> LOG[("use log<br/>visible to user")]
```

1. **Vault service** (`apps/vault`, separate ECS service): the only component with `kms:Decrypt` on the vault key. Each item is encrypted with a per-item data key (AES-256-GCM) wrapped by KMS with encryption context `{user_id, item_id}`. Plaintext exists only in the vault service's memory and the filler inside a browser VM, for the duration of a fill.
2. **Secure form** — served from a separate origin (e.g. `vault.<rift-domain>`), opened from a single-use, 10-minute link bound to the user's WhatsApp identity (ADR-0015); no extra sign-in on the phone (the link is the credential). The website field is prefilled by Rift; the user types username and password only. The form posts directly to the vault service; the web app and agent never see the value. The page shows the proof the brief asks for: what is saved, what can read it, how to remove it.
3. **The model gets names only.** Tools: `vault_list` (names, sites, status), `vault_request_add(site)` (sends the form link), `browser_fill_login(item_id)`, `browser_fill_detail(item_id, field)`. No tool returns a secret.
4. **The filler is code** (in the browser VM, ADR-0018): it receives the secret from the vault service, checks the page's origin equals the item's saved origin (exact scheme + host), types it into the field, and discards it. The secret is redacted from screenshots, DOM text, accessibility tree, tool results and logs.
5. **Verification after save:** a browser task signs in once and tells the user if the login works (Town does not do this).
6. **Use log:** every use records item, site, time, task and reason; shown in the portal and on request in chat.
7. **Pause** stops every use with one tap (portal or chat); paused fills fail closed.

### Approval rules (deterministic)

- **First use per site asks** ("Use your School portal login for this?"); later uses on that site don't ask, unless the user set the item to "before each use" (brief recommendation, pending Shaurya).
- **The YES is checked by code, not the model:** it must come from the user's verified WhatsApp identity (or authenticated portal session), reply to exactly one open approval (approval id bound to the message), within its expiry. The model never marks anything approved (ADR-0010).
- If the site asks for an OTP or phone approval, Rift stops and asks the user (TOTP storage is "Next").

### Pasted secrets (needed regardless of the vault)

Users will paste secrets into WhatsApp. The **gateway** runs deterministic detectors on every inbound message *before* it is stored, sent to a model or written to memory:

| Detector | Method |
|---|---|
| Card numbers | 13–19 digits + Luhn |
| Singapore NRIC/FIN | pattern + checksum |
| India Aadhaar / PAN | Aadhaar 12 digits + Verhoeff; PAN pattern |
| Passport, IBAN, bank account | patterns with context words |
| OTPs / codes | "code/OTP/PIN" context + 4–8 digits |
| Passwords and API keys | "password/pwd/pin/key" context; high-entropy tokens; known key prefixes |

A hit is replaced with `[hidden: card ending 4242]`-style placeholders in everything Rift stores or sends to a model; the raw text exists only in gateway memory and is dropped. Rift asks the user to delete their message and sends the vault link. Passwords without context cannot be detected reliably; the copy says so.

### Import from a password-manager export (P1)

No consumer agent documents bulk import; only the OpenInstinct clone does, and it uploads plaintext rows to its server. Google Password Manager and Apple Passwords offer no third-party read API, so the only bulk path is a CSV the user exports (Chrome, Apple, 1Password and Bitwarden all warn it is plaintext). Rift's design ([vault-import-research.md](../research/vault-import-research.md)):

1. **Where:** in the **portal** — offered as an optional "Bring your logins" step during onboarding (the first portal visit, after Google sign-in, ADR-0015 §6) and any time on the Vault page. The agent never handles the file. If the user asks in chat, Rift replies with the portal import link (single-use, opens on desktop or phone, short expiry; one active import link per user). A file sent in chat is also accepted (item 8). Decided by Adarsh 2026-10-11.
2. **Parse in the browser:** the file never leaves the page. CSV only (JSON and 1PUX rejected); notes and TOTP columns dropped; up to 3,000 rows.
3. **Review screen, nothing selected by default:** the user ticks what Rift may use. A hard deny-list hides email and identity accounts, government-ID sites, banks/UPI/brokers and password managers. Only `https` origins; punycode-normalised; bound to the exact host; duplicates flagged via an HMAC index, never silently overwritten.
4. **Encrypt in the browser:** each selected row is encrypted to the vault service's public key (WebCrypto RSA-OAEP + AES-GCM) and uploaded; the vault service re-checks origins and re-wraps each item with KMS as above.
5. **Commit gate:** nothing is saved until a WhatsApp YES that names the count and device ("Save 23 logins from the Mac import?") — the import link is a bearer token, so this stops an attacker planting logins.
6. **Verify lazily:** imported logins are checked at first approved use, not all at once.
7. **After:** the page tells the user to delete the export file; audit event per import; one-tap "remove this import".
8. **Export file sent in WhatsApp — accepted, portal recommended next time** (Adarsh, 2026-10-11):
   - The gateway detects a password-export file (CSV headers such as `name,url,username,password`, or a password-manager export name) **before** normal handling. It never enters messages, media storage (S3), memory, the agent or any model.
   - The gateway streams the file straight to the vault service over mTLS. The vault service parses it **in memory only**, applies the same rules (https only, deny-list, notes/TOTP dropped, de-dupe, row limit), encrypts each candidate row with KMS as **pending**, and discards the file.
   - Rift sends the user a single-use review link: the same review screen as the portal import, **nothing selected by default**; nothing becomes usable until the user selects rows and gives the WhatsApp YES naming the count. Unselected pending rows are destroyed after 24 h.
   - Rift then asks the user to delete the file from their chat and phone, and says: "Next time, import in the portal — the file never leaves your browser there."
   - The gateway deletes the message on the Rift side (delete-for-me on Rift's linked device) once processed.
   - **Residual risk, accepted:** the file stays in the user's own chat and phone backups until they delete it, and a copy reaches the Rift number's primary phone. Ops rule for every Rift number's primary phone: chat backups off, media auto-download off, device encrypted, kept in a controlled location, and cleared of such files by the number runbook.
9. **Passkeys** don't export; the browser VM declines offers to create passkeys after a password sign-in.

## Consequences

- Positive: the most-requested agent capability (acting on sites without APIs) with a provable trust story; secrets never reach the user's AI provider or Rift's logs.
- Negative: requires the agent browser (ADR-0018) in v1, reversing ADR-0004's "no browser in v1"; new high-value asset (credentials and IDs) raises breach impact and compliance duties; adds weeks to v1.
- Signed-in agent can be misled by a hostile page (the brief's third hard part): mitigated by origin-bound fills, approvals for outward browser actions, and auto-review (ADR-0018).

## Open (Shaurya)

1. Cards after logins? (recommended yes — reflected above)
2. Ask first time per site, or before each use? (recommended first time, per-item override)
3. Can a user view a saved password again? (recommended no — replace or remove only)
4. 1Password in v1? (recommended no — placeholder only)

## Validation

- Tests prove: no secret in DB plaintext, logs, traces, model requests, MCP results or snapshots (canary secrets in CI); fills refused on origin mismatch; paused vault fails closed; approvals from another number or a stale approval are rejected.
- External pen test of the vault service and form before wave 1.

## References

- Notion: "Vault: logins and cards that Rift can use but cannot read" (Oct 2026)
- [1Password: credentials for browser-use agents](https://1password.com/blog/closing-the-credential-risk-gap-for-browser-use-ai-agents) · [Skyvern credentials](https://www.skyvern.com/docs/cloud/managing-credentials/credentials-overview) · [TinyFish vault](https://www.tinyfish.ai/blog/tinyfish-vault-your-web-agent-can-now-log-in-without-touching-your-passwords) · [Stripe token vault](https://stripe.com/resources/more/token-vault) · [Instinct terms](https://www.instinct.com/terms)
