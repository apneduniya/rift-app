# ADR-0026: Separate system users per member in the household box; shared plans get the access token, not the owner's files

- **Status:** Proposed (built 2026-10-18; Adarsh asked for separate system users per member on 2026-10-18)
- **Date:** 2026-10-18
- **Deciders:** Harshith (security boundary, box runtime); Adarsh (requested the change)
- **Notion record:** to be logged
- **Related:** ADR-0005 (own plans, plans shared by a parent), ADR-0016 (agent box runtime: §1a workspace layout, §6a Boat template, §8 "Codex gap" and "Separate Unix users per member: evaluated, not in v1"), ADR-0021 (family roles, plan sharing by admins), ADR-0010 (action policy; unchanged)

## Context

One Boat VM runs per family (ADR-0016). Until now the box agent and every CLI ran as one unprivileged user, `rift`. The members were kept apart in two ways:
- **Folders.** Each member had their own folder and their own sign-in folder.
- **Claude only: per-turn deny rules.** Claude's file tools could not open other members' folders or any sign-in.

Codex had no deny rules. A Codex turn could read every member's folder and sign-in, and its shell being off was the only mitigation (the "Codex gap", ADR-0016 §8).

Shared plans made this worse. A child with no plan of their own runs on a parent's plan (`box_for_turn`, ADR-0005). That turn ran with the parent's sign-in folder, so the parent's credentials and session transcripts were one file read away from the child's turn. The child's transcripts also landed in the parent's folder.

Adarsh asked for a separate Unix user per member (2026-10-18), with these goals:
- Logins and home folders are private (0700).
- A shared plan works without either side being able to read the other's files.
- Codex is kept to the asking member's own folder.

## Decision drivers

- The kernel enforces the boundary for both CLIs, not each CLI's own deny rules.
- The plan owner's refresh token never leaves their folder. A copy that rotates it would sign the owner out.
- The agent (`rift`) stays unprivileged. It never reads a sign-in or a token, and its root access is one narrow helper.
- Boat stays behind the box provider interface. No vendor features: plain Ubuntu users, sudo and setpriv.
- Small changes: the CLIs, drivers and turn protocol stay as they are.

## Options considered

| Option | Pros | Cons |
|---|---|---|
| A. One Unix user per sign-in owner; a shared-plan turn runs as the owner with the asker's folder group (the first commits on this branch) | Simple; the CLI reads the owner's sign-in itself | The asker's turn reads all of the owner's sign-in folder (credentials, transcripts), and the owner's later turns read the asker's transcripts. Fails the goal |
| B. **One Unix user per member and per chat group; a root helper hands a shared-plan run the access token only** | Neither side reads the other's files; the refresh token stays with the owner; the kernel enforces it for Claude and Codex alike | The helper reads sign-in files as root, through the owner's user; a token about to expire needs the owner's CLI to refresh it first |
| C. As B, but copy the owner's whole sign-in (with refresh token) and write it back after the run | The run can refresh by itself | Two holders of one rotating refresh token: concurrent refreshes sign the owner out; root writes into the owner's folder |
| D. Codex's external-token login (`chatgptAuthTokens`) through the agent | No token file for Codex | Marked "internal use only, do not use" in Codex 0.162.1; tokens would pass through the agent |

## Decision

Option B.

1. **Users.** Every member has a Unix user `m_<96-bit hash of the id>` that alone owns `accounts/<id>`, mode 0700. The folder holds the member's CLI config folders: their own sign-in and session transcripts, plus `plans/<owner>/.claude` and `.codex` for each shared plan they use. Every chat group has a user `g_<hash>` that owns `accounts/group-<id>` the same way. The ids come from 70000–79999, so the egress firewall covers them like `rift`. A child who never signs in still gets a user, at their first turn or upload (`ensure-member`).
2. **Folders.** `members/<id>` and `groups/<id>` are `rift:<member or group>`, mode 2770, so the agent writes inbox files and the turn's user reads them through the group. The workspace and its top folders are 0711: anyone can pass through, nobody can list them.
3. **Who runs a turn.** The folder's own user: the member for `members/<id>`, the group's user for `groups/<id>`. Sign-in and status (`none`) run as the plan owner in their own folder. Each CLI runs with:
   - the folder's group as its only group;
   - no new privileges and no capabilities;
   - a parent-death signal, so it dies with its sudo;
   - an environment reset to a fixed list.

   The helper derives the user from the folder, so the agent cannot pair a folder with another member's user.
4. **Shared plans: the access token, never the owner's files.** If the owner is not the folder's user, the helper:
   - creates the user's `plans/<owner>` config folders, acting as that user;
   - reads the owner's sign-in file as the owner (`setpriv` to the owner's uid), so a symlink the owner planted can't make root read anything else;
   - hands over the access token only:
     - **Claude:** `CLAUDE_CODE_OAUTH_TOKEN`, set after the environment reset. Nothing is written to disk.
     - **Codex:** `auth.json` in the user's own `CODEX_HOME` for that plan, a copy with `refresh_token` emptied. It is written as the user, atomically (`mktemp` then `mv -T`), so a symlink there is replaced, never followed.

   The refresh token never leaves the owner's folder, so only the owner's own CLI refreshes and rotates it. Neither side can read the other's folder, transcripts or sign-in. The agent never sees a token: it is not in sudo's `env_keep`, and the helper sets it itself.
5. **Freshness.** `plan-status <owner> <cli>` answers `fresh`, `stale` or `missing` and never prints a token.
   - **Claude** is fresh with more than 20 minutes left (`expiresAt`). The agent accepts turns of up to 15 minutes, and a token handed over in the environment can't be refreshed mid-turn.
   - **Codex** is fresh with more than 1 hour left on the access token (the JWT's `exp`) and a `last_refresh` under 7 days old. Codex refreshes by itself after 8 days, and the copy can't.

   Before a shared-plan turn the agent asks for the status. If the token is stale, it has the owner's CLI refresh it, running as the owner (`refreshSignIn`). For Codex that is `account/read {refreshToken: true}`. For Claude it is the `get_usage` probe, an authenticated request with no model call. The agent then asks again. If the token is still not fresh, or the owner is signed out, the turn ends with `auth_required`, and the worker's reconnect path applies. `run` refuses a stale or missing token itself too.
6. **Codex.** Codex keeps its read-only sandbox and its shell off. It now runs as the asking member or group, so the kernel limits it to that user's own folder and config folders, plus world-readable system files. This closes the ADR-0016 "Codex gap". Codex's own Linux sandbox still engages under `setpriv` with no new privileges (checked live: a write it would otherwise be allowed is refused).
7. **One driver at a time per folder user.** A process can read the environment of other processes of its own user (`/proc/<pid>/environ`), where Codex keeps its turn token. So the agent runs one driver (provider and plan) at a time per folder. Turns of the same driver are already serialised by that driver.
8. **The helper (`/opt/rift/bin/rift-userctl`, bash, root, one sudoers rule).** Its commands are `prepare`, `ensure-account`, `ensure-member`, `ensure-group`, `run`, `plan-status` and `remove-member`.
   - Every argument is pattern-checked, and Unix names are derived from the ids.
   - Only the two pinned CLIs can be started.
   - Its configuration is root-owned (`/etc/rift/userctl.conf`).
   - Inside a member's or group's home, it acts only as that user.
   - `remove-member` stops the leaver's processes, deletes their folders, user and group, and also deletes every other member's and group's copy of the leaver's plan token, acting as each of them. The agent's `POST /accounts/remove` (leaving a family, ADR-0021) calls it.

   It needs `jq` (added to the template and the image).
9. **Unit hardening.** The agent's systemd unit drops `NoNewPrivileges` (sudo needs it; each CLI gets it from `setpriv`). It also:
   - keeps `/usr` read-only (`ProtectSystem=true`);
   - caps root's capabilities to what the helper needs;
   - hides other users' processes (`ProtectProc=invisible`).
10. **Development.** `BOX_ISOLATION=off` (the macOS dev box, the shared box, tests) keeps one user, as before. It is refused when unset in production.

We will not: let a shared-plan run read the owner's sign-in or transcripts; hand a refresh token to anyone but its owner; give `rift` any root access beyond the helper; or put a token on a command line.

## Consequences

**Positive**
- Member, group and sign-in folders are separated by the kernel, for both CLIs.
- A child on a parent's shared plan can't read the parent's sign-in, transcripts or folder, and the parent's turns can't read the child's.
- Codex is kept to the asking member's folder.
- The refresh token stays with its owner, so sharing a plan can't sign the owner out.
- Tested on Linux in Docker (77 checks, part of `pnpm check`) and live on Boat (template `otie-box-v3`, two fictional members; [runbook](../engineering/box-manager.md)).

**Negative**
- The helper reads sign-in files (as the owner, never as root), and the agent-driver no longer holds "credential files are never read" box-wide. The driver itself still reads none.
- A shared plan's Codex copy holds the owner's access token, without a refresh token, in the asker's folder until it expires or the owner leaves the family. Unsharing a plan doesn't delete existing copies. The asker could read the access token while it is valid. That is inherent in handing over the credential: the asker already has its use.
- The Codex copy's `id_token` carries the owner's ChatGPT account claims (email, plan) to the asker's folder.
- A stale Claude token relies on the owner's CLI refreshing during the `get_usage` probe. That was not exercised live (no real sign-in). If it doesn't refresh, the turn ends with `auth_required` instead of running.
- Sessions that ran on a shared plan before this change live in the owner's config folder, so they start fresh. This is pre-launch, with no real households.
- The unit can no longer set `NoNewPrivileges`. Root inside the unit is limited by the capability bounding set instead.

## Validation

- `apps/box/src/isolation.linux.test.ts`: real helper, fake CLIs, Debian container, 77 checks. It covers identities, shared-plan reads both ways, token handoff (env, copy, no refresh token), staleness, symlink attacks on both homes, group turns, argument files, refusals, migration from a pre-isolation box, the parent-death signal and leaving the family.
- Live on Boat (2026-10-18): a box from `otie-box-v3` (Ubuntu 24.04, kernel 6.8) ran 37 checks with the real agent, helper, Claude 2.1.296 and Codex 0.162.1. Claude reported itself signed in on the handed-over token (`authMethod` `oauth_token`). Both CLIs accepted fictional sign-in files in their real layouts: Claude's own status, and Codex's `login status` on the copy without a refresh token. The same box then ran the 77-check scenario.
- Not covered: a real model turn on a shared plan, and a real token refresh by either CLI. Both need a real sign-in.
