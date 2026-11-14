import { posix } from "node:path";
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
/** Element nesting a real Office part never reaches. */
const MAX_XML_DEPTH = 256;
/** Word tables nested deeper than this are read as text of the enclosing cell. */
const MAX_TABLE_DEPTH = 8;
/** Excel's last column, XFD (zero-based); a reference past it is a broken or hostile file. */
const MAX_COLUMN = 16_383;

export class OfficeError extends Error {
  override name = "OfficeError";
}

/**
 * A part's XML as text. OOXML parts may be UTF-16 (with a byte-order mark); read as UTF-8 they
 * would fail as broken XML and the upload would be refused (review bot on #116).
 */
function xmlText(data: Buffer): string {
  if (data[0] === 0xff && data[1] === 0xfe) return new TextDecoder("utf-16le").decode(data);
  if (data[0] === 0xfe && data[1] === 0xff) return new TextDecoder("utf-16be").decode(data);
  return new TextDecoder("utf-8").decode(data);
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
            parts.set(entry.fileName, xmlText(Buffer.concat(chunks)));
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
  // Real documents nest a few dozen levels. A crafted part nested thousands deep is refused
  // before it can cost the parser more than it should (review bot on #116).
  let depth = 0;
  // saxes keeps one handler per event, so the close handler counts depth too.
  p.on("closetag", (t) => {
    depth -= 1;
    on.close?.(t.local);
  });
  p.on("opentag", (t) => {
    depth += 1;
    if (depth > MAX_XML_DEPTH) throw new OfficeError("XML nested too deep");
    if (!on.open) return;
    const attrs: Record<string, string> = {};
    for (const a of Object.values(t.attributes)) attrs[a.local] = a.value;
    on.open(t.local, attrs);
  });
  if (on.text) {
    p.on("text", (t) => on.text?.(t));
    // `<t><![CDATA[…]]></t>` is text too.
    p.on("cdata", (t) => on.text?.(t));
  }
  try {
    p.write(xml).close();
  } catch (error) {
    throw error instanceof OfficeError ? error : new OfficeError("broken XML");
  }
}

/** What a Word file with no text becomes. */
export const NO_TEXT =
  "[This Word file has no text Otie can read: it may hold only pictures, such as a scan. Ask them to send it as a photo or a PDF.]";
const CUT_NOTE = "[… cut here: the file is longer than Otie reads at once]";

const cut = (text: string): string =>
  text.length > MAX_OUTPUT_CHARS ? `${text.slice(0, MAX_OUTPUT_CHARS)}\n\n${CUT_NOTE}` : text;

/**
 * A Word document's body as text: paragraphs on their own lines, table cells joined with " | " and
 * one row per line, tabs and line breaks kept. A table inside a cell keeps the outer row (rows are a
 * stack; review bot on #116). Headers, footers, comments and tracked deletions are left out
 * (`delText` is never read, nor rows deleted or text moved away with Track Changes).
 */
export async function docxToText(data: Buffer): Promise<string> {
  const main = await mainPart(data, "word/document.xml");
  const parts = await readParts(data, (n) => n === main);
  const xml = parts.get(main);
  if (xml === undefined) throw new OfficeError("not a Word document");
  const lines: string[] = [];
  let line = "";
  let inText = false;
  let runs = 0;
  /**
   * Inside `mc:Fallback`: Word saves a text box twice (the modern `Choice` and a VML `Fallback`),
   * so the fallback copy is skipped (review bot on #116).
   */
  let fallback = 0;
  /** For each open `AlternateContent`, whether a `Choice` was read; for each `Choice`, skipped. */
  const chosen: boolean[] = [];
  const skippedChoice: boolean[] = [];
  /** Inside a tracked deletion of runs. */
  let deleted = 0;
  /**
   * Characters taken so far. Text stops being added once it passes the cap, while parsing, so a
   * small file of many tiny paragraphs can't make the box build gigabytes (review bot on #116).
   */
  let taken = 0;
  /** Set when anything was left out, so the text says it was cut whatever its final length. */
  let truncated = false;
  const take = (text: string) => {
    if (fallback > 0 || deleted > 0) return;
    // Text of a row or cell Track Changes deleted is never kept, so it never uses the budget
    // either: it can't push the live text past the cap (review bot on #116).
    if (rows.some((r) => deletedRows.has(r))) return;
    if (
      rows.some((r) => {
        const c = r.at(-1);
        return c !== undefined && deletedCells.has(c);
      })
    )
      return;
    if (taken > MAX_OUTPUT_CHARS) {
      truncated = true;
      return;
    }
    line += text;
    taken += text.length;
  };
  /**
   * Open table rows, innermost last; each cell is a list of its paragraphs, joined once when its
   * row ends (never rebuilt per paragraph: that was quadratic; review bot on #116).
   */
  const rows: string[][][] = [];
  /**
   * For each open `tr`, whether it is a row of its own. Tables nested deeper than
   * MAX_TABLE_DEPTH are flattened into the enclosing cell, so each closing row can't copy the
   * whole nest again (quadratic in the depth; review bot on #116).
   */
  const opened: boolean[] = [];
  /** Inside a row's properties, and the rows Track Changes deleted. */
  let inRowProps = false;
  const deletedRows = new WeakSet<string[][]>();
  let inCellProps = false;
  const deletedCells = new WeakSet<string[]>();
  const addToCell = (text: string) => {
    const cells = rows.at(-1);
    if (!cells) return false;
    if (cells.length === 0) cells.push([]);
    if (text) cells.at(-1)?.push(text);
    return true;
  };
  parse(xml, {
    open: (name) => {
      // Markup compatibility: one branch per `AlternateContent`, the first `Choice` (review bot
      // on #116). Later `Choice`s are skipped like the `Fallback`.
      if (name === "AlternateContent") {
        chosen.push(false);
        return;
      }
      if (name === "Choice") {
        const skip = chosen.at(-1) === true;
        skippedChoice.push(skip);
        if (skip) fallback += 1;
        else if (chosen.length) chosen[chosen.length - 1] = true;
        return;
      }
      // A text box's fallback copy, and text Track Changes moved away (`moveFrom`; it also
      // appears where it was moved to): skipped (review bot on #116).
      if (name === "Fallback" || name === "moveFrom") fallback += 1;
      else if (fallback > 0) return;
      else if (name === "trPr") inRowProps = true;
      // A deletion of runs (`w:del` outside row properties): its text, in `delText` or in an
      // equation's `m:t` or a drawing's `a:t`, is left out (review bot on #116).
      else if (name === "del" && !inRowProps) deleted += 1;
      else if (name === "tcPr") inCellProps = true;
      // A cell deleted with Track Changes: its text is left out when the row is built.
      else if (name === "cellDel" && inCellProps && opened.at(-1)) {
        const cell = rows.at(-1)?.at(-1);
        if (cell) deletedCells.add(cell);
      }
      // A row deleted with Track Changes: dropped when it closes.
      else if (name === "del" && inRowProps && opened.at(-1)) deletedRows.add(rows.at(-1) ?? []);
      else if (name === "t") inText = true;
      else if (name === "r") runs += 1;
      // A tab inside a run; `<w:tabs><w:tab/>` in paragraph properties are tab stops, not text.
      else if (name === "tab" && runs > 0) take("\t");
      else if (name === "br" || name === "cr") take("\n");
      // Word's non-breaking hyphen is an element, not text: "10‑15" must not become "1015".
      else if (name === "noBreakHyphen" && runs > 0) take("-");
      else if (name === "tr") {
        const own = rows.length < MAX_TABLE_DEPTH;
        opened.push(own);
        if (own) rows.push([]);
      } else if (name === "tc" && opened.at(-1)) rows.at(-1)?.push([]);
    },
    close: (name) => {
      // The fallback copy's closes are skipped as its opens are, before `runs` or `inText` change:
      // otherwise its `</w:r>`s pull `runs` below zero and every later tab is lost (review bot).
      if (name === "AlternateContent") {
        chosen.pop();
        return;
      }
      if (name === "Choice") {
        if (skippedChoice.pop()) fallback -= 1;
        return;
      }
      if (name === "Fallback" || name === "moveFrom") {
        fallback -= 1;
        return;
      }
      if (fallback > 0) return;
      if (name === "del" && deleted > 0 && !inRowProps) deleted -= 1;
      else if (name === "trPr") inRowProps = false;
      else if (name === "tcPr") inCellProps = false;
      else if (name === "t") inText = false;
      else if (name === "r") runs -= 1;
      else if (name === "p") {
        if (!addToCell(line)) lines.push(line);
        line = "";
      } else if (name === "tr" && opened.pop()) {
        const cells = rows.pop() ?? [];
        if (deletedRows.has(cells)) return;
        // Past the cap the row is still built from what it already holds (`take` bounded that),
        // so a row that crossed the cap keeps its text; the result says it was cut (review bot).
        if (taken > MAX_OUTPUT_CHARS) truncated = true;
        const row = cells
          .filter((paras) => !deletedCells.has(paras))
          .map((paras) => paras.join(" ").trim())
          .join(" | ");
        taken += cells.length * 3;
        if (!addToCell(row)) lines.push(row);
      }
    },
    text: (t) => {
      if (inText) take(t);
    },
  });
  if (line) lines.push(line);
  const text = cut(
    lines
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim(),
  );
  // A document of only pictures (a scanned notice pasted in) has no text: say so, so Otie asks
  // for a photo or a PDF instead of calling the file empty (review bot on #116).
  if (!text && !truncated) return NO_TEXT;
  // Text left out while parsing (review bot on #116): say so, even when what's left is short.
  return truncated && !text.endsWith(CUT_NOTE) ? `${text}\n\n${CUT_NOTE}`.trim() : text;
}

/**
 * The package's main part, as `_rels/.rels` names it (its `officeDocument` relationship), or
 * `fallback`: some writers name it `word/document2.xml` and the like (review bot on #116).
 */
async function mainPart(data: Buffer, fallback: string): Promise<string> {
  const rels = (await readParts(data, (n) => n === "_rels/.rels")).get("_rels/.rels");
  const found: string[] = [];
  if (rels !== undefined)
    parse(rels, {
      open: (name, a) => {
        if (name === "Relationship" && a["Type"]?.endsWith("/officeDocument") && a["Target"])
          found.push(posix.normalize(a["Target"].replace(/^\//, "")));
      },
    });
  const main = found[0];
  return main && !main.startsWith("..") ? main : fallback;
}

/**
 * A workbook relationship's target as a part name: relative to `xl/` ("worksheets/sheet1.xml",
 * "./worksheets/…", "../xl/worksheets/…") or absolute ("/xl/worksheets/…"), normalised so it
 * matches the zip's names (review bot on #116).
 */
const partPath = (target: string, dir = "xl"): string =>
  target.startsWith("/")
    ? posix.normalize(target.slice(1))
    : posix.normalize(posix.join(dir, target));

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
const csv = (v: string): string => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

/**
 * Excel's `_xHHHH_` escapes in cell text, decoded: `_x000D_` is a carriage return in a multi-line
 * cell, `_x005F_` a literal underscore (review bot on #116). Carriage returns become line breaks.
 */
const unescapeExcel = (text: string): string =>
  text
    .replace(/_x([0-9A-Fa-f]{4})_/g, (_m, h: string) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\r\n?/g, "\n");

/** Excel's built-in number formats that change how a number reads (ECMA-376 §18.8.30). */
const BUILTIN_CODES: Readonly<Record<number, string>> = {
  9: "0%",
  10: "0.00%",
  14: "mm-dd-yy",
  15: "d-mmm-yy",
  16: "d-mmm",
  17: "mmm-yy",
  18: "h:mm AM/PM",
  19: "h:mm:ss AM/PM",
  20: "h:mm",
  21: "h:mm:ss",
  22: "m/d/yy h:mm",
  45: "mm:ss",
  46: "[h]:mm:ss",
  47: "mm:ss.0",
  // East Asian locales' built-in dates and times, which such workbooks use without writing a
  // <numFmt> (review bot on #116); the exact pattern doesn't matter, only date or time.
  27: "yyyy-mm-dd",
  28: "yyyy-mm-dd",
  29: "yyyy-mm-dd",
  30: "m/d/yy",
  31: "yyyy-mm-dd",
  32: "h:mm",
  33: "h:mm:ss",
  34: "h:mm",
  35: "h:mm:ss",
  36: "yyyy-mm-dd",
  50: "yyyy-mm-dd",
  51: "yyyy-mm-dd",
  52: "yyyy-mm-dd",
  53: "yyyy-mm-dd",
  54: "yyyy-mm-dd",
  55: "h:mm",
  56: "h:mm:ss",
  57: "yyyy-mm-dd",
  58: "yyyy-mm-dd",
};

/** How a style shows a number. */
export interface Shown {
  kind: "date" | "datetime" | "time" | "percent" | "number";
  /** A time with seconds (`h:mm:ss`, `mm:ss`). */
  seconds: boolean;
  /** A time with hours; without, minutes and seconds (`mm:ss`). */
  hours: boolean;
  /** Elapsed time (`[h]:mm`): total hours, not the time of day. */
  elapsed: boolean;
  /** A time with minutes; `[s]` alone has none and shows total seconds. */
  minutes?: boolean;
  /**
   * Built-ins 34 and 35 are times in Chinese workbooks and dates in Japanese ones: a value with a
   * day part (>= 1) shows as a date, a fraction as a time (review bot on #116).
   */
  dayAware?: boolean;
}

const MAX_FORMAT_CODE = 255;

const NUMBER: Shown = { kind: "number", seconds: false, hours: false, elapsed: false };

/** A number format code read from its tokens outside quotes, escapes and [colour] brackets. */
export function formatOf(code: string): Shown {
  // Excel's own codes are under 255 characters. A longer one is crafted, and the patterns below
  // would backtrack over it for a long time on the box's event loop (review bot on #116).
  if (code.length > MAX_FORMAT_CODE) return NUMBER;
  // Quoted and escaped literals go first: `0 "[m]"` is a number with a label, not a time
  // (review bot on #116).
  // Before splitting into sections, so a `;` inside quotes doesn't cut a literal in half.
  const first = code.replace(/"[^"]*"|\\./g, "").split(";")[0] ?? "";
  const elapsed = /\[(h+|m+|s+)\]/i.test(first);
  const bare = first
    .replace(/\[(h+|m+|s+)\]/gi, (t) => t.slice(1, -1))
    .replace(/\[[^\]]*\]/g, "")
    .toLowerCase()
    .replace(/am\/pm|a\/p/g, "h");
  if (bare.includes("%")) return { ...NUMBER, kind: "percent" };
  // `[m]`, `[mm]` or `[s]` on their own are elapsed times, never dates (review bot on #116).
  if (elapsed && !/[dy]/.test(bare))
    return {
      kind: "time",
      seconds: bare.includes("s"),
      hours: bare.includes("h"),
      minutes: bare.includes("m"),
      elapsed,
    };
  // `m` right after an hour (`h:mm`, `hh.mm`, `h mm`) or right before seconds is minutes, not a
  // month: dot-separated times are common outside English (review bot on #116).
  const date =
    /[dy]/.test(bare) ||
    /(^|[^h:])m+([^m:]|$)/.test(bare.replace(/h+[^a-z0-9]*m+|m+[^a-z0-9]*s+/g, ""));
  const time = /h|s/.test(bare);
  const shape = { seconds: bare.includes("s"), hours: bare.includes("h"), elapsed };
  if (date && time) return { kind: "datetime", ...shape };
  if (date) return { ...NUMBER, kind: "date" };
  if (time) return { kind: "time", ...shape };
  return NUMBER;
}

/** The kind alone, for tests and callers that only need that. */
export const kindOf = (code: string): Shown["kind"] => formatOf(code).kind;

const builtinFormat = (id: number): Shown => {
  const code = BUILTIN_CODES[id];
  if (!code) return NUMBER;
  return id === 34 || id === 35 ? { ...formatOf(code), dayAware: true } : formatOf(code);
};

const two = (n: number) => String(n).padStart(2, "0");

/** A time of `seconds`, shaped as the format has it: `09:00`, `09:00:30`, `01:30`, `25:00:00`. */
function clock(seconds: number, f: Shown): string {
  const s = seconds % 60;
  const m = Math.floor(seconds / 60) % 60;
  const h = Math.floor(seconds / 3600);
  // `[s]` alone shows total seconds, `[m]` alone total minutes (review bot on #116).
  if (f.elapsed && !f.hours && f.minutes === false) return String(seconds);
  if (f.elapsed && !f.hours && !f.seconds) return String(Math.floor(seconds / 60));
  if (!f.hours) {
    // `mm:ss` counts minutes past the hour, `[mm]:ss` all of them.
    const mins = f.elapsed ? Math.floor(seconds / 60) : m;
    return `${two(mins)}:${two(s)}`;
  }
  return `${two(h)}:${two(m)}${f.seconds ? `:${two(s)}` : ""}`;
}

/**
 * A stored number as the sheet shows it: dates as ISO dates (Excel keeps them as day counts, so a
 * fee due 15 Dec 2026 is stored as 46371; review bot on #116), times with their seconds when the
 * format has them, elapsed times (`[h]:mm`) as total hours, percentages with their sign. Other
 * formats (currency, decimals) stay as the stored number.
 */
function shown(value: string, f: Shown, from1904: boolean): string {
  const n = Number(value);
  if (f.kind === "number" || value === "" || !Number.isFinite(n)) return value;
  if (f.kind === "percent") return `${Number((n * 100).toPrecision(12))}%`;
  const total = Math.round(n * 86_400);
  if (f.dayAware && Math.abs(n) >= 1) return shown(value, { ...NUMBER, kind: "date" }, from1904);
  if (f.kind === "time")
    // An elapsed time keeps its sign: an amount of time owed reads as owed (review bot on #116).
    return f.elapsed
      ? `${total < 0 ? "-" : ""}${clock(Math.abs(total), f)}`
      : clock(((total % 86_400) + 86_400) % 86_400, f);
  // Day 0 is 1899-12-30 in the 1900 system (which counts a 29 Feb 1900 that never was), 1904-01-01
  // in the 1904 one.
  const epoch = from1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
  const at = new Date(epoch + total * 1000);
  if (Number.isNaN(at.getTime())) return value;
  const day = at.toISOString().slice(0, 10);
  if (f.kind === "date") return day;
  return `${day} ${clock(((total % 86_400) + 86_400) % 86_400, { ...f, hours: true })}`;
}

/**
 * An Excel workbook as text: each sheet under "## <name>", one CSV line per row, cells as the
 * sheet shows them where that matters (dates, percentages; formulas by their last saved value,
 * never evaluated). The text is capped as it is built, so a small file of long repeated cells
 * can't grow it without limit (review bot on #116); long sheets are cut and say so.
 */
export async function xlsxToText(data: Buffer): Promise<string> {
  // The workbook part and its folder, as the package names them; its parts are found through its
  // relationships, never by fixed names alone.
  const main = await mainPart(data, "xl/workbook.xml");
  const dir = posix.dirname(main);
  // `posix.join`: a workbook at the zip's root has `dir` "." (review bot on #116).
  const relsPath = posix.join(dir, "_rels", `${posix.basename(main)}.rels`);
  const first = await readParts(data, (n) => n === main || n === relsPath);
  const workbook = first.get(main);
  if (workbook === undefined) throw new OfficeError("not an Excel workbook");

  const targets = new Map<string, string>();
  let sharedPath = posix.join(dir, "sharedStrings.xml");
  let stylesPath = posix.join(dir, "styles.xml");
  parse(first.get(relsPath) ?? "<Relationships/>", {
    open: (name, a) => {
      if (name !== "Relationship" || !a["Id"] || !a["Target"]) return;
      const path = partPath(a["Target"], dir);
      targets.set(a["Id"], path);
      if (a["Type"]?.endsWith("/sharedStrings")) sharedPath = path;
      else if (a["Type"]?.endsWith("/styles")) stylesPath = path;
    },
  });
  // Exactly the parts the relationships name, wherever they are: a sharedStrings at
  // `../sharedStrings.xml` is read, not silently blank (review bot on #116).
  const wanted = new Set([...targets.values(), sharedPath, stylesPath]);
  const parts = await readParts(data, (n) => wanted.has(n));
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
  parse(parts.get(stylesPath) ?? "<styleSheet/>", {
    open: (name, a) => {
      if (name === "numFmt" && a["numFmtId"] && a["formatCode"] !== undefined)
        formats.set(Number(a["numFmtId"]), formatOf(a["formatCode"]));
      else if (name === "cellXfs") inXfs = true;
      else if (name === "xf" && inXfs) {
        const id = Number(a["numFmtId"] ?? 0);
        styles.push(formats.get(id) ?? builtinFormat(id));
      }
    },
    close: (name) => {
      if (name === "cellXfs") inXfs = false;
    },
  });

  const shared: string[] = [];
  let si: string | null = null;
  let inT = false;
  /** Inside a phonetic guide (`rPh`): its reading isn't the cell's text (review bot on #116). */
  let phonetic = 0;
  parse(parts.get(sharedPath) ?? "<sst/>", {
    open: (name) => {
      if (name === "si") si = "";
      else if (name === "rPh") phonetic += 1;
      else if (name === "t" && phonetic === 0) inT = true;
    },
    close: (name) => {
      if (name === "t") inT = false;
      else if (name === "rPh") phonetic -= 1;
      else if (name === "si") {
        shared.push(unescapeExcel(si ?? ""));
        si = null;
      }
    },
    text: (t) => {
      // Capped like a cell's text: one shared string can be up to 30 MB (review bot on #116).
      if (inT && si !== null && si.length <= MAX_OUTPUT_CHARS) si += t;
    },
  });

  // A workbook whose sheets can't be found is refused, not turned into an empty text file that
  // Otie would read as "the file is empty".
  if (!sheets.some((sh) => parts.has(sh.path))) throw new OfficeError("no sheets found");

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
  // Each worksheet is parsed once, and all of them together at most MAX_TOTAL_BYTES: thousands of
  // <sheet> entries pointing at one large part would otherwise parse it thousands of times
  // (review bot on #116).
  const parsed = new Set<string>();
  let parsedChars = 0;
  for (const sheet of sheets) {
    const xml = parts.get(sheet.path);
    if (xml === undefined || full || parsed.has(sheet.path)) continue;
    parsed.add(sheet.path);
    parsedChars += xml.length;
    if (parsedChars > MAX_TOTAL_BYTES) {
      add(CUT_NOTE);
      full = true;
      break;
    }
    add(`## ${sheet.name}`);
    let rows = 0;
    /** The open row's cells by column, sparse: padded only while its capped line is written. */
    let row: Map<number, string> | null = null;
    let next = 0;
    let cell: { col: number; type: string; style: Shown; value: string } | null = null;
    let reading = false;
    parse(xml, {
      open: (name, a) => {
        if (name === "row") {
          rows += 1;
          next = 0;
          // Past the row cap or a full text, the row isn't read at all: its cells are skipped
          // as they come, not padded out first (review bot on #116).
          row = full || rows > MAX_ROWS_PER_SHEET ? null : new Map();
          if (rows === MAX_ROWS_PER_SHEET + 1) add(`[… more rows cut here]`);
        } else if (name === "c" && row) {
          // A cell without a reference follows the one before it (review bot on #116).
          const col = column(a["r"] ?? "") ?? next;
          if (col > MAX_COLUMN) throw new OfficeError("cell reference out of range");
          next = col + 1;
          const style = styles[Number(a["s"] ?? 0)] ?? NUMBER;
          cell = { col, type: a["t"] ?? "n", style, value: "" };
        } else if (name === "rPh") phonetic += 1;
        else if ((name === "v" || name === "t") && cell && phonetic === 0) reading = true;
      },
      close: (name) => {
        if (name === "v" || name === "t") reading = false;
        else if (name === "rPh") phonetic -= 1;
        else if (name === "c" && row && cell) {
          // An empty typed cell (`<c t="s"/>`) is empty, not shared string 0 or FALSE.
          if (cell.value === "") {
            cell = null;
            return;
          }
          const v =
            cell.type === "s"
              ? (shared[Number(cell.value)] ?? "")
              : cell.type === "b"
                ? cell.value === "1"
                  ? "TRUE"
                  : "FALSE"
                : cell.type === "n"
                  ? shown(cell.value, cell.style, from1904)
                  : cell.type === "inlineStr"
                    ? unescapeExcel(cell.value)
                    : cell.value;
          if (v !== "") row.set(cell.col, v);
          cell = null;
        } else if (name === "row" && row) {
          if (row.size > 0 && !full) {
            // Padded and built column by column, and stopped once it can't fit.
            const last = Math.max(...row.keys());
            let line = "";
            for (let i = 0; i <= last; i++) {
              line += `${i ? "," : ""}${csv(row.get(i) ?? "")}`;
              if (size + line.length > MAX_OUTPUT_CHARS) break;
            }
            add(line);
          }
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
