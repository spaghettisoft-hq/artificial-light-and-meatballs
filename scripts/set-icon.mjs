#!/usr/bin/env node
// Gives a product a picture file as its icon, and makes the product when there is none by that name.
//
//   node scripts/set-icon.mjs --session <session.json> [--private] "<product>" <picture>
//
// Run it as often as you like. The same picture again changes nothing, and another one takes its place.
// Undo in ALM brings the last one back. The picture is only a label: its rights stay unknown, so no
// film goes out with it.
import { stat } from "node:fs/promises";
import { basename, extname } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { hashOf, Studio } from "./studio-client.mjs";
import { newId } from "../apps/web/src/protocol/uuid.ts";

const TYPES = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".svg": "image/svg+xml", ".webp": "image/webp" };
const NOTE = "An app icon, to find this product by. Not for films.";

export async function setIcon(studio, name, path, { isPrivate = false } = {}) {
  const mime = TYPES[extname(path).toLowerCase()];
  if (!mime) throw new Error(`${basename(path)} is no picture ALM knows. Use PNG, SVG, JPEG or WebP. An .icns or .ico has to become a PNG first.`);
  const workspace = isPrivate ? "private" : "studio";
  const read = async () => (await studio.call("/api/sync?scope=studio")).entities;
  const kits = (await read()).filter(({ kind, data }) => kind === "brand" && data.name.trim().toLowerCase() === name.trim().toLowerCase());
  const [newest] = kits.sort((a, b) => b.data.version - a.data.version);
  if (newest && (newest.data.workspace ?? "studio") !== workspace) throw new Error(`${name} is in the ${isPrivate ? "studio" : "private"} workspace. ${isPrivate ? "Leave out" : "Add"} --private.`);
  let kit = newest;
  if (!kit) {
    const data = { name: name.trim(), version: 1, logoAssetIds: [], colors: [], fonts: [], voice: "", claims: [], bannedWords: [], endCards: [], sonicAssetIds: [], ...(isPrivate && { workspace }) };
    kit = { id: newId(), rev: 1, data };
    await studio.change("Start a product", [{ op: "create", kind: "brand", id: kit.id, projectId: null, data }]);
  }
  const file = { sha256: await hashOf(path), bytes: (await stat(path)).size, name: basename(path), mime, rights: "unknown", workspace };
  // A file ALM had before is more than an icon, and what is written about it stays.
  const isNew = !(await read()).some(({ kind, data }) => kind === "asset" && data.sha256 === file.sha256);
  const assetId = await studio.upload(path, file);
  if (kit.data.iconAssetId === assetId) return { id: kit.id, made: !newest, changed: false };
  const asset = (await read()).find(({ id }) => id === assetId);
  const ops = [{ op: "patch", id: kit.id, baseRev: kit.rev, patch: { iconAssetId: assetId } }];
  if (isNew && asset) ops.push({ op: "patch", id: assetId, baseRev: asset.rev, patch: { rightsNote: NOTE } });
  await studio.change(`Give ${kit.data.name} a logo`, ops);
  return { id: kit.id, made: !newest, changed: true };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { session: { type: "string" }, private: { type: "boolean", default: false } } });
  const [name, path] = positionals;
  if (!values.session || !name || !path || positionals.length > 2) throw new Error('Use it as: node scripts/set-icon.mjs --session <session.json> [--private] "<product>" <picture>');
  const studio = await Studio.in(values.session);
  const { id, made, changed } = await setIcon(studio, name, path, { isPrivate: values.private });
  console.log(`${name}: ${made ? "new product, " : ""}${changed ? "icon set" : "already has this icon"}. ${new URL(`/products/${id}`, studio.origin)}`);
}
