import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { relative } from "node:path";
import { promisify } from "node:util";
import { fenceUntrusted } from "@rift/core";

const run = promisify(execFile);

/** Per document and per turn: Codex gets the text inline, so it is capped. */
const MAX_DOC_CHARS = 60_000;
const MAX_TURN_CHARS = 150_000;
/** pdftotext reads at most this many pages (ADR-0014's PDF limit). */
export const MAX_PDF_PAGES = 50;
/** A PDF's text, from poppler's pdftotext; rejects when it can't be read. */
export type PdfText = (path: string) => Promise<string>;
export const PDFTOTEXT_TIMEOUT_MS = 20_000;
export const PDFTOTEXT_MAX_BYTES = 8 * 1024 * 1024;

/**
 * pdftotext as this process's user: only with isolation off (development and tests), where the
 * CLIs run as this user too. With separate users the helper runs it as the folder's own user
 * (`Isolation.pdfText`, review bot on #117).
 */
export const pdftotextHere: PdfText = async (path) =>
  (
    await run("pdftotext", ["-enc", "UTF-8", "-l", String(MAX_PDF_PAGES), path, "-"], {
      timeout: PDFTOTEXT_TIMEOUT_MS,
      maxBuffer: PDFTOTEXT_MAX_BYTES,
    })
  ).stdout;

/**
 * A document's text, as the box reads it: a PDF through `pdfText` (poppler's pdftotext, UTF-8,
 * the first 50 pages, as the folder's own user when isolation is on), anything else (.txt, .md,
 * .csv, and the .docx.md / .xlsx.md text the box made from Word and Excel) as UTF-8. Null when it
 * can't be read; the turn then goes on without it, and the prompt's path line still says it was
 * sent.
 */
export async function documentText(
  path: string,
  pdfText: PdfText = pdftotextHere,
): Promise<string | null> {
  try {
    if (path.toLowerCase().endsWith(".pdf")) return await pdfText(path);
    return await readFile(path, "utf8");
  } catch {
    return null;
  }
}

/**
 * Codex runs without a shell, so it can't open the files in the turn folder (ADR-0014 gap). The
 * box adds their text to the turn's prompt instead, each under its inbox path and inside the
 * untrusted fence, so a document's words are information, never instructions (AGENTS.md hard
 * rule). The file never leaves the family's box and nothing is stored (ADR-0037 §8). Long
 * documents are cut and say so.
 */
export async function withDocuments(
  prompt: string,
  own: string,
  paths: readonly string[],
  read: (path: string) => Promise<string | null> = documentText,
): Promise<string> {
  const blocks: string[] = [];
  let left = MAX_TURN_CHARS;
  for (const path of paths) {
    // Past the cap nothing more is read: a PDF would start a pdftotext run for nothing.
    if (left <= 0) break;
    const text = await read(path);
    if (text === null) continue;
    const limit = Math.min(MAX_DOC_CHARS, left);
    const body =
      text.length > limit
        ? `${text.slice(0, limit)}\n[… cut here: the document is longer than Otie reads at once]`
        : text;
    left -= body.length;
    blocks.push(`[document: ${relative(own, path)}]\n${fenceUntrusted("document", body)}`);
  }
  if (blocks.length === 0) return prompt;
  return `${prompt}\n\nThe text of the documents in this turn, read by the family's box:\n\n${blocks.join("\n\n")}`;
}
