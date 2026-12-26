import { deflateSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ascii85, docx, HELVETICA, p, type Part, pdf, pdfOf, word, zip } from "../test/documents";
import { type DocumentFormat, extractDocumentText, isSupportedDocument } from "./extract-document";
import { parseScript } from "./parse";

const fileOf = (name: string, ...parts: BlobPart[]) => new File(parts, name);
const read = async (name: string, ...parts: BlobPart[]) => (await extractDocumentText(fileOf(name, ...parts))).text;
const troubleWith = (name: string, ...parts: BlobPart[]) => read(name, ...parts).then(() => "It was read.", (error: Error) => error.message);

afterEach(() => vi.restoreAllMocks());

describe("which files it reads", () => {
  it.each<[string, string, DocumentFormat | undefined]>([
    ["Pilot.DOCX", "", "docx"],
    ["pilot.v2.Pdf", "application/octet-stream", "pdf"],
    ["pilot.fountain", "text/plain", "fountain"],
    ["notes.markdown", "", "md"],
    ["brief", "application/pdf", "pdf"],
    ["brief", "text/plain;charset=utf-8", "txt"],
    ["pilot.doc", "application/msword", undefined],
    ["pilot.constructor", "", undefined],
    ["frame.png", "image/png", undefined],
  ])("%s, %s", async (name, type, format) => {
    expect(isSupportedDocument({ name, type })).toBe(format !== undefined);
    if (format === undefined) await expect(extractDocumentText(new File(["words"], name, { type }))).rejects.toThrow(`ALM can’t read ${name}. Choose a .docx, .pdf, .fountain, .md or .txt file, or paste the words.`);
    if (format === "txt" || format === "md" || format === "fountain") expect(await extractDocumentText(new File(["words"], name, { type }))).toEqual({ text: "words", format });
  });

  it("asks nobody for anything", async () => {
    const [fetch, send] = [vi.spyOn(globalThis, "fetch"), vi.spyOn(XMLHttpRequest.prototype, "open")];
    await read("a.docx", docx(p("One.")));
    await read("a.pdf", pdf("BT /F1 12 Tf 72 700 Td (One.) Tj ET"));
    expect(fetch).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });
});

describe("plain text", () => {
  it("keeps every word and every space, and only makes the ends of the lines the same", async () => {
    expect(await read("a.txt", "\ufeffGAIL:  Is it — ready?\r\n\r\n\tBRUNO: “No.”\rEnd  \n")).toBe("GAIL:  Is it — ready?\n\n\tBRUNO: “No.”\nEnd  \n");
    expect(await read("a.fountain", ".SNIPER SCOPE POV\n\n@McCLANE\nYippee ki-yay!\n\n[[a note]]")).toBe(".SNIPER SCOPE POV\n\n@McCLANE\nYippee ki-yay!\n\n[[a note]]");
    expect(await read("a.md", "# One\r\n\r\n*Quiet.*")).toBe("# One\n\n*Quiet.*");
  });

  it("reads what Windows wrote before everybody used UTF-8", async () => {
    expect(await read("a.txt", Uint8Array.of(0x93, 0x4e, 0x6f, 0x94, 0x20, 0x85))).toBe("“No” …");
    expect(await read("a.txt", Uint8Array.of(0xff, 0xfe, 0x4e, 0, 0x6f, 0, 0x14, 0x20))).toBe("No—");
  });

  it("says so when there is nothing in it, or too much", async () => {
    expect(await troubleWith("a.txt", " \n ")).toBe("There are no words in a.txt. Choose another file, or paste the words.");
    expect(await troubleWith("a.txt", "a ".repeat(500_001))).toBe("a.txt is too long to read in one go. Paste the part you need.");
  });
});

describe("a Word document", () => {
  const BODY = [
    p("INT. KITCHEN – NIGHT"),
    "<w:p/>",
    `<w:p><w:r><w:t>Tom &amp; Gail say &lt;no&gt; &#8220;</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">twice&#x201D; </w:t></w:r><w:r><w:t>in a café. 🍝</w:t></w:r></w:p>`,
    "<w:p><w:r><w:t>One</w:t><w:br/><w:t>two</w:t><w:tab/><w:t>three</w:t><w:br w:type=\"page\"/><w:noBreakHyphen/><w:t>four</w:t></w:r></w:p>",
  ].join("");
  const TEXT = "INT. KITCHEN – NIGHT\n\nTom & Gail say <no> “twice” in a café. 🍝\nOne\ntwo\tthree-four";

  it.each([[true], [false]])("keeps its words, paragraphs, breaks and tabs, packed: %s", async (isPacked) => {
    expect(await extractDocumentText(fileOf("a.docx", docx(BODY, { isPacked })))).toEqual({ text: TEXT, format: "docx" });
  });

  it("has what somebody added, and not what they took out or what is there twice", async () => {
    const box = `<w:p><w:r><mc:AlternateContent><mc:Choice><w:txbxContent>${p("In a box.")}</w:txbxContent></mc:Choice><mc:Fallback><w:txbxContent>${p("In a box.")}</w:txbxContent></mc:Fallback></mc:AlternateContent><w:t>Around it.</w:t></w:r></w:p>`;
    const tracked = "<w:p><w:ins><w:r><w:t>New</w:t></w:r></w:ins><w:del><w:r><w:delText>Old</w:delText></w:r></w:del><w:moveFrom><w:r><w:t>Gone</w:t></w:r></w:moveFrom><w:hyperlink><w:r><w:t> link</w:t></w:r></w:hyperlink></w:p>";
    const table = `<w:tbl><w:tr><w:tc>${p("Sound")}</w:tc><w:tc>${p("Picture")}</w:tc></w:tr></w:tbl>`;
    expect(await read("a.docx", docx(box + tracked + table))).toBe("Around it.\nIn a box.\nNew link\nSound\nPicture");
  });

  it("puts air where the style of a script has it, so a name is still a name", async () => {
    const script = [p("INT. BAR - DAY", "SceneHeading"), p("It is empty.", "Action"), p("GAIL", "Character"), p("Hello?", "Dialogue"), p("BRUNO", "Character"), p("Closed.", "Dialogue")];
    const text = await read("a.docx", docx(script.join("")));
    expect(text).toBe("INT. BAR - DAY\n\nIt is empty.\n\nGAIL\nHello?\n\nBRUNO\nClosed.");
    expect(parseScript(text)[0]?.beats.map(({ speaker, line }) => [speaker, line])).toEqual([["GAIL", "Hello?"], ["BRUNO", "Closed."]]);
  });

  it("says what is wrong with one it can't open", async () => {
    const locked = Uint8Array.of(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1);
    expect(await troubleWith("a.docx", locked)).toBe("ALM can’t read a.docx. It has a password, or an older version of Word made it. Paste the words, or save it as .txt.");
    expect(await troubleWith("a.docx", docx(BODY, { flags: 1 }))).toContain("It has a password.");
    expect(await troubleWith("a.docx", "Just words.")).toContain("It isn’t a Word document, or part of it is missing.");
    expect(await troubleWith("a.docx", zip({ "xl/workbook.xml": "<x/>" }))).toContain("It isn’t a Word document");
    expect(await troubleWith("a.docx", zip({ "word/document.xml": "<w:document" }))).toContain("Part of it is damaged.");
    expect(await troubleWith("a.docx", docx(BODY, { says: 3 }))).toContain("Part of it is missing.");
    expect(await troubleWith("a.docx", zip({ "word/document.xml": `<!DOCTYPE d [<!ENTITY a "aaaa">]>${word(p("&a;"))}` }))).toContain("It isn’t a Word document.");
    expect(await troubleWith("a.docx", docx(BODY).slice(0, 200))).toContain("part of it is missing");
  });

  it("stops before a small file fills the memory, whatever it says about its size", async () => {
    const bomb = zip({ "word/document.xml": Buffer.alloc(21 * 1024 * 1024, 32) }, { says: 10 });
    expect(bomb.length).toBeLessThan(50_000);
    expect(await troubleWith("a.docx", bomb)).toContain("It is too large for ALM to read.");
  });
});

describe("a PDF", () => {
  const SCRIPT = [
    "BT /F1 12 Tf 14 TL 72 720 Td (INT. KITCHEN \\226 NIGHT) Tj",
    "0 -28 Td (GAIL) Tj",
    "T* [(Is) -278 (it r) 20 (ea) 15 (dy?)] TJ",
    "0 -28 TD (BRUNO) Tj",
    "14 TL (No \\(not yet\\), say\\163 the caf\\351 \\\\ bar.) ' ET",
  ].join("\n");
  const TEXT = "INT. KITCHEN – NIGHT\n\nGAIL\nIs it ready?\n\nBRUNO\nNo (not yet), says the café \\ bar.";

  it.each([[false], [true]])("has its words with their spaces, lines and paragraphs, packed: %s", async (isPacked) => {
    expect(await extractDocumentText(fileOf("a.pdf", pdf(SCRIPT, { isPacked })))).toEqual({ text: TEXT, format: "pdf" });
  });

  it("finds a line however it is put there", async () => {
    const content = "q 1 0 0 -1 0 792 cm BT /F1 1 Tf 12 0 0 -12 72 72 Tm (One) Tj 12 0 0 -12 200 72 Tm (word) Tj 12 0 0 -12 72 86 Tm (Two) Tj ET Q BT /F1 12 Tf 1 0 0 1 72 706 Tm 0 -14 Td 3 1 (Three) \" ET";
    expect(await read("a.pdf", pdf(content))).toBe("One word\nTwo\nThree");
  });

  it("tells a paragraph from a line, also when nearly every line is one, or all have double spacing", async () => {
    const lines = (...gaps: number[]) => pdf(`BT /F1 12 Tf 72 760 Td (0) Tj ${gaps.map((gap, index) => `0 -${gap} Td (${index + 1}) Tj`).join(" ")} ET`);
    expect(await read("a.pdf", lines(28, 28, 14, 28, 28, 28, 28))).toBe("0\n\n1\n\n2\n3\n\n4\n\n5\n\n6\n\n7");
    expect(await read("a.pdf", lines(14, ...Array<number>(24).fill(28)))).toBe(Array.from({ length: 26 }, (_, index) => index).join("\n"));
  });

  it("goes through its pages in their order, and into drawings on them", async () => {
    const form: Part = { dict: "/Type /XObject /Subtype /Form /Resources << /Font << /F1 3 0 R >> >>", data: "BT /F1 12 Tf 72 686 Td (inside.) Tj ET" };
    const file = pdf(["BT /F1 12 Tf 72 700 Td (It goes on) Tj ET /X Do", "BT /F1 12 Tf 72 700 Td (and on.) Tj ET"], { more: [form] });
    const text = Buffer.from(file).toString("latin1").replace("/Resources << /Font << /F1 3 0 R >> >> >>\nendobj\n3 0", "/Resources << /Font << /F1 3 0 R >> /XObject << /X 4 0 R >> >> >>\nendobj\n3 0");
    expect(await read("a.pdf", Buffer.from(text, "latin1"))).toBe("It goes on\ninside.\n\nand on.");
  });

  it("knows the spaces from how wide its letters are", async () => {
    const font = `<< /Type /Font /Subtype /TrueType /BaseFont /Mono /Encoding /WinAnsiEncoding /FirstChar 32 /Widths [${Array(95).fill(600).join(" ")}] >>`;
    // The second run begins right where the first ended, and the third a word further.
    expect(await read("a.pdf", pdf("BT /F1 10 Tf 0 700 Td (Hel) Tj 18 0 Td (lo) Tj 18 0 Td (you) Tj ET", { font }))).toBe("Hello you");
  });

  it("reads letters that only a table can name, and UTF-16", async () => {
    const table = "/CIDInit /ProcSet findresource begin begincmap 1 begincodespacerange <0000> <FFFF> endcodespacerange 2 beginbfchar <0001> <0047> <0002> <00660069> endbfchar 2 beginbfrange <0010> <0012> <0061> <0020> <0021> [<D83CDF5D> <2014>] endbfrange endcmap";
    const font = "<< /Type /Font /Subtype /Type0 /BaseFont /AAAAAA+Own /Encoding /Identity-H /DescendantFonts [<< /Type /Font /Subtype /CIDFontType2 /DW 500 >>] /ToUnicode 4 0 R >>";
    expect(await read("a.pdf", pdf("BT /F1 12 Tf 72 700 Td <0001 0002 0010 0011 0012 0021 0020> Tj ET", { font, more: [{ dict: "", data: table }] }))).toBe("Gfiabc—🍝");
    expect(await read("a.pdf", pdf("BT /F1 12 Tf 72 700 Td <FEFF004E00F62014> Tj ET"))).toBe("Nö—");
  });

  it("reads letters by the names a font gives them, and Hebrew from right to left", async () => {
    const font = "<< /Type /Font /Subtype /Type1 /BaseFont /Own /Encoding << /Differences [1 /eacute /fi /quoteright /uni05D0 /uni05D1 /uni05D2] >> >>";
    expect(await read("a.pdf", pdf("BT /F1 12 Tf 14 TL 72 700 Td (\\001\\002\\003s) Tj T* (\\(\\006\\005\\) \\005\\004 ALM) Tj ET", { font }))).toBe("éfi’s\nALM אב (בג)");
  });

  it("opens objects that are packed together, and a stream whose length is wrong", async () => {
    const inside = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] >>", `<< /Type /Page /Contents 6 0 R /Resources << /Font << /F1 ${HELVETICA} >> >> >>`];
    const places = inside.map((_, index) => `${index + 1} ${inside.slice(0, index).join(" ").length + (index > 0 ? 1 : 0)}`).join(" ");
    const pack: Part = { dict: `/Type /ObjStm /N 3 /First ${places.length + 1} /Filter /FlateDecode`, data: deflateSync(Buffer.from(`${places} ${inside.join(" ")}`)) };
    const file = pdfOf(["null", "null", "null", "null", pack, { dict: "", data: "BT /F1 12 Tf 72 700 Td (Packed.) Tj ET" }], "").subarray();
    // What comes later in the file counts, and here that is what is packed.
    const text = Buffer.from(file).toString("latin1").replace(/\/Length 38 {2}/, "/Length 9 ");
    expect(text).toContain("/Length 9 ");
    expect(await read("a.pdf", Buffer.from(text, "latin1"))).toBe("Packed.");
  });

  it("reads letters that are packed as text, where one can stand for four zeros", async () => {
    const plain = Buffer.from("\0\0\0\0BT /F1 12 Tf 72 700 Td (Zeros.) Tj ET", "latin1");
    const packed = ascii85(plain);
    expect(packed.startsWith("z")).toBe(true);
    expect(await read("a.pdf", pdfOf(["<< /Type /Catalog /Pages 2 0 R >>", "<< /Kids [3 0 R] >>", `<< /Type /Page /Contents 4 0 R /Resources << /Font << /F1 ${HELVETICA} >> >> >>`, { dict: "/Filter /ASCII85Decode", data: packed }]))).toBe("Zeros.");
  });

  it("says why it can't, and what to do instead", async () => {
    const instead = "Paste the words, or save it as .docx or .txt.";
    expect(await troubleWith("scan.pdf", pdf("q 600 0 0 800 0 0 cm /Im1 Do Q"))).toBe(`ALM can’t read scan.pdf. It has only pictures of its pages and no text, as a scan has. ${instead}`);
    expect(await troubleWith("a.pdf", pdf(SCRIPT, { end: "trailer\n<< /Root 1 0 R /Encrypt << /Filter /Standard >> >>" }))).toBe(`ALM can’t read a.pdf. It is locked with a password or against copying. ${instead}`);
    expect(await troubleWith("a.pdf", "Just words.")).toBe(`ALM can’t read a.pdf. It isn’t a PDF. ${instead}`);
    const font = "<< /Type /Font /Subtype /Type0 /BaseFont /AAAAAA+Own /Encoding /Identity-H >>";
    expect(await troubleWith("a.pdf", pdf("BT /F1 12 Tf <00010002> Tj ET", { font }))).toBe(`ALM can’t read a.pdf. It keeps its letters in a way that only a printer can follow. ${instead}`);
    expect(await troubleWith("a.pdf", pdfOf(["<< /Type /Catalog /Pages 2 0 R >>", "<< /Kids [3 0 R] >>", "<< /Type /Page /Contents 4 0 R >>", { dict: "/Filter /FlateDecode", data: "no such thing" }]))).toBe(`ALM can’t read a.pdf. It is damaged, or it isn’t what its name says. ${instead}`);
  });

  it("stops before a small file fills the memory", async () => {
    const bomb = deflateSync(Buffer.alloc(65 * 1024 * 1024, 32));
    expect(await troubleWith("a.pdf", pdfOf(["<< /Type /Catalog /Pages 2 0 R >>", "<< /Kids [3 0 R] >>", "<< /Type /Page /Contents 4 0 R >>", { dict: "/Filter /FlateDecode", data: bomb }]))).toContain("It is too large for ALM to read.");
    const zeros = "z".repeat(17 * 1024 * 1024);
    expect(await troubleWith("a.pdf", pdfOf(["<< /Type /Catalog /Pages 2 0 R >>", "<< /Kids [3 0 R] >>", "<< /Type /Page /Contents 4 0 R >>", { dict: "/Filter /ASCII85Decode", data: zeros }]))).toContain("It is too large for ALM to read.");
  });

  it("counts a part of a page each time the page has it", async () => {
    const part: Part = { dict: "/Filter /FlateDecode", data: deflateSync(Buffer.from(`BT /F1 12 Tf 72 700 Td (Again.) Tj ET${" ".repeat(1024 * 1024)}`)) };
    const file = (times: number) => pdfOf(["<< /Type /Catalog /Pages 2 0 R >>", "<< /Kids [3 0 R] >>", `<< /Type /Page /Contents [${"4 0 R ".repeat(times)}] /Resources << /Font << /F1 ${HELVETICA} >> >> >>`, part]);
    expect(await read("a.pdf", file(2))).toContain("Again.");
    expect(await troubleWith("a.pdf", file(70))).toContain("It is too large for ALM to read.");
  });

  it("goes on when a stream says it is shorter than nothing", async () => {
    const text = Buffer.from(pdf(["BT /F1 12 Tf 72 700 Td (One.) Tj ET", "BT /F1 12 Tf 72 700 Td (Two.) Tj ET"])).toString("latin1");
    // Back to the end of the first stream, from where it would come to the second one again.
    const last = text.lastIndexOf("/Length ");
    const cut = `${text.slice(0, last)}/Length -${"0".repeat(4)}${text.slice(text.indexOf(" ", last + 8))}`;
    const back = cut.lastIndexOf("stream\nBT") + "stream\n".length - cut.indexOf("endstream");
    const looping = cut.replace("/Length -0000", `/Length -${String(back).padStart(4, "0")}`);
    expect(looping.slice(looping.lastIndexOf("stream\nBT") + 7 - back).startsWith("endstream")).toBe(true);
    expect(await read("a.pdf", Buffer.from(looping, "latin1"))).toBe("One.\n\nTwo.");
  });

  it.each([
    ["no bytes", "1 begincodespacerange <> <> endcodespacerange"],
    ["eight bytes", "1 begincodespacerange <FFFFFFFFFFFFFFF0> <FFFFFFFFFFFFFFFF> endcodespacerange 1 beginbfchar <FFFFFFFFFFFFFFF0> <0041> endbfchar 1 beginbfrange <FFFFFFFFFFFFFFF0> <FFFFFFFFFFFFFFFF> <0041> endbfrange"],
    ["every number there is", "1 begincodespacerange <0000> <FFFF> endcodespacerange 1 beginbfrange <00010000> <FFFFFFFF> <0041> endbfrange"],
  ])("gets through a table of letters with codes of %s", async (_, codes) => {
    // The good letter comes first, because a table may only be so long.
    const table = `/CIDInit /ProcSet findresource begin begincmap 1 beginbfchar <0001> <0047> endbfchar ${codes} endcmap`;
    const font = "<< /Type /Font /Subtype /Type0 /BaseFont /AAAAAA+Own /Encoding /Identity-H /DescendantFonts [<< /Type /Font /Subtype /CIDFontType2 /DW 500 >>] /ToUnicode 4 0 R >>";
    expect(await read("a.pdf", pdf(`BT /F1 12 Tf 72 700 Td <0001> Tj ET`, { font, more: [{ dict: "", data: table }] }))).toBe("G");
  });
});
