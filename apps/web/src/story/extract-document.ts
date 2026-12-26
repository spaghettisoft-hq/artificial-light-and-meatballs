import { type Bytes, DocumentError } from "./unpack";

/*
 * The words of a script or a brief that somebody wrote elsewhere. All of it happens in this window, and nothing is
 * sent to anybody, so it is as safe for the Private workspace as typing.
 */

export type DocumentFormat = "docx" | "pdf" | "fountain" | "md" | "txt";

/** For the `accept` of a file input. */
export const DOCUMENT_ACCEPT = ".docx,.pdf,.fountain,.md,.txt";

const MIMES: Readonly<Record<string, DocumentFormat>> = {
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/pdf": "pdf",
  "application/x-pdf": "pdf",
  "text/x-fountain": "fountain",
  "text/markdown": "md",
  "text/x-markdown": "md",
  "text/plain": "txt",
};
const ENDINGS: Readonly<Record<string, DocumentFormat>> = { docx: "docx", pdf: "pdf", fountain: "fountain", md: "md", markdown: "md", txt: "txt" };

const AS_TEXT = "save it again as plain text";
/** What else they can do with a file that didn't open. */
const INSTEAD: Readonly<Record<DocumentFormat, string>> = { docx: "save it as .txt", pdf: "save it as .docx or .txt", fountain: AS_TEXT, md: AS_TEXT, txt: AS_TEXT };

const MOST_BYTES = 50 * 1024 * 1024;
/** Five times a long script. More would hold up the page. */
const MOST_LETTERS = 1_000_000;

type Named = Pick<File, "name" | "type">;

/** By its name first. Not every system knows what a `.fountain` is, and some call it plain text. */
function formatOf({ name, type }: Named): DocumentFormat | undefined {
  const ending = /\.([^.\s]+)\s*$/.exec(name)?.[1]?.toLowerCase();
  const mime = type.split(";")[0]?.trim().toLowerCase() ?? "";
  const byName = ending === undefined || !Object.hasOwn(ENDINGS, ending) ? undefined : ENDINGS[ending];
  return byName ?? (Object.hasOwn(MIMES, mime) ? MIMES[mime] : undefined);
}

export const isSupportedDocument = (file: Named): boolean => formatOf(file) !== undefined;

/**
 * Reads the words of a document, as they are. When it can't, it throws an `Error` whose message says why and what
 * to do instead, and is made to be shown as it is.
 */
export async function extractDocumentText(file: File): Promise<{ text: string; format: DocumentFormat }> {
  const name = file.name || "That file";
  const format = formatOf(file);
  if (!format) throw new DocumentError(`ALM can’t read ${name}. Choose a .docx, .pdf, .fountain, .md or .txt file, or paste the words.`);
  if (file.size > MOST_BYTES) throw new DocumentError(`${name} is too large to read. Paste the words, or save only the text as .txt.`);
  let text: string;
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    text = tidy(await read(bytes, format));
  } catch (error) {
    // Whatever else went wrong has a message for programmers.
    const why = error instanceof DocumentError ? error.message : "It is damaged, or it isn’t what its name says.";
    throw new DocumentError(`ALM can’t read ${name}. ${why} Paste the words, or ${INSTEAD[format]}.`, { cause: error });
  }
  if (text.trim() === "") throw new DocumentError(`There are no words in ${name}. Choose another file, or paste the words.`);
  if (text.length > MOST_LETTERS) throw new DocumentError(`${name} is too long to read in one go. Paste the part you need.`);
  return { text, format };
}

async function read(bytes: Bytes, format: DocumentFormat): Promise<string> {
  // Neither is needed before somebody brings such a file.
  if (format === "docx") return (await import("./read-docx")).readDocx(bytes);
  if (format === "pdf") return (await import("./read-pdf")).readPdf(bytes);
  return decode(bytes);
}

function decode(bytes: Bytes): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    // An old text file from Windows. Read as UTF-8, each curly quote in it would be a black diamond.
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

const tidy = (text: string): string => text.replace(/^\ufeff/, "").replace(/\r\n?/g, "\n");
