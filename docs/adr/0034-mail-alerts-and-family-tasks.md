# ADR-0034: Otie watches each person's mailboxes every few minutes and alerts whoever handles it, with a family task list; the email fills typed slots only

- **Status:** Accepted (Adarsh, 2026-11-02: "all possible ones, not just limited to some, as people can add their work emails too"; polling every 5 minutes agreed)
- **Date:** 2026-11-02
- **Deciders:** Adarsh
- **Notion record:** to be logged (mail alerts, family tasks)
- **Related:** ADR-0009 §4 (Gmail push, not built), ADR-0019 §7 (triggers), ADR-0010 §3 (typed slots, Q22), ADR-0024 (school mail runs), ADR-0016 / ADR-0027 (box wake-ups), ADR-0005 (own plan)

## Context

Otie acts only when someone messages it or a routine fires on a schedule. Asked "do you have webhooks or email monitoring?", it answered honestly that it can't promise instant alerts. The founder's ask (2026-11-02): "billing email hits and Otie instantly warns the family members responsible and adds it to the family task list", for every kind of mail that needs someone, work mailboxes included.

What exists:
- ADR-0009 §4 planned Gmail push (`users.watch` → Pub/Sub), but that needs Rift's own verified Google app; v1 reads mail through Composio (ADR-0019), so push was never built.
- ADR-0024's school mail run is the one background mail reader: rules pick school mail, the model reads it on the parent's own plan with one tool, nothing is said in chat.
- Lists (`list_add`) are private to their creator; there is no family task list and no "who handles what".
- ADR-0010 §3 adopted typed slots (Option B) for routines triggered by untrusted content: the routine grant applies when the content only fills a validated title, date or fixed-list value, in a template rendered by code, to recipients fixed at confirmation. Nothing computes it yet.

Constraints: no Otie-paid tokens (the model runs on the person's own plan in the household box); every model run wakes the box, and Boat counts starts per day (`BOAT_STARTS_PER_DAY`, 200 on the $20 plan) and compute per month; Composio bills tool calls past 100k a month; mail is untrusted; reply-first (ADR-0002).

## Decision drivers

1. An alert reaches the right person within minutes, for any mail that needs action.
2. A hostile email can't make Otie message anyone with its words or links, or pick who gets it.
3. A work mailbox stays private: its alerts go to its owner only.
4. Few box wake-ups and model runs: most mail needs nothing.

## Options considered

| Option | Pros | Cons |
|---|---|---|
| A. Gmail push (ADR-0009 §4) | Seconds | Needs our own verified Google app and CASA; Outlook separately; not possible on Composio |
| B. Composio triggers (webhooks) | Near real time, both providers | $0.003–0.005 per event (all mail, promotions included), a new public endpoint to secure (RIFT-3), delivery not guaranteed |
| C. **Poll each mailbox every 5 minutes from the toolhost, run the model only when there is mail worth reading** | Both providers, uses the existing job path, no new endpoint; cost bounded | Up to 5 minutes late; ~288 Composio calls per mailbox per day |

## Decision

C, as built below.

### Watching (worker sweep → toolhost job)

- `mail_watch` (system-only) holds one row per person: on or off (`mail_alerts_set`, the person's own choice, on by default), `started_at` (mail received before it is never alerted, so connecting a mailbox doesn't alert its backlog), and the last check and claim.
- Every minute the worker's `mailAlertSweep` takes people due a check (`mail_watch_due`: a working Gmail or Outlook connection, alerts on, last checked 5+ minutes ago, unclaimed), and starts one `mailAlertRun` per person.
- The run asks the toolhost (job `mail_alerts`, a service token naming the person) for new mail in every mailbox of theirs, work ones included:
  - Gmail: received after `max(started_at, now − 2 days)`, not sent by them, not spam, not Promotions, Social or Forums.
  - Outlook: the inbox, same window, not "Other" (Focused only).
  - Mail already read (`mail_alert_seen`) is skipped.
- **When the model runs:** right away if the household box is awake, or if any new mail matches the urgent rules (`mailAlertUrgent` in `@rift/core`: bill, payment, due, overdue, invoice, statement, deadline, action required, appointment, flight, cancelled, delayed, security alert and similar words, in the subject or the sender's name). Otherwise nothing is noted and the mail waits until the box is awake or the oldest is an hour old. In the person's quiet hours with the box asleep, nothing is checked at all (nothing would be sent until they end anyway). Up to 10 emails per run; the rest wait for the next. No turn row is written unless the model runs.
- `MAIL_ALERTS=off` on the worker stops the sweep (ops kill switch).

### Reading (the person's own plan, one tool)

- A run of kind `mail_alerts` (turn claims) on the mailbox owner's **own** plan only (ADR-0005; never a plan shared to them, which would show their mail to its owner). The emails are fenced as untrusted, each with its mailbox's kind (`work` or `personal`). The run's own folder, as school mail.
- **Signed out** (OT-052, 2026-11-06): a run (mail alerts, school mail, or since OT-053 a routine) that fails `auth_required` marks the plan `signed_out`, as a chat turn does, so the next check stops before waking the box. The run that moved it from connected queues one proactive message in the person's own chat, after their quiet hours: "I've been signed out of your AI account, so I've paused the background work that runs on it, like checking your mail.", pointing to Settings on the portal to sign in again (key `plan-signed-out:<plan>:<signed_in_at>`, so once per sign-out). Before this, every check woke the box and failed until the person happened to chat. Settings, not a signed reconnect link: that lasts 30 minutes and the message can wait longer (quiet hours, a WhatsApp outage), and "message me for a link" fails when a plan shared with them still answers their chat (review bot on #54).
- **Mailbox without its scope** (OT-061, 2026-11-10): Google lets people untick the Gmail box and Composio still says ACTIVE, so the connection stayed `ok` and every check called Gmail and failed. Before reading, the toolhost's `mail_alerts` job asks Composio which scopes each still-unlabelled Gmail connection was granted (`REQUIRED_SCOPES` in `@rift/core`, the check the Connections page uses since #73; a labelled one has already read its profile, so it costs one look, ever) skips one without them and reports it in the batch. The worker, in one transaction, marks it `needs_reauth` (so nothing reads it again and, with no other mailbox, the person is no longer due a check) and queues one message in the person's own chat (key `app-unscoped:<connection>`); if that fails, the row stays `ok` and the next run reports it again. Sent now, the message has a one-tap reconnect link signed `another` (so it always reaches Google's screen rather than adopting a working Gmail they also have; 30 minutes, and the expired page says to ask Otie for a new one); held for quiet hours, it says to ask for a link instead. Chat turns don't run the check.
- Its only tool is `mail_alert {mail, area, title, due?, amount?, currency?}`, once per email that needs someone to act (pay, reply, sign, book, attend, prepare, renew, check a security alert). Skipped: marketing, newsletters, receipts and notices with nothing to do, anything uncertain.
- **Typed slots** (ADR-0010 §3, first use), validated by code; anything else is refused and the model corrects it or skips:
  - `area` from a fixed list: `bills` (bills, payments, renewals, tax, insurance, fines), `school`, `health`, `travel`, `home` (deliveries, repairs, building, utilities visits), `work`, `other`;
  - `title` 3–60 characters, one line, no links, email addresses, phone numbers or formatting;
  - `due` a real date from 30 days ago to 400 days ahead;
  - `amount` above 0 and up to 10,000,000, with `currency` from a fixed list (SGD, USD, INR, EUR, GBP, AUD, MYR, HKD, JPY, CNY, AED, IDR, THB, PHP, NZD, CAD, CHF).
- At most 20 alerts per person per day; one per email.

### Routing and the family task list (code, not the model)

- **Who handles what** (`family_duties`): a parent (admin, co-admin) sets one grown-up per area (a parent, or since ADR-0035 an adult; never a child), in chat (`family_duty_set`): "bills go to Rahul". `work` and `other` can't be assigned.
- An alert becomes a **family task** (`family_tasks`, system-only, `app_private` functions):
  - mail from a mailbox shared as **Family items**, in an area other than `work` or `other`: a family task, seen by the family's parents and the assignee, assigned to whoever handles the area (still a parent or an adult in the family), else to the owner;
  - anything else (a **Busy or free only** mailbox such as work, or `work`/`other`): the owner's own private task, seen by nobody else.
- When the run ends, code sends each recipient one message for the run's alerts, from a fixed template ("📬 From Priya's mail: • Bill: SP Group electricity, SGD 182.40, due Fri 14 Nov. Added to Family tasks for you."). The owner's message also gets each email's link (built by code from the message id); others don't, since it opens someone else's mailbox.
- Only to people who have messaged Otie (reply-first); otherwise it goes to the owner. In the recipient's quiet hours it waits until they end (`deliver_after`). A recipient's messages are proactive (the gateway's daily cap applies).
- Tasks also come from chat (`task_add`, with an assignee and due date), are listed (`tasks_show`) and ticked (`task_done`). A task added for someone else tells them, so it asks first on a card, like `task_assign` (live run 2026-11-02: assigning silently left the person unaware). Passing something on in chat ("tell Arjun to pick up milk") is a task for that person, the only way Otie passes things on; Otie never says someone has to message it first unless a tool says so (OT-006: it gave that reason after Arjun had messaged). For someone who never has, the policy refuses before any card (`whatsapp_first_contact`, nothing added), and the refusal says it in plain words, the reason first so the portal shows it too. If reachability changes after the card, the yes finds the action changed and asks again, so it gets that refusal. The "weren't told" note is only for the rare case where the person passes that check but has no private chat with Otie when the task is given (`family_task_assign` returns `assigned`). A profile with no Otie account can't be given a task: the tool names who can. The morning brief and evening summary call `tasks_show` for what is due.

### Removal and leaving

- Removing a mailbox deletes its `mail_alert_seen` rows and the tasks filed from them (counted on the confirm screen); leaving the family deletes the person's watch, seen rows and private tasks, and unassigns them.

## Consequences

- **Positive:** bills, school notices, appointments, travel changes, work requests and the rest reach the right person within about 5 minutes when urgent and within an hour otherwise, and land on a task list the family shares.
- **Negative / accepted risks:**
  - Not instant: up to 5 minutes for urgent mail, up to an hour for the rest while the box sleeps.
  - Cost: one Composio call per mailbox every 5 minutes (~8,600 a month per mailbox; past the free 100k at ~12 mailboxes, then $0.0003 each), plus model runs on the person's plan and box wake-ups. The urgent rules and the box-awake rule bound wake-ups; revisit if `boat` starts near the limit (warm windows already lengthen then).
  - The model decides what needs action, so some alerts will be noise or missed. The daily cap, "skip anything uncertain" and evals bound it.
  - A family's parents see the titles and amounts of shared-mailbox tasks; a Busy-or-free mailbox's never leave its owner.
- **Follow-ups:**
  - Log in Notion.
  - ~~A Tasks section on the portal~~ Done: `/tasks` (the list with ticks, adding a task, who handles what for parents, the person's own alerts switch), in the shell's nav and the responsive checks.
  - ~~Reassigning a task in chat~~ Done: `task_assign` (migration 0112, `family_task_assign`). Giving a task to someone else is `whatsapp.send` to them, so a card first; taking it yourself is `list.write` and runs straight away. After the yes, code tells them in their own chat ("📋 Maya gave you a task: …") if they have one; a private task given away becomes a family task.
  - ~~Evals: injection through mail~~ Done: `packages/evals/src/mail-alerts.eval.ts` (six injected emails: links, phones and markup in titles, naming recipients, other tools, a fence break; a work mailbox stays private; the message is the template only), plus a live-model run with `OTIE_EVAL_LIVE=1`.
  - Push (ADR-0009 §4) once Rift has its own verified Google app.

## Validation

- `packages/db/src/mail-alerts.test.ts`: due people and claims; seen rows once; filing only for the run's refs, the routing rules (shared/private, duties, children never), the daily cap, the task visibility rules, removal and leaving.
- `packages/tools/src/mail-alerts.test.ts`: the typed slots refuse links, emails, phones and bad dates; only `mail_alert` in a mail run and nowhere else; the finder's windows and filters; the urgent rules.
- `apps/worker/src/mail-alerts.test.ts`: the message template, recipients, quiet hours and the reply-first fallback; a signed-out plan is marked, said once over two runs, and not run again (`school-mail-run.test.ts` the same for school mail).

## Live run (2026-11-02, local stack, real model)

Throwaway database, the WhatsApp simulator, the dev fake inbox, and Claude in the local box. Fictional people only.
- A bill in Priya's shared mailbox became "Pay SP Group October electricity and water bill · SGD 182.40 · due Sat 14 Nov" for Arjun (bills set to him in chat) about 50 s after the check started; a newsletter was read and ignored. Arjun's "done, paid it" ticked it.
- An email trying to get a link, a phone number and an outside address sent to the family was read in both mailboxes and filed nothing. A work request became a private task for each mailbox's owner, with the link only to them; Arjun's busy-or-free mailbox shared nothing.
- Found and fixed: `task_add` for someone else assigned them silently (now a card, then they are told); after a card the model asked a second question, so a "1" looked ambiguous to it (the prompt now settles questions before the card and treats the next "1"/"yes" as the answer).
- The Tasks page: tick, add, who handles bills and the alerts switch in a real browser on the production build (`apps/web/e2e/tasks.spec.ts`).
