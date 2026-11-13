import { SaxesParser } from "saxes";
import yauzl from "yauzl";

/**
 * Word and Excel files to plain text, inside the family's box (ADR-0037 §8: files stay native).
 * The agent's file tool can't read .docx or .xlsx, so the box writes the text next to the upload
 * and Otie opens that. Both formats are zip files of XML: the zip is read with yauzl and the XML
 * with saxes (both permissive; jszip, which mammoth and exceljs use, is MIT-or-GPL and fails the
 * licence gate). Nothing here runs code from the file.
 */

/** Zip limits, checked from the central directory before anything is inflated (zip bombs). */
const MAX_ENTRIES = 5_000;
const MAX_ENTRY_BYTES = 30 * 1024 * 1024;
const MAX_TOTAL_BYTES = 60 * 1024 * 1024;
/** The text Otie gets: a long spreadsheet is cut, and says so. */
const MAX_OUTPUT_CHARS = 500_000;
const MAX_ROWS_PER_SHEET = 5_000;

export class OfficeError extends Error {
  override name = "OfficeError";
}

/** The parts of the zip we need, inflated, after checking the whole zip against the limits. */
async function readParts(
  data: Buffer,
  wanted: (name: string) => boolean,
): Promise<Map<string, string>> {
  const zip = await new Promise<yauzl.ZipFile>((resolve, reject) =>
    yauzl.fromBuffer(data, { lazyEntries: true, validateEntrySizes: true }, (e, z) =>
      e || !z ? reject(new OfficeError("not a zip file")) : resolve(z),
    ),
  );
  const parts = new Map<string, string>();
  let entries = 0;
  let total = 0;
  try {
    await new Promise<void>((resolve, reject) => {
      zip.on("error", () => reject(new OfficeError("broken zip file")));
      zip.on("end", () => resolve());
      zip.on("entry", (entry: yauzl.Entry) => {
        entries += 1;
        total += entry.uncompressedSize;
        if (
          entries > MAX_ENTRIES ||
          entry.uncompressedSize > MAX_ENTRY_BYTES ||
          total > MAX_TOTAL_BYTES
        )
          return reject(new OfficeError("file too large once unpacked"));
        if (!wanted(entry.fileName)) return zip.readEntry();
        zip.openReadStream(entry, (e, stream) => {
          if (e || !stream) return reject(new OfficeError("broken zip entry"));
          const chunks: Buffer[] = [];
          stream.on("data", (c: Buffer) => chunks.push(c));
          stream.on("error", () => reject(new OfficeError("broken zip entry")));
          stream.on("end", () => {
            parts.set(entry.fileName, Buffer.concat(chunks).toString("utf8"));
            zip.readEntry();
          });
        });
      });
      zip.readEntry();
    });
  } finally {
    zip.close();
  }
  return parts;
}

/** Runs saxes over `xml`, calling `on` for each event; a malformed part is an OfficeError. */
function parse(
  xml: string,
  on: {
    open?: (name: string, attrs: Record<string, string>) => void;
    close?: (name: string) => void;
    text?: (text: string) => void;
  },
): void {
  const p = new SaxesParser();
  p.on("error", () => {
    throw new OfficeError("broken XML");
  });
  if (on.open)
    p.on("opentag", (t) =>
      on.open?.(
        t.name,
        Object.fromEntries(Object.entries(t.attributes).map(([k, v]) => [k, String(v)])),
      ),
    );
  if (on.close) p.on("closetag", (t) => on.close?.(t.name));
  if (on.text) p.on("text", (t) => on.text?.(t));
  try {
    p.write(xml).close();
  } catch (error) {
    throw error instanceof OfficeError ? error : new OfficeError("broken XML");
  }
}

const cut = (text: string): string =>
  text.length > MAX_OUTPUT_CHARS
    ? `${text.slice(0, MAX_OUTPUT_CHARS)}\n\n[… cut here: the file is longer than Otie reads at once]`
    : text;

/**
 * A Word document's body as text: paragraphs on their own lines, table cells joined with " | " and
 * one row per line, tabs and line breaks kept. Headers, footers, comments and tracked deletions are
 * left out (`w:delText` is never read).
 */
export async function docxToText(data: Buffer): Promise<string> {
  const parts = await readParts(data, (n) => n === "word/document.xml");
  const xml = parts.get("word/document.xml");
  if (xml === undefined) throw new OfficeError("not a Word document");
  const lines: string[] = [];
  let line = "";
  let inText = false;
  let cells: string[] | null = null;
  const endParagraph = () => {
    if (cells)
      cells[cells.length - 1] = `${cells.at(-1) ?? ""}${cells.at(-1) ? " " : ""}${line}`.trim();
    else lines.push(line);
    line = "";
  };
  parse(xml, {
    open: (name) => {
      if (name === "w:t") inText = true;
      else if (name === "w:tab") line += "\t";
      else if (name === "w:br" || name === "w:cr") line += "\n";
      else if (name === "w:tr") cells = [];
      else if (name === "w:tc") cells?.push("");
    },
    close: (name) => {
      if (name === "w:t") inText = false;
      else if (name === "w:p") endParagraph();
      else if (name === "w:tr" && cells) {
        lines.push(cells.join(" | "));
        cells = null;
      }
    },
    text: (t) => {
      if (inText) line += t;
    },
  });
  if (line) endParagraph();
  return cut(
    lines
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim(),
  );
}

/** "B3" → 1 (the zero-based column). */
const column = (ref: string): number => {
  let n = 0;
  for (const ch of /^[A-Z]+/.exec(ref)?.[0] ?? "A") n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
};

/** A spreadsheet cell as CSV: quoted when it holds a comma, quote or line break. */
const csv = (v: string): string => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

/**
 * An Excel workbook as text: each sheet under "## <name>", one CSV line per row, cells as the
 * file stores them (shared and inline strings, numbers and booleans as written; formulas by their
 * last saved value, never evaluated). Long sheets are cut and say so.
 */
export async function xlsxToText(data: Buffer): Promise<string> {
  const parts = await readParts(
    data,
    (n) =>
      n === "xl/workbook.xml" ||
      n === "xl/_rels/workbook.xml.rels" ||
      n === "xl/sharedStrings.xml" ||
      /^xl\/worksheets\/[^/]+\.xml$/.test(n),
  );
  const workbook = parts.get("xl/workbook.xml");
  if (workbook === undefined) throw new OfficeError("not an Excel workbook");

  const targets = new Map<string, string>();
  parse(parts.get("xl/_rels/workbook.xml.rels") ?? "<Relationships/>", {
    open: (name, a) => {
      if (name === "Relationship" && a["Id"] && a["Target"])
        targets.set(a["Id"], `xl/${a["Target"].replace(/^\/?xl\//, "")}`);
    },
  });
  const sheets: Array<{ name: string; path: string }> = [];
  parse(workbook, {
    open: (name, a) => {
      if (name === "sheet" && a["name"] && a["r:id"]) {
        const path = targets.get(a["r:id"]);
        if (path) sheets.push({ name: a["name"], path });
      }
    },
  });

  const shared: string[] = [];
  let si: string | null = null;
  let inT = false;
  parse(parts.get("xl/sharedStrings.xml") ?? "<sst/>", {
    open: (name) => {
      if (name === "si") si = "";
      else if (name === "t") inT = true;
    },
    close: (name) => {
      if (name === "t") inT = false;
      else if (name === "si") {
        shared.push(si ?? "");
        si = null;
      }
    },
    text: (t) => {
      if (inT && si !== null) si += t;
    },
  });

  const out: string[] = [];
  for (const sheet of sheets) {
    const xml = parts.get(sheet.path);
    if (xml === undefined) continue;
    out.push(`## ${sheet.name}`);
    let rows = 0;
    let row: string[] | null = null;
    let cell: { col: number; type: string; value: string } | null = null;
    let reading = false;
    parse(xml, {
      open: (name, a) => {
        if (name === "row") row = [];
        else if (name === "c" && row)
          cell = { col: column(a["r"] ?? ""), type: a["t"] ?? "n", value: "" };
        else if ((name === "v" || name === "t") && cell) reading = true;
      },
      close: (name) => {
        if (name === "v" || name === "t") reading = false;
        else if (name === "c" && row && cell) {
          const v =
            cell.type === "s"
              ? (shared[Number(cell.value)] ?? "")
              : cell.type === "b"
                ? cell.value === "1"
                  ? "TRUE"
                  : "FALSE"
                : cell.value;
          while (row.length < cell.col) row.push("");
          row[cell.col] = v;
          cell = null;
        } else if (name === "row" && row) {
          rows += 1;
          if (rows <= MAX_ROWS_PER_SHEET && row.some((v) => v !== ""))
            out.push(row.map(csv).join(","));
          else if (rows === MAX_ROWS_PER_SHEET + 1) out.push(`[… more rows cut here]`);
          row = null;
        }
      },
      text: (t) => {
        if (reading && cell) cell.value += t;
      },
    });
    out.push("");
  }
  return cut(out.join("\n").trim());
}
