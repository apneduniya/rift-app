# Draft review of PR #17 (Otie onboarding and portal prototype)

> **Draft. Not posted.** Post only after Adarsh approves. Details and evidence are in [otie-ui-integration.md](otie-ui-integration.md).

---

Hi Shaurya,

Thank you for this. The prototype is a joy to click through. Every route has its states, the journeys cross pages properly, and the QA is thorough: the 320 geometry checks, the reserved space for Otie's message, and the keyboard and reduced-motion checks. The handoff notes made it easy to see what's real and what's demo. We're going to build the app to look and move like this.

**How we'll use it.** Your branch has a separate history, so we won't merge it. We've copied the prototype as it is at `1c8a311` into our repo as a read-only design spec (`docs/design/otie-ui-prototype/`). We'll rebuild each page in our Next.js app on our real data. Your HTML, CSS and JS stay the reference, and none of it is served or injected. We'll send you screenshots of each page at 1440, 820 and 390 wide, next to yours, before we merge it.

## What we'll integrate

- The look: the warm grey canvas, the architectural lines, serif titles, white cards, black buttons, chips, toggles, segmented controls and swatches (if we can settle colours and fonts, below).
- The page head, with Otie's poses and the speech bubble in its reserved space. Otie's line changes with each person's chosen personality. We already store the personality, so that part is real.
- The sidebar, plus the phone top bar and tab bar. We'll also add them to Family and the live pages, which don't have navigation today.
- Drawers, confirm dialogs, toasts, empty states, skeletons and banners.
- The motion, rebuilt in CSS (springs as CSS easing curves, word reveals, line drawing), all switched off for reduced motion.
- **Home:** today and tomorrow from the family calendar, your live pages, "Asked of you" handovers, Yes and No on approvals, and "What Otie did" with Undo where we support it.
- **Approvals:** the Waiting and History tabs, the card layout with exact text, and opening a card from a link.
- **Family and access:** members with colours, the member drawer, invites (copy, WhatsApp, resend, revoke), child profiles, and removing someone with a confirm.
- **Connections:** accounts with status, "what the family sees", reconnect and remove, the WhatsApp number, and AI plan status and sign-in.
- **Vault:** pause all, the logins list, the item drawer with its activity, and remove with a confirm. **Login check:** waiting, done, expired, and "not yours".
- **Automations:** on and off, last run, suggestions, edit and remove with a confirm.
- **Settings:** how Otie talks, your colour, summary, quiet hours, backup email, AI plan and leave.
- **Family Week:** the grid, the phone day view, the person filter, "Changed since you last looked", "Needs a look", and the item drawer with ask, take and give in the grid too.
- **School:** the filters, done items, the New badge, the Sources panel and the login-check banner.
- **Onboarding:** all five screens, made responsive down to phones, with the film as the desktop layout.

## Needs a product decision before we build it

These are in the prototype, but we have no backend for them yet. Each needs a decision, and most need a design record on our side first.

1. **Trip page**, including Book and pay. Is Trip in v1? We have no trip data yet, and money (merchant, amount, card) is "later" in the scope.
2. **Your own WhatsApp** as a linked device, and **choosing which chats Otie reads** (`/connections/groups`). Today Otie only uses its own number. Reading someone's personal chats is a big privacy and security step, and it needs its own review.
3. **AI plan "use left"** (the % meter and the 85% warning). We don't get usage numbers from Claude or ChatGPT plans. We can show "your plan hit its limit, back at …" instead.
4. **Family plans table** (seeing each member's plan use, "Remind Arjun").
5. **"Who can open each page"** (sharing per page, "This page isn't shared with you", Trip "Shared with"). Today Family Week is the whole family's, and a School page is the parents' plus that child's.
6. **Delete my account.** We're holding this until the deletion job exists.
7. **Undo for everything** (sent mail, bookings, removing a member, removing an automation, undo after No). Today Undo works for 24 hours on calendar changes Otie made to your own calendar.
8. **Automations:** free-text add in the portal, "When school mail arrives", weekdays and monthly, and several recipients. Today we have daily and weekly, plus suggestions; new ones are described in chat.
9. **Vault for booking sites and cards**, Book and Pay permissions, and per-person "who may use". Today the Vault holds read-only school logins, used by one parent or both.
10. **"Accept invite"** as an approval type, and "Mark as seen" and "Cancel the ask" in Family Week.

## Copy that doesn't match what the product does

Could you rule on these? Our default is to say what the product does today.

- "You can undo anything for 24 hours." Today only calendar changes on your own calendar can be undone, and sent mail can't be undone.
- "Otie asks before it sends, accepts, books or pays." Today: before it sends mail outside the family, invites people, books or pays. There's no "accept" or payment yet.
- Connections remove: "deletes … within 24 hours". We delete straight away.
- "Use ChatGPT instead … your chats move to that plan." We add the second plan, and you choose which one Otie uses first.
- Backup email: we store the choice, but sending isn't built yet.
- Quiet hours: "except a login check you started". Is that the rule you want?
- "Picked from how you write your mail" and "Recommended". Recommended is fixed for now.
- Login check: "Open Singpass", the approved and reading steps, "Ask Otie to try again", and "Didn't work". You approve in the Singpass app, the page refreshes until it's done, and Otie asks again in chat later.
- School: "tries again in 15 minutes". The School page refreshes daily (15 minutes is Family Week).
- Family Week: "from every connected calendar, school portal and chat". Today it's calendars plus what Otie added from chat.
- Onboarding: "Send links on WhatsApp" as one button. Each invite is sent by you from your own WhatsApp, because Otie never messages someone first.
- "1 of 9". The number of steps depends on the person (parent, co-admin, child), so we'll count per person.
- Vault: "logins and cards", "pay after your yes".
- Delete account copy (see decision 6).

## Questions

1. **Colours.** Our database has 8 member colours (cinnamon, sage, coral, plum, sky, teal, gold, rose). They're also written onto Google and Outlook events. The prototype has 6 (Blue, Green, Amber, Plum, Coral, Sage), and white initials on Coral, Sage, Amber and Green are hard to read. Can we keep our 8 names and you set their shades in the new look?
2. **Brand.** The prototype's sky accent and black buttons differ from the Espresso, Cinnamon and Cream palette recorded for Otie. Is the prototype the new direction? Then we update that record.
3. **Fonts.** Inter and Instrument Serif are fine to self-host. We need to approve their licence (OFL) on our side. We'll come back on this.
4. **Children.** Should children see Approvals, Family and the Vault at all? Should they get Warm, or our Study buddy style? If Study buddy stays, could you draw an outfit and a few lines for it?
5. **Screens you haven't drawn yet:**
   - the WhatsApp code
   - the AI plan
   - "What I learned"
   - the first live page
   - the invite join page
   - the co-admin sharing step

   We'll style them in your language and send you screenshots. Would you rather design them first?
6. **"Sign in Parents Gateway ↗"** on School forms: where should it go? There's no web page for signing that we can rely on.
7. **Demo data.** Maya's and Arjun's demo addresses are on real mail domains. We can't keep those in our repo, so in our copy we changed them to `maya@example.com`, `maya.work@example.com` and `arjun@example.com`, and regenerated the three review sheets that showed them. Could you make the same change in yours?
8. **Small accessibility tweaks** we'd like to make: the focus ring and switches in the darker sky (`#0E7DB8`) so they reach 3:1, and the 13px grey text a little darker. Is that OK?

Thanks again. This makes the product feel finished. We'll start with the shared look (tokens, fonts, shell, Otie, components), then do the pages in parallel.
