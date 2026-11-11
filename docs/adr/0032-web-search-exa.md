# ADR-0032: Search and read the web through Exa, in the toolhost

- **Status:** Accepted
- **Date:** 2026-10-31
- **Deciders:** Adarsh
- **Notion record:** to be logged (web search vendor)
- **Related:** ADR-0010 (action policy, taint), ADR-0016 §5 (no web tools in boxes), ADR-0004

## Context

Otie had no way to look anything up. The boxes' own web tools (Claude Code's `WebSearch`/`WebFetch`, Codex's `web_search`) are off by design (ADR-0016 §5): what comes from the web is outside content, and only our own tools fence it and taint the turn (ADR-0010 §4). The toolhost `web_search` that was to replace them was listed as P1 and never built, and nothing in the prompt said so. On 2026-10-31 a tester asked for bars showing a match; Otie gave confident picks from memory, then apologised that it couldn't check them. A rule now says it can't search; this ADR gives it search.

## Decision drivers

- Outside content must reach the model only through a toolhost tool that fences it and taints the turn.
- No new egress from the boxes; a URL the model picks must not reach our own network.
- Search and page text in few calls (a WhatsApp turn has little time).
- Cost and setup for a small beta; one key, server-side only.

## Options considered

| Option | Pros | Cons |
|---|---|---|
| A. Turn the boxes' built-in web tools back on | No code | Results bypass our fencing and taint; WebFetch needs box egress to any host |
| B. Brave Search API in the toolhost | Independent index, good on local places | Snippets only; reading a page needs our own fetcher (SSRF guard, HTML to text) |
| C. **Exa in the toolhost** | Search and page text from one vendor; Exa fetches pages on its side (no fetch from our network); BugleRock already uses it | Pricier per query; weaker on local places than Brave or Google |
| D. Google Programmable Search | Google's results | Daily quotas, stricter display terms, snippets only |

## Decision

C (Adarsh, 2026-10-31). Two tools in `packages/tools/src/tools/web.ts`, served by the toolhost to every turn:

- `web_search {query, limit≤8}`: Exa `POST /search` (`type: auto`), title, link, date and the first 500 characters of each result.
- `web_page {url}`: Exa `POST /contents`, the page's text up to 6,000 characters. http(s) only.

Both are `web.read` (read, auto: ADR-0010 §1 "web search, browse") with `untrustedOutput`: the result carries a notice, is fenced, and the turn is tainted, so nothing outward follows without the person's yes. As built (OT-009, 2026-11-04): in a tainted turn, `web_page` asks first for a link the person didn't send and Otie's recent searches in the chat didn't return (ADR-0010, "links from outside content ask first"). The key is `EXA_API_KEY`, in the toolhost only (Parameter Store, never in a box, a prompt or a log); errors carry Exa's status only. Without a key the tools answer that search isn't available, and the prompt tells Otie to say so and never present anything as checked.

We will not: enable the boxes' own web tools, fetch pages from our servers, or let web content trigger an outward action without approval. Otie still can't phone anyone or book (no browser for that; ADR-0025 legal check).

## Consequences

- Positive: Otie answers "where can we watch the match", opening hours, events and news with links.
- Negative: a new sub-processor (Exa sees the queries, not who asked); per-query cost; local-place quality to watch.
- Follow-ups: log in Notion; watch cost per family; consider Brave or Google Places for places if Exa is weak there.

## Validation

`packages/tools/src/web.test.ts`: request shape (key in the header only), trimming, http(s) only, errors, no key, and the results are untrusted.
