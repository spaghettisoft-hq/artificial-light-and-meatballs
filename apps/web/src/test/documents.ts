import { deflateRawSync, deflateSync } from "node:zlib";

/* Small Word documents and PDFs, made byte by byte, so that no test needs a file somebody else wrote. */

/** A ZIP as Word makes one: the files one after the other, and the list of them at the end. */
export function zip(files: Record<string, string | Buffer>, { isPacked = true, flags = 0, says = undefined as number | undefined } = {}): Uint8Array<ArrayBuffer> {
  const [bodies, list]: [Buffer[], Buffer[]] = [[], []];
  let at = 0;
  for (const [name, text] of Object.entries(files)) {
    const plain = Buffer.from(text);
    const data = isPacked ? deflateRawSync(plain) : plain;
    // Only the list has the sizes. Here they are empty, as when a program writes the file in one go.
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(isPacked ? 8 : 0, 8);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(4, 28);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(flags, 8);
    entry.writeUInt16LE(isPacked ? 8 : 0, 10);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(says ?? plain.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(at, 42);
    const body = Buffer.concat([local, Buffer.from(name), Buffer.alloc(4), data]);
    bodies.push(body);
    list.push(entry, Buffer.from(name));
    at += body.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(Buffer.concat(list).length, 12);
  end.writeUInt32LE(at, 16);
  end.writeUInt16LE(7, 20);
  return new Uint8Array(Buffer.concat([...bodies, ...list, end, Buffer.from("comment")]));
}
export const word = (body: string) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><w:body>${body}<w:sectPr/></w:body></w:document>`;
export const docx = (body: string, how?: Parameters<typeof zip>[1]) => zip({ "[Content_Types].xml": "<Types/>", "word/document.xml": word(body) }, how);
export const p = (text: string, style = "") => `<w:p>${style && `<w:pPr><w:pStyle w:val="${style}"/><w:tabs><w:tab w:val="left"/></w:tabs></w:pPr>`}<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

/** Five letters for each four bytes, and a `z` for four zeros, as an old PDF has it. */
export function ascii85(data: Buffer): string {
  const all = Array.from({ length: Math.ceil(data.length / 4) }, (_, index) => {
    const four = data.subarray(index * 4, index * 4 + 4);
    let value = Buffer.concat([four, Buffer.alloc(4 - four.length)]).readUInt32BE();
    if (value === 0 && four.length === 4) return "z";
    let five = "";
    for (let letter = 0; letter < 5; letter += 1) {
      five = String.fromCharCode((value % 85) + 33) + five;
      value = Math.floor(value / 85);
    }
    return five.slice(0, four.length + 1);
  });
  return `${all.join("")}~>`;
}

export type Part = string | { dict: string; data: string | Buffer };
/** Objects from number 1 on. */
export function pdfOf(parts: readonly Part[], end = "trailer\n<< /Root 1 0 R >>\n%%EOF"): Uint8Array<ArrayBuffer> {
  const objects = parts.map((part, index) => {
    if (typeof part === "string") return Buffer.from(`${index + 1} 0 obj\n${part}\nendobj\n`, "latin1");
    const data = typeof part.data === "string" ? Buffer.from(part.data, "latin1") : part.data;
    return Buffer.concat([Buffer.from(`${index + 1} 0 obj\n<< /Length ${data.length} ${part.dict} >>\nstream\n`), data, Buffer.from("\nendstream\nendobj\n")]);
  });
  return new Uint8Array(Buffer.concat([Buffer.from("%PDF-1.7\n%\xe2\xe3\xcf\xd3\n", "latin1"), ...objects, Buffer.from(end)]));
}
export const HELVETICA = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>";
/** One page for each content. */
export function pdf(contents: string | string[], { font = HELVETICA as Part, more = [] as Part[], isPacked = false, end = undefined as string | undefined } = {}): Uint8Array<ArrayBuffer> {
  const all = [contents].flat();
  const first = 4 + more.length;
  const pages = all.flatMap((content, index): Part[] => [
    `<< /Type /Page /Parent 2 0 R /Contents ${first + index * 2 + 1} 0 R >>`,
    isPacked ? { dict: "/Filter /FlateDecode", data: deflateSync(Buffer.from(content, "latin1")) } : { dict: "", data: content },
  ]);
  const kids = all.map((_, index) => `${first + index * 2} 0 R`).join(" ");
  return pdfOf(["<< /Type /Catalog /Pages 2 0 R >>", `<< /Type /Pages /Kids [${kids}] /Resources << /Font << /F1 3 0 R >> >> >>`, font, ...more, ...pages], end);
}
