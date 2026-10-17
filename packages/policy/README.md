# @rift/policy

The single decision engine for every tool call (native, Google, Composio, MCP, browser, vault),
implementing [ADR-0010](../../docs/adr/0010-action-policy-and-approvals.md) §0–§5. Pure TypeScript:
no I/O, no database, no clock (the caller passes `now`). The toolhost calls it; the model never does.

## API

| Export                                                                          | Purpose                                                                                                                                                     |
| ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CAPABILITIES`, `capabilitySpec()`, `isNever()`, `grantKindAllowed()`           | §0 vocabulary (v1) with effect, §1 default, allowed grant kinds, scope target, draftable                                                                    |
| `renderMatrixMarkdown()`                                                        | Generates the §1 matrix from the vocabulary (snapshot-tested)                                                                                               |
| `defineTool()`, `PolicyDescriptorSchema`                                        | Refuses any tool without a valid descriptor (rule 1)                                                                                                        |
| `unmappedThirdPartyDescriptor()`                                                | `apps.write` · outward · ask each · no grants · untrusted output                                                                                            |
| `tightenWithVendorHints()`                                                      | MCP/Composio hints; can only make a descriptor stricter                                                                                                     |
| `GrantSchema`, `findMatchingGrant()`, `grantMismatch()`, `defaultGrantExpiry()` | §2 grants, keyed on capability + scope, never tool names                                                                                                    |
| `coveredByApproval()`                                                           | "Covered by approval X" (as built 2026-10-18): a once grant derived from an approval for one follow-up's exact hash and account, decided by "approved once" |
| `decide(descriptor, args, context)`                                             | `{ outcome: auto \| auto_notify \| ask \| draft \| deny, reason, grantId?, offer, needsOk, unattended, draftable, reviewRequired, notifyOwner }`            |
| `applyAutoReview(decision, "ok" \| "flag")`                                     | §4 auto-review; can only downgrade                                                                                                                          |
| `learningOffer()`                                                               | §5 "Always OK?" offer after 3 unedited approvals in 30 days                                                                                                 |
| `actAccess()`, `dataAccess()`                                                   | §5a people tiers                                                                                                                                            |

`decide` runs named rules in order (`RULES` in `decide.ts`), and the first verdict wins:

1. never classes
2. scope target present
3. tier may act
4. tier may see
5. no WhatsApp first contact
6. no proactive group post
7. approved once
8. tier "ask me"
9. new email recipient
10. dictated send
11. taint
12. strict ask-each
13. grant or manifest
14. §1 default

The §3 unattended transform then applies to automation runs, so they never return `ask`. Invalid descriptors, contexts, scopes or extractor errors fail closed (`deny`, `scope_invalid`).

## Ambiguities resolved (stricter reading)

- **Source:** §0 is read from `origin/docs/adr-review-1`, because the ADR on `main` has no §0.
- **Never classes:** `payment`, `external.delete`, `account.change` and `policy.change` (ADR-0010 §0, corrected 2026-10-12). `policy.change` is never _as a tool_: the verified chat/portal card flow lives outside the tool path. `apps.send` (app actions that reach other people, ADR-0019) is ask first with recipient-scoped grants. Never-class descriptors still load, so mappings can classify them, but `decide` always denies them.
- **Typed slots (§3):** they rescue only an automation's manifest or routine grant. They never rescue interactive runs or other standing grants.
- **New email recipients:** a new recipient asks (or is drafted in an automation) even inside a manifest or under a domain grant. Only a once approval of the exact action hash sends.
- **Dictated send:** it applies to `email.send` only. It also needs the verified owner, an interactive run, no group turn, and no `askEach`. It returns `auto_notify`, because the undo window is the notice.
- **Granted outward actions** return `auto_notify` ("do it, then tell the user").
- **Missing context flags fail strict:** a missing `newRecipient` counts as new, a missing `recipientsHaveMessagedRift` counts as no, and a missing `relaysToday` counts as the limit reached.
- **Manifests cover every step, reads included.** An out-of-manifest step is drafted if it is draftable and outward, and skipped otherwise. Either way it is flagged `needsOk`.
- **"Just tell me"** allows reads plus `message.self`, so results can be reported. Every other step is skipped as needs-OK.
- **People tiers:**
  - Group turns use the intersection of the rights of everyone present, for both what Rift reveals and what it may do. The user's own commit in a group with a helper present is therefore denied, and has to happen in private chat.
  - "Most/some/little" and "only their tasks" access is `limited`. It is allowed only when the toolhost asserts `scopedToActor`.
  - People grants never widen private data.
- **Unverified identities:** any unverified actor, including an email or forward claiming to be the user, is treated as Unknown.
- **Grant expiry:**
  - Household grants default to 90 days unless the user explicitly chooses non-expiring.
  - Calendar and routine grants have no fixed expiry. Any other kind stored without an expiry is treated as expired.
  - Once grants are single use (`uses >= 1` is exhausted), whatever `maxUses` says.
  - The 90-day unused expiry applies to every grant kind.
- **Grant scope:**
  - A grant without an account never covers an action that names one.
  - Domain grants match the exact domain only, with no suffix matching.
  - An empty target never matches.
- **Vendor hints:**
  - `readOnlyHint: false`, or `destructiveHint: true` without `readOnlyHint: true`, turns a mapped read into `apps.write`.
  - `destructiveHint: true` on an outward tool makes it irreversible and ask-each, even if the hints contradict each other.
  - Malformed hints are treated as the worst case.
- **Cards** never offer a `routine` grant (routine grants come from confirming a routine) and never offer any grant when the run is tainted or the recipient is new.
- **Learning offers** apply only to capabilities with a per-recipient or per-site grant. That excludes `group.post`, `calendar.write_family`, ask-each classes and never classes.
