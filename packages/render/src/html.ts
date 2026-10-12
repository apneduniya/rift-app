import { createHash } from "node:crypto";
import type { ResultBlock, ResultDoc, ResultItem } from "@rift/core";

/**
 * A result document as a private web page (updates-and-pages §3.9). Our template only: every string
 * is escaped, no scripts, one stylesheet allowed by its hash in the CSP, links are https only.
 */
export function escapeHtml(text: string): string {
  return text.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c,
  );
}

const CSS = `:root{color-scheme:light;--ink:#25252d;--muted:#6e7078;--line:#e9e9eb;--brand:#1279bb;--warn:#a15c00;--urgent:#b42318}
*{box-sizing:border-box}body{margin:0;font:16px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:var(--ink);background:#fff}
main{max-width:680px;margin:0 auto;padding:32px 20px 64px}h1{font-size:28px;line-height:1.2;letter-spacing:-.02em;margin:0 0 4px}
.meta{color:var(--muted);font-size:14px;margin:0 0 28px}h2{font-size:13px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted);margin:28px 0 8px}
ul{margin:0;padding-left:20px}li{margin:4px 0}.item{padding:10px 0;border-bottom:1px solid var(--line)}.item:last-child{border-bottom:0}
.when{font-weight:600;margin-right:6px}.who,.src{color:var(--muted);font-size:14px}.detail{margin:2px 0 0;color:var(--muted)}
.badge{display:inline-block;font-size:12px;padding:1px 8px;border-radius:999px;background:#f2f4f7;margin-left:6px}
.callout{padding:12px 14px;border-radius:12px;background:#f3f8fc;margin:8px 0}.callout.warning{background:#fff7ed;color:var(--warn)}.callout.urgent{background:#fef3f2;color:var(--urgent)}
table{border-collapse:collapse;width:100%;font-size:15px}th,td{text-align:left;padding:8px 6px;border-bottom:1px solid var(--line)}th{color:var(--muted);font-weight:600}
a{color:var(--brand)}footer{margin-top:40px;color:var(--muted);font-size:13px}@media print{footer{display:none}main{padding:0}}`;

export const PAGE_CSS_HASH = `sha256-${createHash("sha256").update(CSS).digest("base64")}`;

function safeUrl(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === "https:" ? u.toString() : null;
  } catch {
    return null;
  }
}

function itemHtml(i: ResultItem): string {
  const src = i.source;
  const href = safeUrl(src?.url);
  const source = src
    ? href
      ? ` <a class="src" href="${escapeHtml(href)}" rel="noopener noreferrer nofollow">${escapeHtml(src.label)}</a>`
      : ` <span class="src">${escapeHtml(src.label)}</span>`
    : "";
  return `<div class="item">${i.when ? `<span class="when">${escapeHtml(i.when)}</span>` : ""}${escapeHtml(i.title)}${
    i.badge ? `<span class="badge">${escapeHtml(i.badge)}</span>` : ""
  }${i.who ? ` <span class="who">· ${escapeHtml(i.who)}</span>` : ""}${source}${i.detail ? `<p class="detail">${escapeHtml(i.detail)}</p>` : ""}</div>`;
}

function blockHtml(b: ResultBlock): string {
  switch (b.type) {
    case "heading":
      return `<h3>${escapeHtml(b.text)}</h3>`;
    case "text":
      return `<p>${escapeHtml(b.text)}</p>`;
    case "bullets":
      return `<ul>${b.items.map((t) => `<li>${escapeHtml(t)}</li>`).join("")}</ul>`;
    case "item":
      return itemHtml(b);
    case "callout":
      return `<div class="callout ${b.tone}">${escapeHtml(b.text)}</div>`;
    case "table":
      return `<table><thead><tr>${b.columns.map((c) => `<th>${escapeHtml(c)}</th>`).join("")}</tr></thead><tbody>${b.rows
        .map((r) => `<tr>${r.map((c) => `<td>${escapeHtml(c)}</td>`).join("")}</tr>`)
        .join("")}</tbody></table>`;
    case "actions":
      return ""; // actions belong to the chat, not the page
  }
}

export function renderPageHtml(
  doc: ResultDoc,
  meta: { madeAt: string; expiresOn: string },
): string {
  const sections = doc.sections
    .map(
      (s) =>
        `<section>${s.title ? `<h2>${escapeHtml(s.title)}</h2>` : ""}${s.blocks.map(blockHtml).join("")}</section>`,
    )
    .join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow,noarchive"><meta name="referrer" content="no-referrer">
<meta property="og:title" content="A page from Rift"><title>${escapeHtml(doc.title)} · Rift</title><style>${CSS}</style></head>
<body><main><h1>${escapeHtml(doc.title)}</h1><p class="meta">Made by Rift for you · ${escapeHtml(meta.madeAt)}</p>${sections}
<footer>Private link. It stops working on ${escapeHtml(meta.expiresOn)}.</footer></main></body></html>`;
}

/** Headers every page response must carry. */
export function pageHeaders(): Record<string, string> {
  return {
    "content-type": "text/html; charset=utf-8",
    "content-security-policy": `default-src 'none'; style-src '${PAGE_CSS_HASH}'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    "x-robots-tag": "noindex, nofollow, noarchive",
    "referrer-policy": "no-referrer",
    "cache-control": "private, no-store",
    "x-content-type-options": "nosniff",
    "strict-transport-security": "max-age=31536000; includeSubDomains",
  };
}

export const EXPIRED_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Rift</title><style>${CSS}</style></head><body><main><h1>This link has expired</h1><p class="meta">Ask Rift for a new one in WhatsApp.</p></main></body></html>`;
