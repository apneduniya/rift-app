# ADR-0028: Allow SIL OFL 1.1 for self-hosted fonts only (Inter and Instrument Serif)

- **Status:** Accepted (Adarsh, 2026-10-20)
- **Date:** 2026-10-20
- **Deciders:** Adarsh
- **Notion record:** to be logged
- **Related:** ADR-0011 (portal; Otie UI amendment), ADR-0020 (licence gate), [conventions §7](../engineering/conventions.md), [Otie UI integration](../design/otie-ui-integration.md) D2

## Context

- **The approved UI's fonts.** Shaurya's Otie UI was approved on 18 Oct 2026 and handed over in PR #17. Its titles are set in **Instrument Serif** and everything else in **Inter**. Both fonts are under the **SIL Open Font License 1.1** (OFL).
- **What the rules say.** The licence allowlist in conventions §7 is MIT, Apache-2.0, BSD, ISC, PostgreSQL and MPL-2.0; anything else needs an ADR.
- **Geist is already OFL.** ADR-0011 ("As built", 2026-10-17) kept Geist because "the demo's Manrope is OFL". But Geist is itself OFL 1.1, so the portal has shipped an OFL font since day one without a record.
- **What the gate can't see.** `pnpm check:licences` (ADR-0020) reads only installed npm packages. `next/font/google` downloads font files at build time, so the gate never sees font licences.

The OFL lets anyone use, embed and redistribute a font, including in commercial products. It forbids selling the font on its own, and modified versions can't use the reserved font name. It places no obligations on the software the font is embedded in. That makes it a font licence, not a copyleft code licence.

## Decision drivers

1. Ship the approved UI as designed.
2. Keep the code licence policy strict: no copyleft or source-available code.
3. No third-party requests from the browser (CSP `font-src 'self'`, privacy).

## Options considered

| Option | Pros | Cons |
|---|---|---|
| Allow OFL 1.1 for fonts only, self-hosted, unmodified | The approved design ships as is; covers Geist after the fact; no change for code | One more licence to track (fonts only) |
| Keep Geist, no serif | No ADR | Not the approved design |
| Load from Google Fonts at runtime | No files in our build | Blocked by our CSP; third-party requests; still OFL |

## Decision

- **OFL 1.1 is allowed for font files only.** That covers Inter, Instrument Serif and Geist (Geist retroactively).
- **Self-hosted, unmodified.** Fonts are loaded only through `next/font` (`next/font/google`, which downloads at build time and serves from our origin, or `next/font/local`). We don't subset by hand, rename or modify font files.
- **Never in the browser.** No runtime requests to Google Fonts or any font CDN; the CSP stays `font-src 'self'`.
- **Code is unaffected.** OFL is not allowed for any code dependency, and the npm licence gate (ADR-0020) is unchanged.
- **A new font needs a row.** Adding another font family means a row in conventions §7's font list, in the same PR.

## Consequences

- **Positive:** the approved UI ships with its fonts; the Geist gap is closed; no third-party font requests.
- **Negative / accepted risk:** font licences are checked by review, not by the gate. That's acceptable: there are three families and one place they are loaded (`app/layout.tsx`).
- **Follow-ups:** the foundation branch swaps Geist for Inter and Instrument Serif (WP0).

## Validation

- `app/layout.tsx` is the only place fonts are loaded.
- Zero font requests to other origins in the acceptance run (CSP-violation check).
- If we ever need to modify a font, that needs a new decision.

## References

- [SIL Open Font License 1.1](https://openfontlicense.org/open-font-license-official-text/)
- `apps/web/node_modules/next/dist/docs/01-app/01-getting-started/13-fonts.md` (Next 16.4 self-hosting)
