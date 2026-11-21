# Permissions — when Rift acts, when it asks, and what a "yes" covers

> Status: **Draft for review** · 2026-10-11 · Plain-language companion to [ADR-0010](../adr/0010-action-policy-and-approvals.md) (the rules) · Product owner: Shaurya (new DEC pending, Q22)

## How Rift decides, in one picture

```mermaid
flowchart TD
    A["Rift wants to do something"] --> B{"Is it on the never list?<br/>(pay, delete, change account,<br/>first-contact WhatsApp)"}
    B -- yes --> N["Hand it to the user<br/>(payment link, 'please do this step')"]
    B -- no --> C{"Does it only affect the user?<br/>(read, note, reminder, own calendar)"}
    C -- yes --> AUTO["Do it<br/>(own calendar: tell the user after, with undo)"]
    C -- no --> D{"Did untrusted content shape it?<br/>(email, forward, group, web page)"}
    D -- "yes, free text / link / new recipient" --> ASK["Ask with a card"]
    D -- "only checked slots in a fixed template" --> E
    D -- no --> E{"Covered already?<br/>dictated by the user now,<br/>a confirmed routine,<br/>or a standing permission"}
    E -- no --> ASK
    E -- yes --> R{"Auto-review: does it match<br/>what the user wanted?"}
    R -- "looks wrong" --> ASK
    R -- ok --> GO["Do it, then tell the user<br/>(undo where possible)"]
    ASK --> Y{"User's answer<br/>(checked by code)"}
    Y -- "Approve once" --> GO1["Do it this one time"]
    Y -- "Always OK for …" --> G["Save a standing permission<br/>with a named scope, then do it"]
    Y -- "Edit" --> ASK
    Y -- "Cancel / no reply" --> X["Nothing happens<br/>(shows in next brief)"]
    ASK -. "in an unattended automation:<br/>never wait — draft or skip,<br/>finish the run, list it" .-> X
```

## Table 1 — What happens for each kind of action

| What Rift wants to do | Example | What happens by default | Can the user say "always"? | Scopes offered |
|---|---|---|---|---|
| Read your own data | "What's on Thursday?" — reads calendar, mail, memory, web | **Just does it** | — | — |
| Change things only you see | Save a note, add to a list, set a reminder for you | **Just does it** | — | — |
| Message you | Morning brief, answer, nudge | **Just does it** (within quiet hours and daily limit) | — | — |
| Add to **your own** calendar (no guests) | "Block 3–4pm for the dentist" | **Does it, then tells you** with Undo | — | — |
| Update the **shared family calendar** with an agreed family event | School term dates, swim class | **Does it, then tells you** — after you turn this on once | Turned on per calendar | Calendar |
| Send an email **you dictated** to someone you've emailed before | "Email Ms Tan: Leo will be absent Friday" | **Sends** with a 10-second "Undo send" | — | — |
| Send an email **Rift wrote** | "Reply to the coach that we can make it" | **Asks** | Yes | Person · email domain · routine · time window |
| Email someone **new** | First email to a new address | **Asks, every time** | **No** | — |
| Calendar invite / change that notifies others | Invite spouse to parent–teacher meeting | **Asks the first time** | Yes | Person · household · routine |
| WhatsApp a person who has messaged Rift | Tell spouse pickup moved | **Asks the first time** | Yes | Person · routine |
| WhatsApp someone who has **never** messaged Rift | A driver Rift has never heard from | **Never** — Rift drafts it, you send it | No | — |
| Post in a family group | Reply in "Family" group when @mentioned | **Asks you privately, every time** | Only inside a routine for a group you named | Routine + named group |
| Use a saved login on a website | Sign in to the school portal | **Asks the first time on that site** | Yes | Site |
| Book with no payment | Restaurant table, doctor slot | **Asks the first time on that site** | Yes | Site |
| Submit a web form that sends/posts/changes settings | Submit an enquiry form | **Asks, every time** | No | — |
| Pay or buy | Pay a school fee | **Never** — Rift sends you the payment link | No | — |
| Delete an event from your own calendar | Remove your dentist slot | **Ask each time** (no undo; added 2026-10-18) | No | — |
| Delete something outside Rift | Delete an email, cancel a subscription | **Never** in v1 | No | — |
| Change an account, password, or approve a login | Reset a password, OTP, CAPTCHA | **Never** — handed to you | No | — |
| Change Rift's own permissions | "Let Rift always email Ms Tan" | Only from **you**, confirmed by a card | — | — |

## Table 2 — Permission scopes (what an "Always OK" actually covers)

Every standing permission covers **one kind of action**, **one account** (e.g. which Gmail), and **one scope** from this table. Rift always says the scope in plain words on the card — never a bare "always".

| Scope | What it covers | Example wording on the card | Default expiry | How you create it | How you remove it |
|---|---|---|---|---|---|
| **Once** | This exact action only (same recipient, same text) | "Approve once" | 24 h if not used | Tap Approve | Automatic after use |
| **This chat** | The same kind of action, same scope, again and again in this conversation | "OK for the rest of this chat" | 2 h after your last message | Card option | Ends by itself |
| **This task** | Same kind of action to the same people until the task is done | "OK for the rest of this booking" | End of task or 24 h | Card option | Ends by itself |
| **Person** | One recipient, from one account | "Always OK to email **Ms Tan** from **priya@example.com**" | 90 days (one-tap renew) | Card, chat ("you can always email Ms Tan"), portal | Portal or chat: "stop emailing Ms Tan without asking" |
| **Household** | The adults in your Rift household | "Always OK to send invites to **Arjun**" | No expiry (household) | Card or portal | Portal or chat |
| **Email domain** | Anyone at one domain | "Always OK to email **@school.edu.sg** from priya@example.com" | 90 days | Card or portal | Portal or chat |
| **Site** | One exact website (e.g. `https://portal.school.edu.sg`) | "Always OK to use your **School portal** login" | 90 days | Card or portal | Portal, chat, or Pause vault |
| **Routine** | Exactly the actions, people and message template listed when you confirmed the routine | "Friday pickup check may WhatsApp **Arjun**: 'Pickup at {time} — can you do it?'" | While the routine is unchanged | Confirming the routine (after one preview run) | Pause, edit or delete the routine |
| **Calendar** | Agreed family events on one shared calendar | "Keep the **Family** calendar updated with school events" | No expiry | Turn on once | Portal or chat |
| **Time window** | One kind of action to named people for a set time | "OK to message the swim coach **this weekend**" | As stated | Chat or card | Ends by itself |

What a scope can also limit (optional): the message template or topic, the maximum number of recipients, "no attachments", a maximum number of uses.

## Table 3 — When Rift asks, where, and how long it waits

| Situation | Where Rift asks | Card shows | Waits | If no answer |
|---|---|---|---|---|
| During a chat | Your private chat with Rift | What, which account, to whom, exact text, why | 24 h | Nothing happens; listed in the next brief |
| During a routine or background run | **Never mid-run.** The step is drafted or skipped and the run finishes; its result lists "needs your OK" items | Same, plus which routine | No wait — the run never pauses | Nothing happens; the item stays in the result and the next brief, with "Always allow for this routine" |
| In a family group | **Never in the group** — always privately to the person who asked | Same | 2 h | Nothing happens |
| First run of a new routine | Private chat | A preview of exactly what it would send | 24 h | Routine stays off |
| Rift notices you approve the same thing often (3 times in 30 days, unedited) | On the next card | "Always OK to email Ms Tan from priya@example.com?" | — | No change; not offered again for 60 days if you say no |

Your answer only counts if it comes from **your** number (or your signed-in portal), answers **one** open card, and arrives before it expires. Rift's AI never decides that you said yes — code does.

**As built (2026-10-17, ADR-0019 "accounts, Microsoft and writes"):** the chat card is live for mail, calendar and Teams. It lists exactly what will happen (which account, to whom, the text, or the event and its guests) with *1 Yes · 2 No*, and waits 24 h. What counts as a yes:

- Only your own reply in words in a later message: "yes", "1", "go ahead", "send it".
- "OK", 👍 and forwards don't count.
- A bare yes answers only the newest card in the chat, and only if Rift hasn't asked anything else since. Otherwise Rift shows the card again.
- If what the card showed has changed (say, someone was added to the event), you get a new card.

Not built yet:

- "Always OK" offers on the card. Grants exist in the database but aren't offered or applied yet.
- The dictated-email shortcut (Table 1, row 6). Until the "known recipient" check exists, every email Rift sends asks first, even to family.
- Removing an event from your own calendar with nobody else on it counts as *your own calendar*. It is done, then you're told; it is not treated as "delete something outside Rift". With other people on the event, Rift asks first. *Decision to confirm.*

## Table 4 — When a standing permission does NOT apply (Rift asks anyway)

| Situation | Why |
|---|---|
| The run read an email, forward, group message or web page and the action carries its free text, links or recipients | A message from someone else could be trying to make Rift act ("prompt injection") |
| The run read an email, forward, group message or web page, and Rift would open a link you didn't send and its own search didn't find | Opening a link sends a request to that site, and a link someone else built can carry your family's details to them. In a group, send the link to Otie in your private chat |
| The run read an email, forward, group message or web page, and Rift would set up or change a routine | A routine's instructions are followed in Otie's own voice every time it runs, so a message from someone else could plant a standing "remind them to pay this account". The card shows the exact schedule and instructions |
| The run read an email, forward, group message or web page, and Rift would type something into a website that you didn't write in your message | A website can read what's typed and send it on before anything is submitted. The card shows the exact text and the site. **Changing (ADR-0036; built, switched off until its evals pass; "Always for this site" not built yet):** in Auto (the default), a reviewer that never sees the page decides whether the step is part of what you asked, and only asks when it isn't, or when the details are sensitive (ID numbers, date of birth, address, bank details, passwords, health). Cards then offer "Always for this site" |
| The recipient is new | A wrong or spoofed address is the easiest trick |
| The action differs from the scope (other person, other account, other template, attachment added) | The permission was for something specific |
| The automatic check flags it as not matching what you asked | It can only make Rift ask, never skip asking. Exception (ADR-0036; built, switched off until its evals pass): for Otie's own browser steps (typing, taps and searches in its browser, never a booking, send or payment), the check can also let a step run without a card when it matches what you asked |
| The permission expired or you paused it | — |
| Rift's vault is paused | All saved-login use stops |

**Exception that keeps routines useful:** a routine triggered by a school email may still act without asking if code only copies a checked **date, time or short title** into the routine's **fixed message** to its **fixed people** — e.g. "School event {title} moved to {date} {time}" to Arjun. Forwarding the email itself asks.

## Table 5 — Automation modes

| Mode | What it does on its own | Default for |
|---|---|---|
| **Do it** | Everything you approved for it | Briefs, reminders, your own calendar, notes |
| **Draft for me** | Prepares messages, invites and bookings for one tap | Anything that reaches other people, until you switch it to *Do it* after the first preview |
| **Just tell me** | Only reads and reports | Watchers ("tell me if school emails about fees") |

An automation never stops to ask. Anything you didn't approve for it is drafted or skipped and shows up in its result as "needs your OK".

## Table 6 — Other people and their agents

| What they can get | Me | Household adult | Relative | Helper (driver, nanny) | Friend | Contact | Unknown |
|---|---|---|---|---|---|---|---|
| Message me through Rift | yes | yes | yes | yes | yes | yes | one intro, 3/day |
| My free/busy | yes | yes | yes | only for their tasks | yes | no | no |
| Event titles and details | yes | shared events | no | only their own tasks | no | no | no |
| Kids' shared schedule | yes | yes | if I share | only items for them | no | no | no |
| Location | exact | exact | city | no | no | no | no |
| Book or commit for me | yes | asks me | asks me | no | no | no | no |
| My mail, files, memory, vault, settings | yes | no | no | no | no | no | no |

If someone asks for more than their tier allows, Rift says no politely and tells you who asked (at most once an hour per person). You set tiers in chat ("Ravi is our driver") or in the portal, and can widen access for a purpose and time ("Ravi can see Friday pickups this month").

## Where you see and change permissions

- **Portal → Permissions:** every standing permission with its scope, account, expiry and last use; revoke in one tap.
- **Chat:** "what can you do without asking?", "stop emailing Ms Tan without asking", "pause everything".
- **Weekly brief:** which permissions were used that week.
