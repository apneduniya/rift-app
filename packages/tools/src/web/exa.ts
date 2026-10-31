/**
 * Web search and page reading for Otie, through Exa (ADR-0032). Runs in the toolhost only: the
 * boxes' own web tools stay off (ADR-0016 §5), so everything read from the web reaches the model
 * through a tool whose output is fenced and taints the turn (ADR-0010 §4). Exa fetches pages on
 * its side, so a URL the model picks never reaches our network. The key stays here.
 */
export interface WebResult {
  title: string;
  url: string;
  published: string | null;
  /** The start of the page's text. */
  snippet: string;
}

export interface WebPage {
  title: string;
  url: string;
  text: string;
}

export interface WebClient {
  search(query: string, limit: number): Promise<{ ok: true; results: WebResult[] } | WebError>;
  read(url: string): Promise<{ ok: true; page: WebPage } | WebError>;
}

export interface WebError {
  ok: false;
  error: string;
}

export const EXA_API_BASE = "https://api.exa.ai";
const SNIPPET_CHARS = 500;
export const PAGE_CHARS = 6000;
const TIMEOUT_MS = 20_000;

interface ExaItem {
  title?: string | null;
  url?: string;
  publishedDate?: string | null;
  text?: string | null;
}

const clean = (s: string) => s.replace(/\s+/g, " ").trim();

export class ExaWeb implements WebClient {
  private readonly base: string;

  constructor(
    private readonly apiKey: string,
    private readonly f: typeof fetch = fetch,
    base = EXA_API_BASE,
  ) {
    if (!apiKey) throw new Error("EXA_API_KEY is not set");
    this.base = base.replace(/\/+$/, "");
  }

  async search(query: string, limit: number) {
    const r = await this.call("/search", {
      query,
      numResults: limit,
      type: "auto",
      contents: { text: { maxCharacters: SNIPPET_CHARS } },
    });
    if (!r.ok) return r;
    const results = r.items.flatMap((i) =>
      i.url
        ? [
            {
              title: clean(i.title ?? "") || i.url,
              url: i.url,
              published: i.publishedDate ? i.publishedDate.slice(0, 10) : null,
              snippet: clean(i.text ?? "").slice(0, SNIPPET_CHARS),
            },
          ]
        : [],
    );
    return { ok: true as const, results };
  }

  async read(url: string) {
    const r = await this.call("/contents", { urls: [url], text: { maxCharacters: PAGE_CHARS } });
    if (!r.ok) return r;
    const item = r.items[0];
    if (!item?.text) return { ok: false as const, error: "That page couldn't be read." };
    return {
      ok: true as const,
      page: {
        title: clean(item.title ?? "") || url,
        url: item.url ?? url,
        text: item.text.trim().slice(0, PAGE_CHARS),
      },
    };
  }

  /** One call; errors carry Exa's status only, never the request or the key. */
  private async call(
    path: string,
    body: object,
  ): Promise<{ ok: true; items: ExaItem[] } | WebError> {
    let res: Response;
    try {
      res = await this.f(`${this.base}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": this.apiKey },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      return { ok: false, error: "Web search didn't answer. Try again in a moment." };
    }
    if (!res.ok) return { ok: false, error: `Web search failed (${res.status}).` };
    const data = (await res.json().catch(() => null)) as { results?: ExaItem[] } | null;
    return { ok: true, items: Array.isArray(data?.results) ? data.results : [] };
  }
}
