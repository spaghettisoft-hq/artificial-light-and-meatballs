/** Text in an XML file. Characters that XML has no way to write are left out. */
export function escaped(text: string): string {
  return text
    // oxlint-disable-next-line no-control-regex -- these are the ones XML forbids
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
export const NAMES =
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';

export const file = (body: string): string => HEAD + body;

const OFFICE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

export type Link = { type: string; to: string };

/** The files a part points at. The first is `rId1`. */
export function links(all: readonly Link[]): string {
  const each = all.map(({ type, to }, at) => `<Relationship Id="rId${at + 1}" Type="${type.includes(":") ? type : `${OFFICE}/${type}`}" Target="${escaped(to)}"/>`);
  return file(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${each.join("")}</Relationships>`);
}
