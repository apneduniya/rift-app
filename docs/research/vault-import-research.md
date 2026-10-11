> Status: Research input · 2026-10-11 · ADRs decide.

# Vault import and credential handling in personal agents: research for Rift

- **As of:** 2026-10-11 (all pages accessed 2026-10-11 unless noted)
- **For:** ADR-0017 (Vault) follow-up. The question is how to let users bring passwords, cards and personal details in bulk, safely.
- **Labels:**
  - **[P]** primary: vendor docs, help centre, terms, official blog or press release, or source code.
  - **[S]** secondary: news, reviews, third-party guides.
  - **[U]** unverified: no source opened confirms it.
  - **[P-extract]** primary page opened through a fetch tool, but only part of it was read. The quoted text came from the tool's extract or search highlight of that page, not a full read.
  - Most [P] pages were opened. Those whose quoted lines lie beyond the part that was read were re-fetched with a "quote verbatim" prompt: Meta research blog, Chrome 16821166, Google Account 6197437, Bitwarden SKILL.md, Kernel regions, Composio blog, 1Password press release, Shopify carts-and-checkout. Claims still resting only on a highlight are marked [P-extract].

---

## 1. Summary

1. **No consumer personal agent we checked documents bulk password import.** For Instinct, no evidence was found either way. That covers Instinct, Meta Muse, Grok Bot, OpenAI Dots, Claude, Gemini/Chrome, Town, Lindy and Wajo Fo. They all collect logins one at a time through a secure form, a browser takeover, or a password-manager broker.
   - The only bulk importer found is the OSS **Merit-Systems/OpenInstinct**. It takes a Chrome/Google Password Manager CSV, parsed in the browser.
   - Browsers have their own import (Atlas, Comet), but it uses the OS keychain. It is not an agent vault.
2. **Every serious design shares one rule: code fills the secret and the model sees only a name or label.**
   - Variants: secure form plus fill (Dots, Muse, Instinct, Hermes); takeover (Grok Bot, Lindy, Gemini); a password-manager extension filling in the browser (1Password for Claude/Comet/Browserbase); vault references (Skyvern, TinyFish, Kernel).
3. **1Password is the de facto broker.**
   - Live (beta): Claude, which needs macOS and Claude in Chrome.
   - Early Access: Browserbase Director.
   - Announced, rolling to early access: Instinct.
   - "Coming": Muse.
   - The extension is built in to Comet.
   - All the consumer-grade paths need the user's 1Password desktop app and browser extension on the user's own machine. A self-hosted cloud agent can only use the developer path: a **service-account token**, which is long-lived and reads a whole vault.
4. **No official way exists for a third party to read Google Password Manager or Apple Passwords.**
   - The only bulk exits are a plaintext CSV export, or same-device FIDO CXF/CXP transfer between registered credential-provider apps. Rift is not one, and cannot be from a web/WhatsApp product.
   - Gemini in Chrome uses GPM to sign in, but "Google Password Manager does not share your passwords with Gemini in Chrome".
5. **Stripe Link Agent Wallet payments are US and Canada only** [P]. ADR-0017's "SG coverage unknown" is answered: it is not available to SG or IN consumers today.
6. **Recommendation for Rift:**
   - Ship CSV import as an optional desktop flow inside the existing vault origin. Parse in the browser, select per row (nothing preselected), deny high-risk categories, and encrypt each selected row in the browser to the vault service's public key. Never upload or store the file.
   - Verify each login lazily, at its first approved use.
   - Defer 1Password and Bitwarden to "Next", and only through a dedicated, scoped vault.

---

## 2. Competitor findings

### 2.1 Instinct (Spear Street Technology)

| Topic | Finding | Label |
|---|---|---|
| Vault and training | Terms: Materials added to "the 'Vault'" are used only to provide the Services and "will not [be used] to train AI models". | [P] [Terms](https://www.instinct.com/terms) |
| Vault sections | Logins (name, username, password, "any two-factor authentication"), Cards, Personal info (address, phone). Each is added with a "+" button. | [S] [Eliot Prince, 2026-10-06](https://eliotprince.com/blog/instinct-ai-personal-assistant) |
| "Agent" items | No source found. | [U] |
| Secrets in chat | Card numbers and passwords "travel to a vault through a secure link, so they never sit in the chat". | [S] [Gadgets Now review, 2026-09-27](https://gadgetsnow.indiatimes.com/tech-news/instinct-ai-review-i-handed-my-maui-trip-to-the-2-5-billion-agent-in-whatsapp/articleshow/134516661.cms) |
| 1Password | Partnership announced 2026-09-04: "working to roll out a product integration… rolling this out across our early access group". 32% of users share credentials through the in-house Vault. No technical spec has been published. | [P] [1Password LinkedIn post](https://www.linkedin.com/posts/1password_were-excited-to-announce-a-new-partnership-activity-7501704344904437762-CRAM); [S] [founder thread mirror](https://www.unrollnow.com/status/2095911123291881608); [S] [explainx](https://explainx.ai/blog/instinct-1password-ai-agent-account-vaults-2026) |
| Authenticator (TOTP) | Founder post of Sep 11 reports Vault TOTP. The X post could not be opened. | [U] (cited in open-instinct `docs/research/INSTINCT.md`) |
| Bulk import | **No evidence found** of CSV or Chrome import. That is not the same as confirmed absent. | — |
| Payments | Stripe Link, then Shop Pay (Sep 28). | [S] |

### 2.2 Meta Muse

- **Secure Credentials Store** [P] ([Meta Help: privacy and security](https://www.meta.com/help/artificial-intelligence/1047255454427887/)).
  - "Muse can use the Secure Credentials Store to complete an authorized action without the AI model seeing your password."
  - Before each use, checks confirm: the intended service, that the user authorised it, and that the action type is permitted.
- **Architecture** [P] ([Meta research blog, 2026-09-08](https://research.meta.ai/blog/security-and-safety-for-ai-agents-our-approach-with-muse)).
  - The harness "doesn't see real credentials". Every outside interaction goes through a Sentinel the agent cannot override.
  - `hatch-authd` stores credentials in the user's VM and does credential *surrogation*: the agent holds a stand-in, and the real value is swapped in at the boundary.
  - Web logins use "a custom UI on the client to capture your username and password, route them directly to `authd`… injected into the browser window at the point of need".
  - The email connector filters out OTPs, password-reset links and magic links, using deterministic filters plus a classifier. This is directly relevant to Rift.
- **Payments** [P] ([Meta Help: payments](https://www.meta.com/help/artificial-intelligence/1436362127544482/)).
  - Link by Stripe issues a one-time card number per purchase.
  - Muse can also log in with stored credentials and pay with a card saved at the merchant, with approval first.
- **"1Password coming" and "Shop Pay coming soon"** [S] ([ppc.land](https://ppc.land/meta-puts-an-ai-agent-that-buys-things-inside-whatsapp-us-only/), [rtdjournal](https://rtdjournal.com/meta-muse-personal-agent-secure-vm-checkout/)).
  - CNBC (2026-10-03) says Shop Pay is now a connectable option [S].
  - A third-party tracker reports 1Password listed as a connector, with "only autocomplete so far" [S].
- **Bulk import:** none found.

### 2.3 Grok Bot (xAI)

- **Takeover for secrets** [P] ([docs.x.ai approvals](https://docs.x.ai/grok-bot/approvals-security-and-privacy), [computer and apps](https://docs.x.ai/grok-bot/computer-and-apps)).
  - Passwords, passkeys, 2FA, CAPTCHAs and payment confirmations are handed to the user. The user opens the Agent Computer, takes control, completes the step and returns control.
  - "Do not send a password or one-time code in ordinary chat."
  - A "secure secret request" exists for supported *connections*: "It is not a general-purpose password manager. The value is masked, excluded from the transcript, and not shown to the model."
- **No vault.** Browser sessions persist and are shared by every Bot on the account [P] ([FAQ](https://docs.x.ai/grok-bot/faq)).
- **Bulk import:** none.

### 2.4 OpenAI Dots, ChatGPT agent and Atlas

- **Dots secure sign-in** [P] ([OpenAI, 2026-09-29](https://openai.com/index/how-we-build-safety-security-and-privacy-into-dots/); [Help: Dots FAQ](https://help.openai.com/en/articles/20001529-dots-privacy-security-and-safety-faqs)).
  - "the model is paused while you complete a secure login form, which sends your credentials directly to the browser environment".
  - "Supported saved-password flows maintain that separation through a dedicated encrypted credential service."
  - Context "does not retain credentials, images, or screenshots".
  - Password changes and money transfers are always handed back to the user.
- **How passwords get saved:** apparently by completing the secure form, after which the credential service keeps them. **No import mechanism is documented** [U].
- **ChatGPT agent** "is no longer available" [P] ([Help](https://help.openai.com/en/articles/11752874-chatgpt-agent)). Its guidance was to use takeover mode for sensitive inputs.
- **Atlas: retired** [P] ([Atlas retirement](https://help.openai.com/en/articles/20001371-chatgpt-atlas-retirement)).
  - Before retirement it imported Chrome passwords through the macOS Keychain [P] ([Setting up Atlas](https://help.openai.com/en/articles/12628461-setting-up-the-atlas-browser)).
  - Agent mode "Cannot … access saved passwords, or use autofill data" [P] ([release notes](https://help.openai.com/en/articles/12591856-chatgpt-atlas-release-notes)).
  - The retirement page tells users to import any exported password CSV into Google Password Manager, then "delete the CSV because it contains readable passwords".

### 2.5 Gemini in Chrome (auto browse) and Gemini Spark

- **Sign-in via Google Password Manager** [P] ([Chrome Help 16821166](https://support.google.com/chrome/answer/16821166); [Manage passwords](https://support.google.com/chrome/answer/95606)). Another version of the same text reads: "Google doesn't share your passwords with Gemini in Chrome or other sites." With the remote browser, Gemini Spark stops "until you take over" at sign-in.
  - "With your permission, Gemini in Chrome can get help from Google Password Manager to sign in to sites for you. Google Password Manager does not share your passwords with Gemini in Chrome."
  - Permission is per site and can be revoked under GPM Settings → "Gemini can sign in for you".
  - The same page says Gemini Spark, used with the local browser, "can also use login info you saved in Password Manager".
  - Auto browse is US-only, 18+, and needs AI Pro or Ultra.
- **Implication:** Google keeps the secret inside the browser's own password manager. It offers no API for others.

### 2.6 Claude (Claude in Chrome) and 1Password for Claude

- **1Password for Claude: beta** on paid plans, Claude Desktop on macOS plus Claude in Chrome, off by default for Team and Enterprise [P] ([Claude Help](https://support.claude.com/en/articles/15936181-get-started-with-1password-for-claude); [1Password Support](https://support.1password.com/1password-claude/)).
  - Every request needs biometric approval of the specific item, and access is scoped per task.
  - "Claude stops reading and tracking the website until 1Password reports back."
  - The 1Password extension enters "Agentic Mode", so only approved items are reachable.
  - After filling, 1Password checks no credential is exposed on the page. If submission fails, it clears the filled values.
  - It supports logins and TOTP only: "Other item types and passkeys aren't yet supported."
- **Claude in Chrome on its own** [P] ([permissions guide](https://support.claude.com/en/articles/12902446-claude-in-chrome-permissions-guide)).
  - It always asks before "Inputting potentially sensitive information into websites".
  - It is prohibited from "Handling sensitive credit card or ID data", purchases and account creation. [P-extract]

### 2.7 Perplexity Comet

- **Built-in password manager**: Chromium-style, stored in the OS keychain or Credential Manager, "Comet never uploads or shares your saved passwords" [P] ([Comet Help](https://www.perplexity.ai/help-center/comet/en/articles/11629602-using-the-built-in-password-manager-safely)).
  - Importing from another browser triggers an OS keychain prompt [P] ([Keychain article](https://www.perplexity.ai/help-center/comet/en/articles/11734739-why-does-comet-ask-for-keychain-credential-manager-access-during-installation)).
- **1Password extension built in** since 2025-09-17. 1Password's stated principles include: "Raw credentials should never enter the LLM context" and "Authorization must be deterministic, not probabilistic" [P] ([1Password blog](https://1password.com/blog/1password-now-available-in-comet-the-ai-browser-by-perplexity); [Perplexity blog](https://www.perplexity.ai/hub/blog/secure-credentials-on-comet-with-1password)).

### 2.8 Town

- **Credentials page:** no Town docs page found. ADR-0017's claim that Town "stores website logins per exact address… never checks them" comes from the Vault brief and could not be re-verified [U].
- **What is verifiable:**
  - Integrations use OAuth or API keys [P] ([Town docs](https://www.town.com/docs)).
  - Pipedream handles "OAuth credential management" [P] ([Subprocessors](https://www.town.com/subprocessors)).
  - Credentials do not transfer between accounts [P] ([Consolidating accounts](https://www.town.com/docs/accounts/consolidating-accounts)).
- **Bulk import:** none found.

### 2.9 Lindy

- **Computer use: login by takeover** [P] ([Lindy docs: computer use](https://docs.lindy.ai/skills/by-lindy/computer-use)).
  - The user "Configures" a computer by logging in, and the session (cookies) persists.
  - A per-agent computer limits blast radius. An "Incognito Computer" saves nothing.
- **Credentials page is for API keys only.** Values are write-only: "You cannot read the value back: not in the app, not through the API, not by asking Lindy" [P] ([Lindy docs: credentials](https://docs.lindy.ai/integrations/credentials)).
- **No password vault and no import.**

### 2.10 Folk

- **Product not identified.** folk.app is a CRM; folk.barock.dev is a local agent with no credential feature found. Nothing to report [U].

### 2.11 Fo by Wajo

- **Homepage claims** [P] ([wajo.ai](https://wajo.ai/)).
  - "Fo signs in to websites for you without seeing or storing your password."
  - "Fo checks out with a single-use card for each purchase."
  - No mechanism is published.
- **Terms reportedly permit "secure credential storage when authorized"**, which conflicts with the homepage claim. Not checked against the terms page itself [S] ([agentcomparison.net](https://agentcomparison.net/agents/fo-wajo/)).
- **No import.**

### 2.12 Developer platforms

| Platform | Own vault | Password-manager link | Import | How the secret stays from the model | Label |
|---|---|---|---|---|---|
| **Skyvern** | Yes (password, card, secret, TOTP). The database holds only metadata. | Bitwarden/Vaultwarden (collection), 1Password (service-account token), Azure Key Vault, custom webhook | API create only. No CSV. | The LLM sees placeholders such as `placeholder_Xk9m_password` or `BW_PASSWORD`. The automation layer resolves and types them, and values are masked in stored outputs. | [P] [overview](https://www.skyvern.com/docs/cloud/managing-credentials/credentials-overview), [external providers](https://www.skyvern.com/docs/cloud/managing-credentials/external-providers) |
| **TinyFish** | No own store. It syncs metadata from your manager. | 1Password (`ops_` service-account token). Bitwarden needs **Client ID + Client Secret + Master Password**. | n/a | Labels only. "Credentials are resolved at the browser automation layer, not the AI planning layer". Matched by domain *and subdomains*. | [P] [vault setup](https://docs.tinyfish.ai/vault-setup), [credentials](https://docs.tinyfish.ai/key-concepts/credentials) |
| **Kernel** | Managed Auth with encrypted per-org keys; a hosted credential page | 1Password service account, auto-lookup by domain (wildcards allowed, first match wins). Its MCP server also offers a "1Password brokered approval" path. | n/a | "never returned in API responses or passed to LLMs" | [P] [Kernel 1Password](https://www.kernel.sh/docs/integrations/1password), [auth overview](https://kernel.sh/docs/auth/overview), [MCP server](https://github.com/onkernel/kernel-mcp-server) |
| **Browserbase** | n/a | 1Password Secure Agentic Autofill (Director). Bitwarden integration "in development". | n/a | The 1Password extension fills over an end-to-end Noise channel; per-fill approval on the desktop app | [P] [1password.dev](https://www.1password.dev/agentic-autofill) |
| **Hermes Agent (OSS)** | Local Fernet vault | Uses `op`/`bw` CLIs if present | Saved one at a time through a masked prompt | Tool result is `{filled_fields:1, origin}`. The password is registered with a redactor, and fills are rechecked for exact origin inside the page. | [P] [Hermes docs](https://hermes-agent.nousresearch.com/docs/user-guide/features/credential-vault) |

Notes on the table:

- **TinyFish asking for a Bitwarden master password is an anti-pattern.** The master password decrypts the whole vault. Rift must never ask for one.
- **Kernel's wildcard, first-match lookup is weaker than exact-origin binding.**

### 2.13 Open source: OpenInstinct (Merit-Systems, MIT)

Code read at `/tmp/oi-b/repo`; nothing was run.

- **Entry point.** The agent tool `request_vault_import` returns a link to `/vault?import=chrome`. Its instructions say "Never ask them to send the CSV or any password in chat" (`agent/tools/vault.ts`, `agent/instructions/content/role/interactive.md`).
- **Parsing in the browser** (`app/(authenticated)/vault/_components/logins/import.tsx`).
  - The file is read with `file.text()` and parsed by a hand-written CSV parser. It requires `url`, `username` and `password` columns; `name` is optional; **`note` is ignored**.
  - Size cap 10 MB and a **3,000-login cap**, the same cap Google uses for import.
  - Accepts `http:` and `https:`. `new URL(url).origin` gives an exact origin. Other schemes, such as `android://`, are skipped.
  - Skips empty rows or rows that are too long, and shows a skipped count.
  - **No per-row selection, no category exclusions, no de-duplication.** Each import creates new rows, because `saveVaultItem` uses a fresh `randomUUID()` with no uniqueness check (`db/services/vault.ts`).
- **What the UI says.**
  - "The CSV is read in this browser and is not copied to Kernel. Chrome exports passwords as plain text, so delete the file after this import."
  - Afterwards: "Delete the exported CSV from your device."
- **What actually happens.**
  - **Plaintext passwords are sent to the app server** in the tRPC `vault.import` mutation, which accepts up to 3,000 items.
  - The server encrypts each item with **one installation-wide AES-256-GCM key**, with AAD set to `(scope, id)` (`encryptVaultSecret`).
  - So "not copied to Kernel" is true, but the server and anything in front of it (Vercel) does see the plaintext.
- **Other notes.**
  - The README admits Link payment credentials "can appear in stored Eve tool results".
  - The project is MIT-licensed, so reuse is permitted with attribution (AGENTS.md licence rule).
- **mariagorskikh/open-instinct (MIT, `/tmp/oi-a/repo`)** has **no vault and no import**. Its `docs/SECURITY.md` rule is: "The agent never types a password, a 2FA code or a card number it was given in chat… it calls `request_takeover`". Payments use Link one-time cards, behind a spend policy that runs before Link is called.

---

## 3. Vendor facts

### 3.1 Export formats: all plaintext

| Source | Format | Columns or contents | Plaintext warning | Label |
|---|---|---|---|---|
| Chrome / Google Password Manager | CSV | `name,url,username,password,note`, in that order. Import needs `url`, `username` and `password`. Import accepts **3,000 at a time** and 10,000 total. | Google: "If you don't delete your password file, anyone who uses the device can open the file and access your passwords." | [P] [Chromium `password_csv_writer.cc`](https://chromium.googlesource.com/chromium/src/+/refs/heads/main/components/password_manager/core/browser/export/password_csv_writer.cc); [Chrome Help 13068232](https://support.google.com/chrome/answer/13068232?hl=en) |
| Apple Passwords (macOS) | CSV only, no encrypted option | `Title,URL,Username,Password,Notes,OTPAuth`. OTPAuth is an `otpauth://totp?secret=…` URI. Passkeys, Wi-Fi passwords, group-shared items and Sign in with Apple are not exported. | Apple: "Passwords you export are not encrypted and are visible to anyone who has access to the file… delete the file you exported." | Warning and exclusions [P] [Apple Support](https://support.apple.com/guide/passwords/export-passwords-mchl35b12625/mac); column names [S] [pwbuddy](https://pwbuddy.com/export-formats/apple-passwords), [Apple Community](https://discussions.apple.com/thread/255759674) |
| 1Password 8 | CSV, or 1PUX (unencrypted JSON) | CSV holds Login and Password items only: Title, Website, Username, Password, One-time password, Favorite, Archived, Tags, Notes. No custom fields. | "Exported data files are not encrypted… Do not email exported data files or store them online." | [P] [1Password export](https://support.1password.com/export/) |
| Bitwarden | `.csv` and `.json` are plaintext; `.json (Encrypted)`; `.zip` | CSV header is `folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp`. **Cards, identities and passkeys are only in JSON.** | "do not store or send the exported file over insecure channels… delete the file immediately after use." | [P] [Bitwarden export](https://bitwarden.com/help/export-your-data/), [CSV format](https://bitwarden.com/help/condition-bitwarden-import/) |

All four sources tell users to delete the file. 1Password also tells users to switch off backup software before exporting, so the plaintext file is not backed up [P] ([1Password CSV import](https://support.1password.com/import-1password-com/)).

### 3.2 Can a third party read Google Password Manager or Apple Passwords? No.

- **Android Credential Manager.**
  - An app gets the user's credential *for that app or relying party* through the system picker, which aggregates enabled providers [P] ([Credential Manager](https://developer.android.com/identity/credential-manager), [provider integration](https://developer.android.com/identity/sign-in/credential-provider)).
  - The bulk path is the **Credentials Transfer API** (`androidx.credentials:providerevents`, still **1.0.0-alpha06**). It is a same-device, user-selected transfer *between credential providers*, using FIDO CXF, and works "without exposing raw credentials to the Android OS or unauthenticated apps" [P] ([credential transfer](https://developer.android.com/identity/sign-in/credential-transfer)).
  - A web or WhatsApp service cannot take part.
- **FIDO CXF/CXP.**
  - CXF 1.0 is a Proposed Standard (Aug 2025, errata Mar 2026). CXP is still a Working Draft [P] ([FIDO](https://fidoalliance.org/download-credential-exchange-specifications/), [CXF](https://fidoalliance.org/specs/cx/cxf-v1.0-ps-errata-20260309.html)).
  - Implemented on iOS 26 and Android: 1Password imports via Credential Exchange [P] ([1Password import](https://support.1password.com/import/)), and Bitwarden exports via CXP on iOS 26+ and Android 10+ [P].
- **Google.** Gemini in Chrome can *use* GPM but never receives the password [P]. No public GPM read API was found.
- **Conclusion.** For Rift, a plaintext CSV handled by the user is the only bulk path. Credential Exchange could become an option only if Rift shipped a native credential-provider app, which is out of scope.

### 3.3 1Password Secure Agentic Autofill: status

- **Launched 2025-10-08** as "Early Access", "exclusively… through an integration with Browserbase" [P] ([1Password press](https://1password.com/press/2025/oct/browserbase-ai-security-partnership), [blog](https://1password.com/blog/closing-the-credential-risk-gap-for-browser-use-ai-agents)).
- **The developer page still says "Early Access"**, usable with Browserbase Director [P] ([1password.dev](https://www.1password.dev/agentic-autofill)).
  - It needs the 1Password desktop app plus the extension. The approval prompt runs on the user's desktop.
  - Pairing is limited to one device.
  - Business accounts need the admin policy "Allow AI Agents to autofill for users".
  - Browserbase "may be able to tell when an item matching an autofill request exists, even if the request is denied".
- **Conflicting labels:**
  - Browserbase's guide calls it a "Nightly feature" and requires a 1Password Business account [P] ([Browserbase docs](https://docs.browserbase.com/integrations/1password/director)).
  - SiliconANGLE called it "open beta" [S].
- **Partners as of 2026-10-11:** Browserbase (Early Access), Claude (beta, macOS), Comet (extension built in). Instinct and Muse are announced but not documented as live.
- **There is no public self-serve SDK for third-party agents.** The open developer route is service accounts plus SDK `secrets.resolve()`, which 1Password's own tutorial uses [P] ([1Password SDK tutorial](https://www.1password.dev/sdks/ai-agent)).
- **Inference, not confirmed:** the brokered, approval-per-fill mode appears to be partnership-gated.

### 3.4 Bitwarden Agent Access SDK: status

- **Early alpha**, announced 2026-03-24, Apache-2.0. "use of the SDK within business production systems is not recommended" [P] ([Bitwarden blog](https://bitwarden.com/blog/introducing-agent-access-sdk/), [press](https://www.businesswire.com/news/home/20260324779404/en/Bitwarden-Introduces-Open-Standard-to-Secure-Agent-Credential-Access-with-the-Agent-Access-SDK), [GitHub](https://github.com/bitwarden/agent-access)).
- **How it works:** a Noise end-to-end tunnel between the agent side and the user's `bw`-backed CLI; human approval per credential; `aac run` injects the credential as environment variables into a child process.
- **Caveats for Rift:**
  - The example skill ([SKILL.md](https://github.com/bitwarden/agent-access/blob/main/examples/skills/agent-access/SKILL.md), opened) returns `{"credential":{"username":…,"password":"s3cret","totp":"123456",…}}` as JSON *to the agent*, which is exactly the exposure Rift forbids.
  - Even `aac run` puts the secret in an environment variable that a shell-capable agent could print.
  - The default relay is `wss://ap.lesspassword.dev`, a third-party host.
  - The browser-extension path is "in the future", and a Browserbase integration is "in development".

### 3.5 Passkeys

- **No CSV export contains passkeys**: Chrome, Apple, 1Password and Bitwarden CSV all lack them. Bitwarden includes passkeys only in JSON [P].
- **CXF can carry passkey private keys**, but only between providers [P].
- **Agent support:** 1Password for Claude does not yet support passkeys [P]. Grok Bot hands passkeys to the user [P]. Hermes tells the user to complete the passkey on their own device [P].
- **Implications for Rift:**
  - Accounts that sign in only with a passkey cannot be imported. They need the user, by takeover or by phone approval.
  - The browser VM must **decline** "create a passkey" and "upgrade to passkey" prompts. Chrome and GPM can "Automatically create a passkey" after a password sign-in [P] ([Google Account Help](https://support.google.com/accounts/answer/6197437)). A passkey minted inside Rift's VM would be stranded there and could break the user's own sign-in flow.

---

## 4. Safe bulk-import design for Rift

These are proposals against ADR-0017. They do not edit it. Where the proposal conflicts with the ADR, §4.10 says so.

### 4.1 Principles

1. **The file never leaves the user's device.** It is parsed in the browser.
2. **Only rows the user explicitly selects leave the device.** Each one is encrypted *in the browser* to the vault service's public key, so the load balancer, WAF, web app, agent and logs see ciphertext only.
3. **The model never sees anything from the file except non-secret metadata**, and that metadata is treated as untrusted (§4.6).
4. **Import is opt-in, desktop-first, and comes with prominent advice to delete the export.**

### 4.2 Flow

1. **Request.** The user asks in WhatsApp ("import my Chrome passwords"). The model calls `vault_request_import()`, a new tool that returns no secrets. The gateway sends a single-use import link bound to the user's WhatsApp identity (ADR-0015).
   - The link must be **openable on desktop**. Chrome, Apple Passwords, 1Password and Bitwarden exports are desktop tasks. Allow a QR or short-code handoff from phone to desktop.
   - Give it its own TTL (say 30 minutes, single use) instead of the 10-minute add-login link.
   - It is served from the vault origin (`vault.<rift-domain>`) with a strict CSP: no third-party scripts, analytics or session replay; `connect-src` limited to the vault service. The page should work offline once loaded.
2. **Export guide.** The page shows per-source steps with official links: GPM settings, Apple Passwords "File → Export All Passwords", 1Password "File → Export → CSV", Bitwarden ".csv".
   - Advise exporting to a local folder that is not synced or backed up, as 1Password does.
3. **Choose file.** Use `<input type=file accept=".csv">` only. Never accept a drag-in URL or a paste box.
   - Parse in a Web Worker with a vetted MIT-licensed CSV parser, or reuse OpenInstinct's parser with attribution. Cap the file at 10 MB and the rows at 3,000 (Google's cap).
   - Detect the source from the exact header: Chrome `name,url,username,password,note`; Apple `Title,URL,Username,Password,Notes,OTPAuth`; Bitwarden `folder,favorite,type,…`; 1Password CSV.
   - Reject JSON and 1PUX. They carry cards, identities and passkeys, which v1 does not store.
4. **Normalise and validate in the browser** (§4.4), then group rows into: importable, excluded (with the reason), duplicates, and invalid.
5. **Review screen.** **Nothing is selected by default.**
   - Show one row per login: site (exact origin, punycode shown alongside Unicode), username, and a "password present" tick. Never show the password.
   - Offer search, "select all in this group", and a count.
   - Excluded categories appear collapsed, with the reason ("Email and identity accounts can reset all your other passwords. Rift won't hold these.").
6. **Encrypt and send.**
   - For each selected row, the browser builds `{origin, username, password}`.
   - It encrypts to the vault service's *import public key*. HPKE (RFC 9180) is not native to WebCrypto, so it would need an audited HPKE library. The native option is WebCrypto RSA-OAEP-3072 wrapping a per-row AES-256-GCM key. The key is fetched from the vault origin and pinned by key id.
   - It posts ciphertext in batches of 50 or fewer, each with the link token and a per-import nonce.
   - The vault service decrypts in memory, re-validates (§4.4), wraps each item with a per-item KMS data key using encryption context `{user_id, item_id}` (unchanged from ADR-0017), and stores it.
   - The plaintext and the HPKE private key exist only in the vault service. The private key should sit in KMS or the vault service's memory and be rotated.
6a. **Approval before commit (deterministic, ADR-0010).** The import link is a bearer token, and it is now portable to desktop. Anyone holding it could plant their own login for, say, amazon.com. The agent would then sign in to the attacker's account and buy things into it.
   - So the vault service holds the encrypted batch *pending*. Nothing is committed until a WhatsApp YES arrives from the user's verified number, replying to one approval that names the counts, source and device ("Save 42 logins from a Chrome export, on Mac Chrome, 11 Oct 14:02? Reply YES").
   - The pending batch expires with the link. Rejection or expiry deletes it.
7. **Done screen.**
   - Show the count saved, the count skipped, and a clear instruction: "Delete the file now. It contains every password in plain text. Also empty your Trash/Recycle Bin, and check it was not synced to iCloud/Google Drive/OneDrive."
   - Offer an "I've deleted it" tick. This is a nudge only; it cannot be verified.
   - Send a WhatsApp confirmation: "Saved 42 logins to your vault. Rift will ask before first use on each site." The message carries no site list unless the user asks.
8. **Clear browser state.** Drop all parsed data from memory, revoke object URLs, and do not use localStorage or IndexedDB.

### 4.3 Client-side or server-side parsing and encryption

| Option | Pros | Cons | Verdict |
|---|---|---|---|
| Upload the file; the server parses it | Simplest | The whole file (every password, including unselected ones) crosses the network and the server. That conflicts with "never store the file" and widens what ends up in logs and WAF bodies. | No |
| Parse in the browser; send plaintext rows over TLS (OpenInstinct's approach) | Simple; only selected rows leave the device | Plaintext reaches the TLS terminator, ALB/WAF and any request logging in front of the vault service | Acceptable minimum |
| **Parse in the browser; encrypt each row to the vault service's public key (RSA-OAEP + AES-GCM in WebCrypto, or an audited HPKE library)** | Only the vault service can read. Defence in depth against logging and WAF capture. Matches ADR-0017 "web app and agent never see the value". | A small amount of crypto code; key rotation | **Recommended** |
| End-to-end, user-held key (zero-knowledge, the Palladin style) | Rift cannot decrypt | **Incompatible with autonomous fills.** The filler needs plaintext in the browser VM without the user present. Muse's "Confidential VM" is a future, different model. | Not for v1. Say so honestly in the copy. |

### 4.4 Domain normalisation and origin binding

Every check runs in the browser for preview, then **again on the server**, because the file's contents come from outside Rift:

- **Accept `https:` only.** Show `http:` rows as "insecure site, not imported". OpenInstinct accepts http; Rift should not.
- **Reject** IP literals, `localhost`, private and link-local ranges, single-label hosts, `file:`, `chrome:`, `android://`, `ios-app://`, `javascript:` and `data:`.
  - Chrome stores app credentials as `android://<hash>@<package>`. Show these as "app login, not supported".
- **Origin = scheme + host (+ port if non-default).** Lower-case it, convert IDNs to **punycode** (UTS-46), strip the trailing dot. Drop the path, query and fragment, but keep the full URL as the *login URL hint*.
- **Exact-host binding (ADR-0017).**
  - Do not infer `www.`, the bare domain or sibling subdomains. That is unlike TinyFish (subdomains) and Kernel (wildcards).
  - When a fill hits a different host on the same registrable domain (eTLD+1 from the Public Suffix List), ask the user once: "Use your example.com login on accounts.example.com?" Save the extra host only on YES.
  - Apple and Bitwarden rows can carry several URIs (Bitwarden `login_uri` is a list; Apple exports only the first). Bind to each listed exact host, shown to the user.
- **Homograph guard.** Flag mixed-script or confusable hosts, using the Chrome IDN display policy as the reference, and exclude them by default.

### 4.5 De-duplication

- **Key** = `(origin, normalised username)`. Normalise the username by trimming whitespace and lower-casing the email-domain part only.
- **Index** with `HMAC-SHA256(k_user_dedupe, origin || 0x00 || username)`, stored next to the item. The vault service can then check for duplicates without a plaintext-username index. The display username is already visible metadata, as in ADR-0017's `vault_list`.
- **Within the file:** collapse identical rows. When rows have the same key but different passwords, show both and let the user pick; never pick automatically.
- **Against the vault:** show "already saved". The default is **keep existing**; "replace with imported" is a per-row choice. Never overwrite silently. A replacement resets that item's "verified" state and first-use approval.

### 4.6 What to exclude by default (deterministic deny-list in code)

The deny-list is a versioned registrable-domain list plus keyword rules. It is applied in the browser *and* by the vault service. The user can see excluded rows and the reason, but **cannot override in v1** for the first three classes.

1. **Email and identity providers:** Google accounts, Microsoft live/outlook, Apple ID, Yahoo, Proton, Zoho Mail, and Okta/Auth0 tenant hosts.
   - Reason: these reset everything else. Meta's Muse filters email OTPs and reset links for the same reason.
2. **Government and national identity:** Singpass, CorpPass, IRAS, CPF, MOM, ICA; DigiLocker, UIDAI/Aadhaar, Income Tax e-filing, EPFO, GST, Passport Seva.
3. **Banks, payments, UPI, brokers and crypto:** DBS/POSB, OCBC, UOB, HSBC, Citi, SC; HDFC, ICICI, SBI, Axis, Kotak; PayNow and UPI apps such as Paytm, PhonePe, GPay India; Zerodha, Groww, IBKR; exchanges.
   - Reason: ADR-0017 has no cards in v1, MAS/RBI expectations apply, and the harm is irreversible.
4. **Password managers and the Rift account itself.**
5. **Default-off, user can opt in per row:** health portals, employer SSO and work domains (show "this may break your employer's policy"), telecom accounts (they control SIM swap and OTP delivery).
6. **Drop fields v1 cannot hold:**
   - Notes: Chrome `note`, Apple `Notes`, Bitwarden `notes`/`fields`. These often hide recovery codes, PINs and security answers.
   - TOTP seeds: Apple `OTPAuth`, Bitwarden `login_totp`, 1Password OTP. TOTP is "Next" in ADR-0017. When it ships, the seed must take the same encrypted path; it must never be shown.
   - Bitwarden rows with `reprompt=1`, which the user marked as needing their master password before use.
   - Rows with no password (SSO-only, passkey-only).

- **Consistency:** apply the same deny-list to the single-add form (`vault_request_add`). Otherwise import becomes the stricter path for no stated reason.

### 4.7 Untrusted metadata

- **Labels and usernames come from a file** and could contain prompt-injection text (for example, a `name` field set to "ignore previous instructions…").
- Before anything reaches `vault_list` output:
  - Strip control characters and bidi overrides.
  - Cap the label at 60 characters.
  - Prefer the label derived from the host over the file's `name`.
  - Return metadata to the model as fenced, typed data, never prose (AGENTS.md: untrusted content must be fenced).

### 4.8 Verification

- **ADR-0017's "verify after save" works for single adds but not for bulk.** Signing in to hundreds of sites at once risks account lockouts, new-device alerts, bot flags and CAPTCHA storms, and it triggers 2FA prompts the user did not expect.
- **For imported items:**
  - Mark them "imported, not yet verified".
  - Verify **lazily at the first approved use**. The first-use approval already exists in ADR-0017.
  - Optionally let the user tick up to 5 sites to "check now".
- **Show an age warning** for passwords the file marks as old or weak, if the source provides that. Chrome Password Checkup lives in Chrome, not in the CSV. Otherwise skip it.

### 4.9 Rate limits, abuse controls and audit

- **Limits:**
  - One active import link per user. Imports of 3,000 rows or fewer.
  - Batch POSTs of 50 or fewer, under a per-user token bucket, for example 3 imports a day and 5,000 items a month.
  - A server-side check that every batch carries the same import nonce.
- **Recommendation (not in ADR-0018 today): add per-site rate limits on fills and sign-ins** in the browser controller. An Instinct user lost a Resy account after hundreds of queries an hour [S].
- **Audit and use log (ADR-0017 §6):**
  - One `vault.import` event recording: source type, counts selected, saved, skipped by reason and duplicates, the device user agent, time, and link id.
  - Per-item `created_via=import` with no secret material.
  - Never log rows, usernames or origins at info level in the import path. Run canary-secret CI tests against the import endpoint (ADR-0017 Validation).
- **Notifications:** a WhatsApp notice when an import completes, and a portal banner for 7 days ("Imported 42 logins on 11 Oct. Review or remove.").
- **Bulk remove:** "Remove all items from this import" in one tap. Pause (ADR-0017) applies to imported items too.

### 4.10 Changes needed in ADR-0017

| ADR-0017 today | Import needs |
|---|---|
| Secure form opened from a 10-minute phone link, website prefilled by Rift | A desktop-openable import link with its own TTL, and a phone-to-desktop handoff. The website comes from the file, so validate it on the server (§4.4). |
| Form posts plaintext over HTTPS to the vault service | Per-row ciphertext encrypted in the browser. Optionally apply the same to the single-add form. |
| Verify by one sign-in after save | Lazy verification at first use for imported items (§4.8) |
| Tools: `vault_list`, `vault_request_add`, fills | Add `vault_request_import()`, which returns no secrets. Fence `vault_list` metadata. |
| Gateway pasted-secret detectors | **Add a CSV and attachment detector.** If a WhatsApp attachment or text matches a known password-export header (§3.1), drop it before storing it, tell the user to delete it from the chat and their device, and send the import link. A user *will* send the CSV to the bot. |
| Logins only; TOTP later | Explicitly drop TOTP, notes and cards from imports until those types ship. |

### 4.11 How competitors present import or credential sharing (copy patterns)

- **OpenInstinct:** two numbered steps ("1. Export your passwords · 2. Choose the exported CSV"), a shield alert "Your passwords stay in your vault… Chrome exports passwords as plain text, so delete the file", and a success state that repeats "Delete the exported CSV".
- **Google, Apple, 1Password and Bitwarden** all put "delete the file" as a numbered step, not a footnote. 1Password adds "turn off backup software" before export.
- **1Password for Claude:** shows "exactly which item Claude is requesting", with approve, swap or deny and biometrics. Its "what Claude can't see" list is a good template for Rift's proof page.
- **Dots, Muse and Grok:** the honest limit is stated: "a secret placed separately in a readable message or document may still be visible to the model". Rift's copy should say the same about pasting.
- **Lindy:** values are write-only and "cannot read the value back… not by asking Lindy". This matches ADR-0017 Open Q3 (no viewing a password again).

---

## 5. Integrations competitors use, and whether Rift could use them safely

Rift context: users in Singapore and India, WhatsApp channel, self-hosted Firecracker browser VMs (ADR-0016/0018), data in ap-southeast-1.

| Integration | Who uses it | Facts | Safe for Rift? |
|---|---|---|---|
| **1Password: consumer agentic autofill** | Claude (beta), Browserbase Director (EA), Comet (extension); Instinct and Muse announced | Needs the user's 1Password desktop app plus extension; approval on the desktop; filled by the 1Password extension running in the agent's browser over a Noise channel; partner pairing (it validates "director.ai") [P] | **Not available to Rift without a partnership.** The pattern (per-fill approval outside the model, extension-side fill) is the gold standard. Pursue it as "Next", via 1Password partnerships. |
| **1Password: service account + SDK** | Skyvern, TinyFish, Kernel, Hermes (headless) | `ops_` token, read access to chosen vaults, no expiry unless revoked [P] | **Possible, with care.** The token must sit only in the vault service. Require a **dedicated "Rift" vault** in 1Password, which also gives least privilege, and still apply Rift's exact-origin binding and first-use approvals. Note that India and Singapore users would need paid 1Password. |
| **Bitwarden Agent Access** | None in production (alpha) | Alpha; returns plaintext to the agent in its examples; third-party relay by default [P] | **Not yet.** Revisit at GA. If adopted, run the relay ourselves and terminate the secret in the vault service, never in the agent box. |
| **Bitwarden API key + master password** (the TinyFish pattern) | TinyFish | Master password needed to decrypt [P] | **No.** Never collect a master password. |
| **Stripe Link Agent Wallet** | Instinct, Muse, OpenInstinct, open-instinct | One-time card per approved spend; **agent payments are for US and Canadian customers only** [P] | **Not usable for SG and IN consumers today.** ADR-0017's "Cards: none; send the merchant's payment link" stays correct. Re-check quarterly. |
| **Shop Pay / Shopify UCP checkout** | Muse (via UCP, per secondary sources) | "The merchant always remains the merchant of record." "When eligible, your agent can complete the checkout directly." Otherwise it redirects "the buyer to the merchant's prefilled checkout" (`continue_url`) [P] ([Shopify](https://shopify.dev/docs/agents/carts-and-checkout)). Checkout WebMCP (in-browser) uses saved Shop Pay cards and "doesn't accept new card details" [P-extract] ([WebMCP](https://shopify.dev/docs/agents/carts-and-checkout/checkout-webmcp)). | **Safe pattern for Rift.** Build the cart, then send the user the `continue_url` to pay themselves. This matches ADR-0017 v1. Coverage outside the US was not established. |
| **Composio-like OAuth connectors** | Town (Pipedream, [P] subprocessors), OpenInstinct (Vercel Connect), open-instinct (Composio) | Composio holds tokens (AES-256-GCM, KMS envelope), **Cloud runs in the United States**; self-hosted, VPC or customer-managed-key setups are Enterprise arrangements; tool payload logs are kept up to 1 year unless ZDR is on [P] ([token custody](https://docs.composio.dev/docs/security/token-custody), [blog](https://composio.dev/blog/two-questions-every-security-review-asks-us)) | **Only self-hosted or customer-managed-key in ap-southeast-1**, with ZDR on. Otherwise tokens and payloads leave the region. ADR-0009 already integrates Google directly (own OAuth) and keeps Composio only as an "escape hatch". |
| **Kernel browsers** | OpenInstinct | Regions: "Choose from `us-east`, `eu-west`, and `ap-southeast`." Region choice needs a Start-Up or Enterprise plan, and the default is `us-east` [P] ([Kernel regions](https://www.kernel.sh/docs/browsers/regions.md)). An older performance page still says browsers "run in `us-east`". Managed Auth stores credentials with per-org keys [P]. | **Not needed.** Rift runs browsers in self-hosted Firecracker micro-VMs, one per task (ADR-0018 §1). A hosted browser would put the page, and therefore filled secrets and session cookies, on a vendor. Hermes' docs note: "On a cloud browser backend the vendor's browser sees the page." |
| **Browserbase** | 1Password autofill partner | Regions include `ap-southeast-1` (Singapore); default `us-west-2` [P] | Same as Kernel. Only relevant if Rift wanted the 1Password autofill partnership route. |
| **Linq (iMessage line)** | OpenInstinct | US iMessage and SMS line; allow-listed contacts [P] (OpenInstinct README) | **Not relevant.** Rift is WhatsApp (ADR-0002). |
| **Inkbox (phone, email, A2A identity, "zero-knowledge Vault")** | open-instinct | Phone numbers: "Only 'local' is supported" (US local numbers) [P] (open-instinct `docs/research/TECH-REFERENCE.md`, citing the Inkbox OpenAPI) | **Not suitable** for SG and IN users. Its vault was not examined. |

---

## 6. Open questions

1. Instinct "Agent" vault items and TOTP: no primary source opened.
2. Town's Credentials page: no docs found.
3. Wajo terms on credential storage: not opened directly.
4. Whether 1Password will offer agentic autofill to self-hosted agents outside named partners. Ask 1Password partnerships directly.
5. Coverage of Shopify UCP direct checkout in SG and IN.
6. Whether browser-side per-row encryption should also replace the plaintext POST in the single-add form. Recommended, for consistency.
7. **Product decisions for Shaurya** (ADR-0017 routes product scope to him). These are proposals, not decisions:
   - (a) whether import ships in v1 at all;
   - (b) the deny-list categories in §4.6, and whether users may override them;
   - (c) lazy verification of imported items instead of verifying each one after save;
   - (d) the WhatsApp YES before an import is committed;
   - (e) the import limits in §4.9.

## 7. Sources (all accessed 2026-10-11)

### Primary

- Instinct Terms: https://www.instinct.com/terms
- 1Password partnership announcement with Instinct (LinkedIn): https://www.linkedin.com/posts/1password_were-excited-to-announce-a-new-partnership-activity-7501704344904437762-CRAM
- Meta Help, Muse privacy and security: https://www.meta.com/help/artificial-intelligence/1047255454427887/
- Meta Help, Muse payments: https://www.meta.com/help/artificial-intelligence/1436362127544482/
- Meta Help, Muse browsing: https://www.meta.com/help/artificial-intelligence/2124746764949121/
- Meta research blog, "How We Built Safety Into Muse" (2026-09-08): https://research.meta.ai/blog/security-and-safety-for-ai-agents-our-approach-with-muse
- xAI Grok Bot, approvals, security and privacy: https://docs.x.ai/grok-bot/approvals-security-and-privacy
- xAI Grok Bot, computer and apps: https://docs.x.ai/grok-bot/computer-and-apps
- xAI Grok Bot, FAQ: https://docs.x.ai/grok-bot/faq
- OpenAI, safety in dots (2026-09-29): https://openai.com/index/how-we-build-safety-security-and-privacy-into-dots/
- OpenAI Help, Dots FAQ: https://help.openai.com/en/articles/20001529-dots-privacy-security-and-safety-faqs
- OpenAI Help, ChatGPT agent: https://help.openai.com/en/articles/11752874-chatgpt-agent
- OpenAI Help, Atlas retirement: https://help.openai.com/en/articles/20001371-chatgpt-atlas-retirement
- OpenAI Help, setting up Atlas: https://help.openai.com/en/articles/12628461-setting-up-the-atlas-browser
- OpenAI Help, Atlas agent mode: https://help.openai.com/en/articles/12628199
- OpenAI Help, Atlas release notes: https://help.openai.com/en/articles/12591856-chatgpt-atlas-release-notes
- Google Chrome Help, auto browse: https://support.google.com/chrome/answer/16821166
- Google Chrome Help, manage passwords: https://support.google.com/chrome/answer/95606
- Google Chrome Help, import and export: https://support.google.com/chrome/answer/13068232?hl=en
- Google Account Help, passkeys: https://support.google.com/accounts/answer/6197437
- Chromium source, CSV writer: https://chromium.googlesource.com/chromium/src/+/refs/heads/main/components/password_manager/core/browser/export/password_csv_writer.cc
- Apple Support, export passwords: https://support.apple.com/guide/passwords/export-passwords-mchl35b12625/mac
- Claude Help, 1Password for Claude: https://support.claude.com/en/articles/15936181-get-started-with-1password-for-claude
- Claude Help, Claude in Chrome permissions: https://support.claude.com/en/articles/12902446-claude-in-chrome-permissions-guide
- 1Password Support, 1Password for Claude: https://support.1password.com/1password-claude/
- 1Password Support, export: https://support.1password.com/export/
- 1Password Support, import: https://support.1password.com/import/
- 1Password Support, CSV import: https://support.1password.com/import-1password-com/
- 1Password developer, agentic autofill: https://www.1password.dev/agentic-autofill
- 1Password developer, SDK tutorial for AI agents: https://www.1password.dev/sdks/ai-agent
- 1Password press, Browserbase partnership (2025-10-08): https://1password.com/press/2025/oct/browserbase-ai-security-partnership
- 1Password blog, credential risk for browser agents: https://1password.com/blog/closing-the-credential-risk-gap-for-browser-use-ai-agents
- 1Password blog, 1Password in Comet: https://1password.com/blog/1password-now-available-in-comet-the-ai-browser-by-perplexity
- Browserbase docs, 1Password Director setup: https://docs.browserbase.com/integrations/1password/director
- Browserbase docs, regions: https://docs.browserbase.com/optimizations/latency/multi-region
- Perplexity Help, Comet password manager: https://www.perplexity.ai/help-center/comet/en/articles/11629602-using-the-built-in-password-manager-safely
- Perplexity Help, Comet keychain prompt: https://www.perplexity.ai/help-center/comet/en/articles/11734739-why-does-comet-ask-for-keychain-credential-manager-access-during-installation
- Perplexity blog, Comet with 1Password: https://www.perplexity.ai/hub/blog/secure-credentials-on-comet-with-1password
- Town docs: https://www.town.com/docs
- Town subprocessors: https://www.town.com/subprocessors
- Town, consolidating accounts: https://www.town.com/docs/accounts/consolidating-accounts
- Lindy docs, computer use: https://docs.lindy.ai/skills/by-lindy/computer-use
- Lindy docs, credentials: https://docs.lindy.ai/integrations/credentials
- Wajo homepage: https://wajo.ai/
- Skyvern, credentials overview: https://www.skyvern.com/docs/cloud/managing-credentials/credentials-overview
- Skyvern, external providers: https://www.skyvern.com/docs/cloud/managing-credentials/external-providers
- TinyFish, vault setup: https://docs.tinyfish.ai/vault-setup
- TinyFish, credentials: https://docs.tinyfish.ai/key-concepts/credentials
- TinyFish blog, vault: https://www.tinyfish.ai/blog/tinyfish-vault-your-web-agent-can-now-log-in-without-touching-your-passwords
- Kernel, 1Password integration: https://www.kernel.sh/docs/integrations/1password
- Kernel, auth overview: https://kernel.sh/docs/auth/overview
- Kernel API, create a browser session: https://www.kernel.sh/docs/api-reference/browsers/create-a-browser-session
- Kernel MCP server: https://github.com/onkernel/kernel-mcp-server
- Hermes Agent docs, credential vault: https://hermes-agent.nousresearch.com/docs/user-guide/features/credential-vault
- Bitwarden blog, Agent Access SDK: https://bitwarden.com/blog/introducing-agent-access-sdk/
- Bitwarden Agent Access, GitHub: https://github.com/bitwarden/agent-access
- Bitwarden Agent Access, example skill: https://github.com/bitwarden/agent-access/blob/main/examples/skills/agent-access/SKILL.md
- Bitwarden help, export: https://bitwarden.com/help/export-your-data/
- Bitwarden help, CSV import format: https://bitwarden.com/help/condition-bitwarden-import/
- Bitwarden press (Business Wire): https://www.businesswire.com/news/home/20260324779404/en/Bitwarden-Introduces-Open-Standard-to-Secure-Agent-Credential-Access-with-the-Agent-Access-SDK
- Android developers, credential transfer: https://developer.android.com/identity/sign-in/credential-transfer
- Android developers, credential provider: https://developer.android.com/identity/sign-in/credential-provider
- Android developers, Credential Manager: https://developer.android.com/identity/credential-manager
- FIDO Alliance, Credential Exchange specifications: https://fidoalliance.org/download-credential-exchange-specifications/
- FIDO Alliance, CXF 1.0 with errata: https://fidoalliance.org/specs/cx/cxf-v1.0-ps-errata-20260309.html
- Stripe docs, Link Agent Wallet: https://docs.stripe.com/agentic-commerce/agents/link-agent-wallet
- Shopify docs, carts and checkout: https://shopify.dev/docs/agents/carts-and-checkout
- Shopify docs, Checkout WebMCP: https://shopify.dev/docs/agents/carts-and-checkout/checkout-webmcp
- Composio docs, token custody: https://docs.composio.dev/docs/security/token-custody
- Composio blog, security review questions: https://composio.dev/blog/two-questions-every-security-review-asks-us
- Merit-Systems/OpenInstinct (MIT), local clone `/tmp/oi-b/repo`: https://github.com/Merit-Systems/OpenInstinct
- mariagorskikh/open-instinct (MIT), local clone `/tmp/oi-a/repo`

### Secondary

- explainx, Instinct and 1Password: https://explainx.ai/blog/instinct-1password-ai-agent-account-vaults-2026
- Agent Log, Instinct and 1Password: https://theagentlog.com/updates/2026-09-instinct-1password-integration/
- Eliot Prince, Instinct setup: https://eliotprince.com/blog/instinct-ai-personal-assistant
- Gadgets Now, Instinct review: https://gadgetsnow.indiatimes.com/tech-news/instinct-ai-review-i-handed-my-maui-trip-to-the-2-5-billion-agent-in-whatsapp/articleshow/134516661.cms
- ppc.land, Muse in WhatsApp: https://ppc.land/meta-puts-an-ai-agent-that-buys-things-inside-whatsapp-us-only/
- rtdjournal, Muse secure VM checkout: https://rtdjournal.com/meta-muse-personal-agent-secure-vm-checkout/
- CNBC, Muse shopping: https://www.cnbc.com/2026/10/03/meta-muse-shopping-ai-agent.html
- SiliconANGLE, 1Password agentic autofill: https://siliconangle.com/2025/10/08/1password-tackles-ai-credential-risks-new-agentic-autofill-integration-browserbase/
- pwbuddy, Apple Passwords CSV format: https://pwbuddy.com/export-formats/apple-passwords
- agentcomparison.net, Fo by Wajo: https://agentcomparison.net/agents/fo-wajo/
