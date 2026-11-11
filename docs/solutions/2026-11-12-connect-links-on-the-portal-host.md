# Chat connect links must be built on the portal's URL, not the shared-pages host

- **Area:** toolhost config (`connectLinks`), staging hosts (ADR-0031)
- **Found by:** OT-064 (#91), a tester's "connect my gmail" on staging
- **Symptom:** Otie's "connect your Gmail" link opened the person's dashboard instead of the "Connect Gmail" page, every time, even after signing in.
- **Cause:** the toolhost built `/c/<token>` links on `PAGE_BASE_URL` (`share.heyotie.com`). Since the portal moved to Vercel, that host serves only `/p/<token>`, and `next.config.ts` redirects every other path to the portal's root, which drops the token. On a dev machine both URLs are `localhost:3000`, so it never showed up there. Vercel's request log showed it directly: `share…/c/<token>` 302 → `app…/` → `/home`.
- **Fix:** `connectLinksFromEnv` uses `PUBLIC_URL`, as ADR-0019 says and as the worker's reconnect links already did.
- **Rule for next time:** a link to a portal route uses `PUBLIC_URL`; only `/p/<token>` uses `PAGE_BASE_URL`. To debug a link that "goes to the wrong page", read the edge request log (`vercel-otie logs requests --json`): `requestHostname` and `pathType: redirect` show where it went.
