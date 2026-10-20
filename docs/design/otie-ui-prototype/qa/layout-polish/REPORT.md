# Portal layout polish: card alignment and Otie's message

Two fixes the user asked for. The design, demo data, bouncy motion and the onboarding (`index.html`, `app.js`, `styles.css`) are unchanged.

## What changed
**1. Cards line up.** On two-column pages, cards that sit side by side now share a real grid row, so they have the same top and bottom, and the next row starts level on both sides. Previously each column was its own stack. This is shared CSS (`.cols` and `.home`): the column stacks become `display:contents`, so cards keep their side and their one-column reading order. No fixed heights, so text is never clipped.
- Trip "Day by day" and Vault "Activity" each span two rows, lining up with the two cards beside them.
- On Home, Today spans "Asked of you" and "Waiting for your yes" when both show.
- Connections: "Family plans" moved into the empty slot beside WhatsApp, making a full 2×2. On one column it still comes last.
- Home uses the same column widths as the other two-column pages (it was 1.45fr with a 330px minimum), so the right column edge no longer shifts between pages.
- Gutters are 24px everywhere. Fixed School's doubled gap around the filter row (42px), Approvals' 18px gap, and the uneven top padding on cards without a title.

**2. Otie's message has its own space in the page head.** The head is now a grid with three parts that can't overlap: the title, the message space, and Otie.
- 1280px and wider: the message is in a column between the title and Otie.
- Narrower: it gets a row under the title, beside Otie.
- Phone: the title uses the full width, and the message sits beside Otie on the line.
- The space fits every message the portal actually sends, so showing or hiding one never moves the page. The text is filled in, still hidden, when the page draws, so the head is already the right size.
- The speech-bubble look, tail and spring animation are kept, with the tail always pointing at Otie.

Files: `portal.css`, `portal.html` (wrapper `.say` around `#bubble`), `portal.js` (1 line: pre-fill the hidden message), `portal-pages.js` (Connections layout, two `rows2` classes).

## Coverage
`qa/layout-polish/layout-check.mjs` measures the rendered page.
- Widths: 1440, 1920, 820 and 390. 1200 and 1280 (the band between head layouts) via `sizes=`. Reduced motion at 1440 and 390.
- Routes: Home, Approvals, Family, Connections, Vault, Login check, Automations, Settings, Week, School Aarav, School Ethan, Trip.
- Home also as Aarav (a child) and as Arjun with a handover ask waiting.
- Message, checked while fully visible (not after it hides):
  - the arrival line, the longest real line, and a made-up line far longer than any real one
  - real actions in the warm voice (the longest): Settings Warm, School Refresh, Connections remove account (via the dialog), Vault pause, Approvals No
- Checks:
  - the message never overlaps the eyebrow, title, subtitle or head buttons, and doesn't reach into Otie
  - it stays inside the head above its line
  - nothing sticks out sideways
  - head height and page position stay the same before, during and after a message
  - on two columns, side-by-side card edges line up (cards spanning two rows must line up with the first and last card beside them) and gutters are 24px
  - on one column, cards share one x position, gaps are 24px, and Home and Connections keep their reading order

## Results
- `layout-check.mjs`: **320/320 pass** (main run) and **108/108** at 1200 and 1280. No page errors.
- The longest real line runs 3 lines at 1440, 1920 and 390, and 2 at 820, all with 0px head change. The made-up line wraps to 5 lines on desktop (head grows 0–20px), 4 at 820 (+42px) and 6 at 390 (+60px), and still never covers anything.
- Existing `qa/portal-check.mjs all`: no sideways overflow on any of 21 routes at 1440, 820 or 390. All 10 form checks pass, reduced motion has 0 errors, and there are no page errors.
  - The full run first passed 42/43 checks. On phones the Settings colour swatch now sits under the fixed tab bar at scroll 0, so Puppeteer's tap hit the bar (reproduced 3/3; a user would scroll). The test now scrolls the swatch into view first. Journeys re-run: **33/33 pass**.
- Reviewed by eye: every route at 1440, the School and Home views at all widths, and the sheets below.

Review sheets in `review/`:
- `school-1440-before-after.jpg`
- `message-all-widths.jpg`
- `pages-1440-after.jpg`
- `narrow-after.jpg`

Raw captures stay out of git in `before/` and `after/` (regenerate with `node qa/layout-polish/layout-check.mjs shots`, then `make-review.mjs`).

## Known limits
- Paired rows give the shorter card some empty space at its bottom. Examples: Trip Budget, School Tests, and Home "What Otie did" when it has one item (Arjun or Aarav). This is the trade-off for level edges.
- The reserved message space costs height where there's no room beside the title. Head height compared with the baseline:
  - 1920: no change
  - 1440: 0 or +24px (the narrower title column wraps some subtitles to 2 lines: Family, Automations, Week, School Aarav)
  - 820: +49 to +84px
  - 390: +21 to +96px, usually about +75px. On phones Otie now stands in that strip instead of overlapping the title area.
- The reservation is sized for the longest real message (2 lines at 820, 3 at 390). If a more compact head matters more than never moving, `.say{min-height}` can be lowered per width. Longer messages would then push the page down when they appear.
- A message far longer than any real one makes the head taller rather than overlapping, so in that rare case the page does move.
- Full-page captures show the white nav highlight one row low. That's a capture artifact (the same happens in the baseline); viewport captures show it on the right item.
