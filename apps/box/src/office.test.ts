import { describe, expect, it } from "vitest";
import yazl from "yazl";
import { docxToText, kindOf, NO_TEXT, OfficeError, xlsxToText } from "./office.js";

/** A zip of these parts, built the way Word and Excel write theirs. */
function zipOf(parts: Record<string, string | Buffer>): Promise<Buffer> {
  const zip = new yazl.ZipFile();
  for (const [name, body] of Object.entries(parts))
    zip.addBuffer(typeof body === "string" ? Buffer.from(body) : body, name);
  zip.end();
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    zip.outputStream.on("data", (c: Buffer) => chunks.push(c));
    zip.outputStream.on("end", () => resolve(Buffer.concat(chunks)));
    zip.outputStream.on("error", reject);
  });
}

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const docx = (body: string) =>
  zipOf({
    "word/document.xml": `<?xml version="1.0"?><w:document ${W}><w:body>${body}</w:body></w:document>`,
  });
const p = (...runs: string[]) =>
  `<w:p>${runs.map((r) => `<w:r><w:t xml:space="preserve">${r}</w:t></w:r>`).join("")}</w:p>`;

/** A paragraph holding a text box, saved as Word does: a Choice and a Fallback copy. */
const box = (inner: string) =>
  `<w:p><w:r><mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice Requires="wps"><w:txbxContent>${inner}</w:txbxContent></mc:Choice><mc:Fallback><w:txbxContent>${inner}</w:txbxContent></mc:Fallback></mc:AlternateContent></w:r></w:p>`;

describe("Word documents to text (ADR-0037 §8)", () => {
  it("keeps paragraphs, runs, tabs, breaks and tables, and never tracked deletions", async () => {
    const body = [
      p("Demo day ", "plan"),
      `<w:p><w:r><w:t>Time</w:t><w:tab/><w:t>Who</w:t><w:br/><w:t>9 am</w:t></w:r></w:p>`,
      `<w:p><w:r><w:delText>secret old line</w:delText></w:r></w:p>`,
      `<w:tbl><w:tr><w:tc>${p("Slot")}</w:tc><w:tc>${p("Speaker")}</w:tc></w:tr>`,
      `<w:tr><w:tc>${p("10:00")}</w:tc><w:tc>${p("Maya &amp; Ravi")}</w:tc></w:tr></w:tbl>`,
      p("Thanks"),
    ].join("");
    expect(await docxToText(await docx(body))).toBe(
      "Demo day plan\nTime\tWho\n9 am\n\nSlot | Speaker\n10:00 | Maya & Ravi\nThanks",
    );
  });

  it("keeps the outer row of a table inside a table cell (review bot on #116)", async () => {
    const inner = `<w:tbl><w:tr><w:tc>${p("a")}</w:tc><w:tc>${p("b")}</w:tc></w:tr></w:tbl>`;
    const body = `<w:tbl><w:tr><w:tc>${p("Left")}</w:tc><w:tc>${inner}</w:tc><w:tc>${p("Right")}</w:tc></w:tr></w:tbl>`;
    expect(await docxToText(await docx(body))).toBe("Left | a | b | Right");
  });

  it("stays linear on a cell of many tiny paragraphs, and stops taking text at the cap (review bot on #116)", async () => {
    const many = Array.from({ length: 200_000 }, () => "<w:p><w:r><w:t>a</w:t></w:r></w:p>").join(
      "",
    );
    const started = Date.now();
    const text = await docxToText(await docx(`<w:tbl><w:tr><w:tc>${many}</w:tc></w:tr></w:tbl>`));
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(text.length).toBeLessThan(600_000);
    expect(text.startsWith("a a a")).toBe(true);
  });

  it("flattens deeply nested tables instead of rebuilding them at every level (review bot on #116)", async () => {
    // Deeper than the 8 levels read as tables, within the XML depth cap.
    const depth = 80;
    const open = "<w:tbl><w:tr><w:tc>".repeat(depth);
    const close = "</w:tc><w:tc>x</w:tc></w:tr></w:tbl>".repeat(depth);
    const started = Date.now();
    const text = await docxToText(await docx(`${open}${p("deep")}${close}`));
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(text).toContain("deep");
    expect(text.length).toBeLessThan(100_000);
    // Past the XML depth cap the file is refused, quickly (review bot on #116).
    const crafted = `<w:p>${"<w:r>".repeat(100_000)}${"</w:r>".repeat(100_000)}</w:p>`;
    const refused = Date.now();
    await expect(docxToText(await docx(crafted))).rejects.toThrow("nested too deep");
    expect(Date.now() - refused).toBeLessThan(5_000);
    // Shallow nesting reads as before.
    const inner = `<w:tbl><w:tr><w:tc>${p("a")}</w:tc></w:tr></w:tbl>`;
    expect(await docxToText(await docx(`<w:tbl><w:tr><w:tc>${inner}</w:tc></w:tr></w:tbl>`))).toBe(
      "a",
    );
  });

  it("keeps a single table row that crosses the cap, cut, never 'only pictures' (review bot on #116)", async () => {
    const row = `<w:tbl><w:tr><w:tc>${p("z".repeat(600_000))}</w:tc></w:tr></w:tbl>`;
    const text = await docxToText(await docx(row));
    expect(text).not.toBe(NO_TEXT);
    expect(text.startsWith("zzz")).toBe(true);
    expect(text).toMatch(/cut here: the file is longer than Otie reads at once\]$/);
  });

  it("says it was cut when a table row crosses the cap (review bot on #116)", async () => {
    const long = p("x".repeat(400_000));
    const row = `<w:tr><w:tc>${p("y".repeat(150_000))}</w:tc></w:tr>`;
    const text = await docxToText(await docx(`${long}<w:tbl>${row}</w:tbl>`));
    expect(text.length).toBeLessThan(500_100); // the cap and the note
    expect(text).toMatch(/cut here: the file is longer than Otie reads at once\]$/);
  });

  it("reads a text box once, not again from its fallback copy (review bot on #116)", async () => {
    expect(await docxToText(await docx(`${p("Fees")}${box(p("Due 15 Dec"))}`))).toBe(
      "Fees\nDue 15 Dec",
    );
    // Tabs after a text box with several runs still come through.
    const tabbed = `<w:p><w:r><w:t>Fees</w:t><w:tab/><w:t>Amount</w:t></w:r></w:p>`;
    expect(await docxToText(await docx(`${box(p("a", "b", "c"))}${tabbed}`))).toBe(
      "abc\n\nFees\tAmount",
    );
  });

  it("skips text moved away and rows deleted with Track Changes (review bot on #116)", async () => {
    const moved = `<w:moveFrom><w:r><w:t>Due 14 Nov</w:t></w:r></w:moveFrom>`;
    const body = `<w:p>${moved}</w:p>${p("Fees")}<w:p><w:moveTo><w:r><w:t>Due 14 Nov</w:t></w:r></w:moveTo></w:p>`;
    expect(await docxToText(await docx(body))).toBe("Fees\nDue 14 Nov");
    const table = `<w:tbl><w:tr><w:tc>${p("Kept")}</w:tc></w:tr><w:tr><w:trPr><w:del w:id="1"/></w:trPr><w:tc>${p("Gone")}</w:tc></w:tr></w:tbl>`;
    expect(await docxToText(await docx(table))).toBe("Kept");
    const cells = `<w:tbl><w:tr><w:tc>${p("Fee")}</w:tc><w:tc><w:tcPr><w:cellDel w:id="2"/></w:tcPr>${p("£30")}</w:tc><w:tc>${p("£40")}</w:tc></w:tr></w:tbl>`;
    expect(await docxToText(await docx(cells))).toBe("Fee | £40");
    // A huge deleted row never uses up the budget the live text needs (review bot on #116).
    const deletedBig = `<w:tbl><w:tr><w:trPr><w:del w:id="3"/></w:trPr><w:tc>${p("x".repeat(600_000))}</w:tc></w:tr></w:tbl>${p("Due 15 Dec")}`;
    expect(await docxToText(await docx(deletedBig))).toBe("Due 15 Dec");
    // A deleted equation's text is left out too; the inserted one stays (review bot on #116).
    const m = 'xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"';
    const math = `<w:p><w:del w:id="4"><m:r ${m}><m:t>£30</m:t></m:r></w:del><w:ins w:id="5"><m:r ${m}><m:t>£40</m:t></m:r></w:ins></w:p>`;
    expect(await docxToText(await docx(math))).toBe("£40");
  });

  it("reads workbook parts wherever its relationships put them, and a workbook at the root (review bot on #116)", async () => {
    const outside = await zipOf({
      "xl/workbook.xml": `<workbook ${S} ${R}><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="../sharedStrings.xml"/></Relationships>`,
      "sharedStrings.xml": `<sst ${S}><si><t>Fee</t></si></sst>`,
      "xl/worksheets/sheet1.xml": `<worksheet ${S}><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c></row></sheetData></worksheet>`,
    });
    expect(await xlsxToText(outside)).toBe("## S\nFee");
    const root = await zipOf({
      "_rels/.rels": `<Relationships><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="workbook.xml"/></Relationships>`,
      "workbook.xml": `<workbook ${S} ${R}><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      "_rels/workbook.xml.rels": `<Relationships><Relationship Id="rId1" Target="sheet1.xml"/></Relationships>`,
      "sheet1.xml": `<worksheet ${S}><sheetData><row r="1"><c r="A1"><v>7</v></c></row></sheetData></worksheet>`,
    });
    expect(await xlsxToText(root)).toBe("## S\n7");
  });

  it("finds the main part through the package's relationships (review bot on #116)", async () => {
    const rels = `<Relationships><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document2.xml"/></Relationships>`;
    const xml = `<w:document ${W}><w:body>${p("Renamed")}</w:body></w:document>`;
    expect(await docxToText(await zipOf({ "_rels/.rels": rels, "word/document2.xml": xml }))).toBe(
      "Renamed",
    );
  });

  it("says a document of only pictures has no readable text, never that it's empty (review bot on #116)", async () => {
    const picture = `<w:p><w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"/></w:drawing></w:r></w:p>`;
    expect(await docxToText(await docx(picture))).toBe(NO_TEXT);
  });

  it("reads one Choice per alternate-content block (review bot on #116)", async () => {
    const mc = 'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"';
    const two = `<w:p><w:r><mc:AlternateContent ${mc}><mc:Choice Requires="wps"><w:txbxContent>${p("Due 15 Dec")}</w:txbxContent></mc:Choice><mc:Choice Requires="w14"><w:txbxContent>${p("Due 14 Dec")}</w:txbxContent></mc:Choice><mc:Fallback><w:txbxContent>${p("Due 13 Dec")}</w:txbxContent></mc:Fallback></mc:AlternateContent></w:r></w:p>`;
    expect(await docxToText(await docx(two))).toBe("Due 15 Dec");
  });

  it("never turns tab stops into text, and reads CDATA (review bot on #116)", async () => {
    const body = `<w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="720"/><w:tab w:val="left" w:pos="1440"/></w:tabs></w:pPr><w:r><w:t>Fees</w:t><w:tab/><w:t><![CDATA[£40 & up]]></w:t></w:r></w:p>`;
    expect(await docxToText(await docx(body))).toBe("Fees\t£40 & up");
    // A non-breaking hyphen keeps a range apart (review bot on #116).
    const range = `<w:p><w:r><w:t>Ages 10</w:t><w:noBreakHyphen/><w:t>15</w:t></w:r></w:p>`;
    expect(await docxToText(await docx(range))).toBe("Ages 10-15");
  });

  it("reads a document stored as UTF-16 (review bot on #116)", async () => {
    const xml = `<?xml version="1.0" encoding="UTF-16"?><w:document ${W}><w:body>${p("Café")}</w:body></w:document>`;
    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(xml, "utf16le")]);
    expect(await docxToText(await zipOf({ "word/document.xml": utf16 }))).toBe("Café");
  });

  it("reads a document whose namespace has another prefix (review bot on #116)", async () => {
    const xml = `<x:document xmlns:x="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><x:body><x:p><x:r><x:t>Hello</x:t></x:r></x:p></x:body></x:document>`;
    expect(await docxToText(await zipOf({ "word/document.xml": xml }))).toBe("Hello");
  });

  it("refuses what isn't a Word document, a broken one, and a zip bomb", async () => {
    await expect(docxToText(Buffer.from("PK not really"))).rejects.toBeInstanceOf(OfficeError);
    await expect(docxToText(await zipOf({ "other.xml": "<a/>" }))).rejects.toThrow(
      "not a Word document",
    );
    await expect(
      docxToText(await zipOf({ "word/document.xml": "<w:document><w:body>" })),
    ).rejects.toBeInstanceOf(OfficeError);
    const bomb = await zipOf({ "word/document.xml": Buffer.alloc(31 * 1024 * 1024) });
    await expect(docxToText(bomb)).rejects.toThrow("too large once unpacked");
  });
});

const S = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
const R = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';

/** A one-sheet workbook around this sheet data, with any other parts. */
const book = (sheet: string, extra: Record<string, string> = {}) =>
  zipOf({
    "xl/workbook.xml": `<workbook ${S} ${R}><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`,
    "xl/worksheets/sheet1.xml": `<worksheet ${S}><sheetData>${sheet}</sheetData></worksheet>`,
    ...extra,
  });

describe("Excel workbooks to text (ADR-0037 §8)", () => {
  it("writes each sheet as CSV under its name, from shared, inline, number and boolean cells", async () => {
    const xlsx = await zipOf({
      "xl/workbook.xml": `<workbook ${S} ${R}><sheets><sheet name="Fees" sheetId="1" r:id="rId1"/><sheet name="Notes" sheetId="2" r:id="rId2"/></sheets></workbook>`,
      "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="/xl/worksheets/sheet2.xml"/></Relationships>`,
      "xl/sharedStrings.xml": `<sst ${S}><si><t>Term</t></si><si><t>Amount</t></si><si><r><t>Term </t></r><r><t>1, 2026</t></r></si></sst>`,
      "xl/worksheets/sheet1.xml": `<worksheet ${S}><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row r="2"><c r="A2" t="s"><v>2</v></c><c r="C2"><v>420.5</v></c></row><row r="3"><c r="A3" t="inlineStr"><is><t>Paid</t></is></c><c r="B3" t="b"><v>1</v></c></row></sheetData></worksheet>`,
      "xl/worksheets/sheet2.xml": `<worksheet ${S}><sheetData><row r="1"><c r="A1" t="str"><f>A2</f><v>say "hi"</v></c></row></sheetData></worksheet>`,
    });
    expect(await xlsxToText(xlsx)).toBe(
      '## Fees\nTerm,Amount\n"Term 1, 2026",,420.5\nPaid,TRUE\n\n## Notes\n"say ""hi"""',
    );
  });

  it("refuses a cell past Excel's last column instead of growing a row to it (review bot on #116)", async () => {
    const huge = await book(`<row r="1"><c r="ZZZZZZZ1"><v>1</v></c></row>`);
    await expect(xlsxToText(huge)).rejects.toThrow("out of range");
    expect(await xlsxToText(await book(`<row r="1"><c r="XFD1"><v>1</v></c></row>`))).toMatch(
      /,1$/,
    );
  });

  it("caps the text as it builds it: long repeated cells can't run the box out of memory (review bot on #116)", async () => {
    const long = "x".repeat(30_000);
    const cells = Array.from({ length: 100 }, () => `<c t="s"><v>0</v></c>`).join("");
    const rows = Array.from({ length: 200 }, (_, i) => `<row r="${i + 1}">${cells}</row>`).join("");
    const text = await xlsxToText(
      await book(rows, { "xl/sharedStrings.xml": `<sst ${S}><si><t>${long}</t></si></sst>` }),
    );
    expect(text.length).toBeLessThan(600_000);
    expect(text).toMatch(/cut here: the file is longer than Otie reads at once\]$/);
  });

  it("stops building rows once the text is full: one huge shared string can't stall the box (review bot on #116)", async () => {
    const huge = "y".repeat(3_000_000);
    const rows = Array.from(
      { length: 5_000 },
      (_, i) => `<row r="${i + 1}"><c t="s"><v>0</v></c></row>`,
    ).join("");
    const started = Date.now();
    const text = await xlsxToText(
      await book(rows, { "xl/sharedStrings.xml": `<sst ${S}><si><t>${huge}</t></si></sst>` }),
    );
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(text.length).toBeLessThan(600_000);
    expect(text).toMatch(/cut here/);
  });

  it("never pads out rows past the cap: far-right cells in many rows stay cheap (review bot on #116)", async () => {
    const rows = Array.from(
      { length: 50_000 },
      (_, i) => `<row r="${i + 1}"><c r="XFD${i + 1}"><v>1</v></c></row>`,
    ).join("");
    const started = Date.now();
    const text = await xlsxToText(await book(rows));
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(text.length).toBeLessThan(600_000);
  });

  it("parses a worksheet once however many sheets point at it (review bot on #116)", async () => {
    const many = Array.from(
      { length: 2_000 },
      (_, i) => `<sheet name="S${i}" sheetId="${i + 1}" r:id="rId1"/>`,
    ).join("");
    const filler = " ".repeat(5_000_000);
    const xlsx = await zipOf({
      "xl/workbook.xml": `<workbook ${S} ${R}><sheets>${many}</sheets></workbook>`,
      "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`,
      "xl/worksheets/sheet1.xml": `<worksheet ${S}><sheetData>${filler}<row r="1"><c r="A1"><v>7</v></c></row></sheetData></worksheet>`,
    });
    const started = Date.now();
    const text = await xlsxToText(xlsx);
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(text).toBe("## S0\n7");
  });

  it("leaves empty typed cells empty and decodes Excel's _xHHHH_ escapes (review bot on #116)", async () => {
    const strings = `<sst ${S}><si><t>Name</t></si><si><t>Pick up at 4_x000D_\nGate 2</t></si><si><t>a_x005F_x000D_b</t></si></sst>`;
    const row = `<row r="1"><c r="A1" t="s"/><c r="B1" t="b"><v></v></c><c r="C1" t="s"><v>1</v></c><c r="D1" t="s"><v>2</v></c><c r="E1" t="inlineStr"><is><t>x_x000D_y</t></is></c></row>`;
    expect(await xlsxToText(await book(row, { "xl/sharedStrings.xml": strings }))).toBe(
      '## S\n,,"Pick up at 4\nGate 2",a_x000D_b,"x\ny"',
    );
  });

  it("puts a cell without a reference after the one before it (review bot on #116)", async () => {
    expect(
      await xlsxToText(
        await book(`<row><c><v>10</v></c><c><v>20</v></c><c r="D1"><v>40</v></c></row>`),
      ),
    ).toBe("## S\n10,20,,40");
  });

  it("shows dates and percentages as the sheet does, not as stored numbers (review bot on #116)", async () => {
    const styles = `<styleSheet ${S}><numFmts count="1"><numFmt numFmtId="164" formatCode="d-mmm-yyyy"/></numFmts><cellXfs count="5"><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="164"/><xf numFmtId="9"/><xf numFmtId="22"/></cellXfs></styleSheet>`;
    const row = `<row r="1"><c r="A1" s="1"><v>46371</v></c><c r="B1" s="2"><v>46371</v></c><c r="C1" s="3"><v>0.05</v></c><c r="D1" s="4"><v>46371.375</v></c><c r="E1"><v>46371</v></c></row>`;
    expect(await xlsxToText(await book(row, { "xl/styles.xml": styles }))).toBe(
      "## S\n2026-12-15,2026-12-15,5%,2026-12-15 09:00,46371",
    );
    expect(kindOf("h:mm AM/PM")).toBe("time");
    expect(kindOf("[h]:mm:ss")).toBe("time");
    expect(kindOf("[mm]")).toBe("time");
    // A unit label in quotes is a number's label, not a time (review bot on #116).
    expect(kindOf('0 "[m]"')).toBe("number");
    expect(kindOf('0 "hrs; approx"')).toBe("number");
    // Dot-separated times are times, not dates; a real date with a month still is.
    expect(kindOf("hh.mm")).toBe("time");
    expect(kindOf("hh.mm.ss")).toBe("time");
    expect(kindOf("hh : mm")).toBe("time");
    expect(kindOf("dd.mm.yyyy")).toBe("date");
    expect(kindOf("dd.mm.yyyy hh.mm")).toBe("datetime");
    // A crafted, very long code is just a number: never scanned (review bot on #116).
    expect(kindOf("m".repeat(300_000))).toBe("number");
    expect(kindOf(`[${"h".repeat(300_000)}`)).toBe("number");
    expect(kindOf("mm:ss")).toBe("time");
    expect(kindOf("[$-409]dd mmm yyyy;@")).toBe("date");
    expect(kindOf('"$"#,##0.00')).toBe("number");
    expect(kindOf("0.0%")).toBe("percent");
    expect(kindOf("General")).toBe("number");
  });

  it("keeps seconds and elapsed hours in times (review bot on #116)", async () => {
    const styles = `<styleSheet ${S}><numFmts count="1"><numFmt numFmtId="164" formatCode="h:mm:ss"/></numFmts><cellXfs count="5"><xf numFmtId="0"/><xf numFmtId="45"/><xf numFmtId="46"/><xf numFmtId="164"/><xf numFmtId="20"/></cellXfs></styleSheet>`;
    // 90 s as mm:ss; 25 h as [h]:mm:ss; 09:00:30 with and without seconds.
    const row = `<row r="1"><c r="A1" s="1"><v>0.00104166666666667</v></c><c r="B1" s="2"><v>1.0416666666666667</v></c><c r="C1" s="3"><v>0.375347222222222</v></c><c r="D1" s="4"><v>0.375347222222222</v></c></row>`;
    expect(await xlsxToText(await book(row, { "xl/styles.xml": styles }))).toBe(
      "## S\n01:30,25:00:00,09:00:30,09:00",
    );
  });

  it("shows [s] and [m] alone as total seconds and minutes, and skips phonetic guides (review bot on #116)", async () => {
    const styles = `<styleSheet ${S}><numFmts count="2"><numFmt numFmtId="164" formatCode="[s]"/><numFmt numFmtId="165" formatCode="[m]"/></numFmts><cellXfs count="3"><xf numFmtId="0"/><xf numFmtId="164"/><xf numFmtId="165"/></cellXfs></styleSheet>`;
    const strings = `<sst ${S}><si><t>東京</t><rPh sb="0" eb="2"><t>トウキョウ</t></rPh></si></sst>`;
    const row = `<row r="1"><c r="A1" s="1"><v>0.00104166666666667</v></c><c r="B1" s="2"><v>0.5</v></c><c r="C1" t="s"><v>0</v></c><c r="D1" t="inlineStr"><is><t>大阪</t><rPh><t>オオサカ</t></rPh></is></c></row>`;
    expect(
      await xlsxToText(
        await book(row, { "xl/styles.xml": styles, "xl/sharedStrings.xml": strings }),
      ),
    ).toBe("## S\n90,720,東京,大阪");
    // A negative elapsed time keeps its sign.
    const neg = `<styleSheet ${S}><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="46"/></cellXfs></styleSheet>`;
    expect(
      await xlsxToText(
        await book(`<row r="1"><c r="A1" s="1"><v>-0.5</v></c></row>`, { "xl/styles.xml": neg }),
      ),
    ).toBe("## S\n-12:00:00");
  });

  it("shows East Asian built-in date and time formats as dates and times (review bot on #116)", async () => {
    const styles = `<styleSheet ${S}><cellXfs count="4"><xf numFmtId="0"/><xf numFmtId="30"/><xf numFmtId="33"/><xf numFmtId="34"/></cellXfs></styleSheet>`;
    const row = `<row r="1"><c r="A1" s="1"><v>46371</v></c><c r="B1" s="2"><v>0.375347222222222</v></c><c r="C1" s="3"><v>46371</v></c><c r="D1" s="3"><v>0.375</v></c></row>`;
    expect(await xlsxToText(await book(row, { "xl/styles.xml": styles }))).toBe(
      // 34 with a day part is a Japanese date, a fraction a Chinese time.
      "## S\n2026-12-15,09:00:30,2026-12-15,09:00",
    );
  });

  it("finds sheets from relative or absolute relationship targets, and refuses a workbook with none (review bot on #116)", async () => {
    for (const target of [
      "./worksheets/sheet1.xml",
      "../xl/worksheets/sheet1.xml",
      "/xl/worksheets/sheet1.xml",
    ]) {
      const xlsx = await zipOf({
        "xl/workbook.xml": `<workbook ${S} ${R}><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>`,
        "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="rId1" Target="${target}"/></Relationships>`,
        "xl/worksheets/sheet1.xml": `<worksheet ${S}><sheetData><row r="1"><c r="A1"><v>7</v></c></row></sheetData></worksheet>`,
      });
      expect(await xlsxToText(xlsx)).toBe("## S\n7");
    }
    const none = await zipOf({
      "xl/workbook.xml": `<workbook ${S} ${R}><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    });
    await expect(xlsxToText(none)).rejects.toThrow("no sheets found");
  });

  it("reads a workbook whose namespace has another prefix (review bot on #116)", async () => {
    const x = 'xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
    const xlsx = await zipOf({
      "xl/workbook.xml": `<x:workbook ${x} ${R}><x:sheets><x:sheet name="S" sheetId="1" r:id="rId1"/></x:sheets></x:workbook>`,
      "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`,
      "xl/worksheets/sheet1.xml": `<x:worksheet ${x}><x:sheetData><x:row r="1"><x:c r="A1" t="inlineStr"><x:is><x:t>Hi</x:t></x:is></x:c></x:row></x:sheetData></x:worksheet>`,
    });
    expect(await xlsxToText(xlsx)).toBe("## S\nHi");
  });

  it("refuses what isn't a workbook", async () => {
    await expect(xlsxToText(await zipOf({ "word/document.xml": "<a/>" }))).rejects.toThrow(
      "not an Excel workbook",
    );
  });
});
