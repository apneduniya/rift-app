import { describe, expect, it } from "vitest";
import yazl from "yazl";
import { docxToText, OfficeError, xlsxToText } from "./office.js";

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

  it("refuses what isn't a workbook", async () => {
    await expect(xlsxToText(await zipOf({ "word/document.xml": "<a/>" }))).rejects.toThrow(
      "not an Excel workbook",
    );
  });
});
