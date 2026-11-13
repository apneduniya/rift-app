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
/** Excel's last column, XFD (zero-based); a reference past it is a broken or hostile file. */
const MAX_COLUMN = 16_383;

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

/**
 * Runs saxes over `xml`, calling `on` for each event; a malformed part is an OfficeError. Elements
 * and attributes are matched by their local name, so a file that writes its namespaces with another
 * prefix (`<x:sheet>`, as some .NET exporters do) reads the same (review bot on #116).
 */
function parse(
  xml: string,
  on: {
    open?: (name: string, attrs: Record<string, string>) => void;
    close?: (name: string) => void;
    text?: (text: string) => void;
  },
): void {
  const p = new SaxesParser({ xmlns: true });
  p.on("error", () => {
    throw new OfficeError("broken XML");
  });
  if (on.open)
    p.on("opentag", (t) => {
      const attrs: Record<string, string> = {};
      for (const a of Object.values(t.attributes)) attrs[a.local] = a.value;
      on.open?.(t.local, attrs);
    });
  if (on.close) p.on("closetag", (t) => on.close?.(t.local));
  if (on.text) p.on("text", (t) => on.text?.(t));
  try {
    p.write(xml).close();
  } catch (error) {
    throw error instanceof OfficeError ? error : new OfficeError("broken XML");
  }
}

const CUT_NOTE = "[… cut here: the file is longer than Otie reads at once]";

const cut = (text: string): string =>
  text.length > MAX_OUTPUT_CHARS ? `${text.slice(0, MAX_OUTPUT_CHARS)}\n\n${CUT_NOTE}` : text;

/**
 * A Word document's body as text: paragraphs on their own lines, table cells joined with " | " and
 * one row per line, tabs and line breaks kept. A table inside a cell keeps the outer row (rows are a
 * stack; review bot on #116). Headers, footers, comments and tracked deletions are left out
 * (`delText` is never read).
 */
export async function docxToText(data: Buffer): Promise<string> {
  const parts = await readParts(data, (n) => n === "word/document.xml");
  const xml = parts.get("word/document.xml");
  if (xml === undefined) throw new OfficeError("not a Word document");
  const lines: string[] = [];
  let line = "";
  let inText = false;
  /** Open table rows, innermost last; each holds its cells' text so far. */
  const rows: string[][] = [];
  const addToCell = (text: string) => {
    const cells = rows.at(-1);
    if (!cells) return false;
    const last = cells.at(-1) ?? "";
    cells[Math.max(cells.length - 1, 0)] = `${last}${last && text ? " " : ""}${text}`.trim();
    return true;
  };
  parse(xml, {
    open: (name) => {
      if (name === "t") inText = true;
      else if (name === "tab") line += "\t";
      else if (name === "br" || name === "cr") line += "\n";
      else if (name === "tr") rows.push([]);
      else if (name === "tc") rows.at(-1)?.push("");
    },
    close: (name) => {
      if (name === "t") inText = false;
      else if (name === "p") {
        if (!addToCell(line)) lines.push(line);
        line = "";
      } else if (name === "tr") {
        const row = rows.pop()?.join(" | ") ?? "";
        if (!addToCell(row)) lines.push(row);
      }
    },
    text: (t) => {
      if (inText) line += t;
    },
  });
  if (line) lines.push(line);
  return cut(
    lines
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim(),
  );
}

/** "B3" → 1 (the zero-based column); `null` when the reference has no column letters. */
const column = (ref: string): number | null => {
  const letters = /^[A-Z]+/.exec(ref)?.[0];
  if (!letters) return null;
  let n = 0;
  for (const ch of letters) {
    n = n * 26 + (ch.charCodeAt(0) - 64);
    // Past XFD: refused before the row grows to it (review bot on #116).
    if (n - 1 > MAX_COLUMN) throw new OfficeError("cell reference out of range");
  }
  return n - 1;
};

/** A spreadsheet cell as CSV: quoted when it holds a comma, quote or line break. */
const csv = (v: string): string => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

/** Excel's built-in number formats that are dates or times, and those that are percentages. */
const BUILTIN_DATES = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);
const BUILTIN_PERCENT = new Set([9, 10]);

/** How a style shows a number: as a date (with or without a time), a time, a percentage, or as is. */
type Shown = "date" | "datetime" | "time" | "percent" | "number";

/** A number format code's kind, from its tokens outside quotes, escapes and [colour] brackets. */
export function kindOf(code: string): Shown {
  const bare = (code.split(";")[0] ?? "")
    .replace(/"[^"]*"|\\.|\[[^\]]*\]/g, "")
    .toLowerCase()
    .replace(/am\/pm|a\/p/g, "h");
  if (bare.includes("%")) return "percent";
  const date = /[dy]/.test(bare) || /(^|[^h:])m+([^m:]|$)/.test(bare.replace(/[hs]+:?m+/g, ""));
  const time = /h|s/.test(bare);
  if (date && time) return "datetime";
  if (date) return "date";
  if (time) return "time";
  return "number";
}

function builtinKind(id: number): Shown {
  if (BUILTIN_PERCENT.has(id)) return "percent";
  if (!BUILTIN_DATES.has(id)) return "number";
  if (id === 22) return "datetime";
  if (id >= 18 && id <= 21) return "time";
  if (id >= 45) return "time";
  return "date";
}

/**
 * A stored number as the sheet shows it: dates as ISO dates (Excel keeps them as day counts, so a
 * fee due 15 Dec 2026 is stored as 46371; review bot on #116), percentages with their sign. Other
 * formats (currency, decimals) stay as the stored number.
 */
function shown(value: string, kind: Shown, from1904: boolean): string {
  const n = Number(value);
  if (kind === "number" || value === "" || !Number.isFinite(n)) return value;
  if (kind === "percent") return `${Number((n * 100).toPrecision(12))}%`;
  // Day 0 is 1899-12-30 in the 1900 system (which counts a 29 Feb 1900 that never was), 1904-01-01
  // in the 1904 one.
  const epoch = from1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
  const at = new Date(epoch + Math.round(n * 86_400) * 1000);
  if (Number.isNaN(at.getTime())) return value;
  const iso = at.toISOString();
  if (kind === "date") return iso.slice(0, 10);
  if (kind === "time") return iso.slice(11, 16);
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)}`;
}

/**
 * An Excel workbook as text: each sheet under "## <name>", one CSV line per row, cells as the
 * sheet shows them where that matters (dates, percentages; formulas by their last saved value,
 * never evaluated). The text is capped as it is built, so a small file of long repeated cells
 * can't grow it without limit (review bot on #116); long sheets are cut and say so.
 */
export async function xlsxToText(data: Buffer): Promise<string> {
  const parts = await readParts(
    data,
    (n) =>
      n === "xl/workbook.xml" ||
      n === "xl/_rels/workbook.xml.rels" ||
      n === "xl/sharedStrings.xml" ||
      n === "xl/styles.xml" ||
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
  let from1904 = false;
  parse(workbook, {
    open: (name, a) => {
      if (name === "workbookPr") from1904 = a["date1904"] === "1" || a["date1904"] === "true";
      // `r:id` by its local name, `id`.
      else if (name === "sheet" && a["name"] && a["id"]) {
        const path = targets.get(a["id"]);
        if (path) sheets.push({ name: a["name"], path });
      }
    },
  });

  // Each style (`s` on a cell) → how it shows a number.
  const formats = new Map<number, Shown>();
  const styles: Shown[] = [];
  let inXfs = false;
  parse(parts.get("xl/styles.xml") ?? "<styleSheet/>", {
    open: (name, a) => {
      if (name === "numFmt" && a["numFmtId"] && a["formatCode"] !== undefined)
        formats.set(Number(a["numFmtId"]), kindOf(a["formatCode"]));
      else if (name === "cellXfs") inXfs = true;
      else if (name === "xf" && inXfs) {
        const id = Number(a["numFmtId"] ?? 0);
        styles.push(formats.get(id) ?? builtinKind(id));
      }
    },
    close: (name) => {
      if (name === "cellXfs") inXfs = false;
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
  let size = 0;
  let full = false;
  /** Adds a line unless the text is full; the first line that doesn't fit ends it with the note. */
  const add = (text: string): void => {
    if (full) return;
    if (size + text.length + 1 > MAX_OUTPUT_CHARS) {
      out.push(CUT_NOTE);
      full = true;
      return;
    }
    out.push(text);
    size += text.length + 1;
  };
  for (const sheet of sheets) {
    const xml = parts.get(sheet.path);
    if (xml === undefined || full) continue;
    add(`## ${sheet.name}`);
    let rows = 0;
    let row: string[] | null = null;
    let next = 0;
    let cell: { col: number; type: string; style: Shown; value: string } | null = null;
    let reading = false;
    parse(xml, {
      open: (name, a) => {
        if (name === "row") {
          row = [];
          next = 0;
        } else if (name === "c" && row) {
          // A cell without a reference follows the one before it (review bot on #116).
          const col = column(a["r"] ?? "") ?? next;
          if (col > MAX_COLUMN) throw new OfficeError("cell reference out of range");
          next = col + 1;
          const style = styles[Number(a["s"] ?? 0)] ?? "number";
          cell = { col, type: a["t"] ?? "n", style, value: "" };
        } else if ((name === "v" || name === "t") && cell) reading = true;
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
                : cell.type === "n"
                  ? shown(cell.value, cell.style, from1904)
                  : cell.value;
          while (row.length < cell.col) row.push("");
          row[cell.col] = v;
          cell = null;
        } else if (name === "row" && row) {
          rows += 1;
          if (rows <= MAX_ROWS_PER_SHEET && row.some((v) => v !== "")) {
            // Built cell by cell and stopped once it can't fit, never joined whole first.
            let line = "";
            for (const [i, v] of row.entries()) {
              line += `${i ? "," : ""}${csv(v)}`;
              if (size + line.length > MAX_OUTPUT_CHARS) break;
            }
            add(line);
          } else if (rows === MAX_ROWS_PER_SHEET + 1) add(`[… more rows cut here]`);
          row = null;
        }
      },
      text: (t) => {
        if (reading && cell && cell.value.length <= MAX_OUTPUT_CHARS) cell.value += t;
      },
    });
    add("");
  }
  return out.join("\n").trim();
}
