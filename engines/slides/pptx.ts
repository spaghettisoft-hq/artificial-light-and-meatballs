import type { Words } from "../cut/page/api.ts";
import type { Size } from "../cut/stage.ts";
import type { DrawnSlide, Movie } from "./draw.ts";
import { layout, master, NOTES_SIZE, notesMaster, notesPage, theme, tree } from "./frame-parts.ts";
import { escaped, file, type Link, links, NAMES } from "./xml.ts";
import type { DeckFonts } from "./fonts.ts";
import { type Entry, writeZip } from "./zip.ts";

/** PowerPoint measures in these. A 16:9 slide is 13.333 by 7.5 inches. */
const LONG_SIDE = 12192000;
const PER_POINT = 12700;
const MEDIA = "http://schemas.microsoft.com/office/2007/relationships/media";
const PACKAGE = "http://schemas.openxmlformats.org/package/2006/relationships/metadata";
const TYPE = "application/vnd.openxmlformats-officedocument";

/** Writes a talk as a PowerPoint file. Words are words, clips play when their slide comes up, and his lines are the notes. */
export async function writePptx(target: string, title: string, slides: readonly DrawnSlide[], drawn: Size, fonts: DeckFonts = {}): Promise<void> {
  const unit = LONG_SIDE / Math.max(drawn.width, drawn.height);
  const width = Math.round(drawn.width * unit);
  const height = Math.round(drawn.height * unit);
  const entries: Entry[] = [];
  const parts: { name: string; type: string }[] = [];
  const add = (name: string, type: string, text: string, to?: readonly Link[]): void => {
    parts.push({ name, type });
    entries.push({ name, text });
    if (to) entries.push({ name: name.replace(/([^/]+)$/, "_rels/$1.rels"), text: links(to) });
  };
  const media = new Map<string, string>();
  /** The same clip on two slides is in the file once. */
  const store = (path: string, kind: "image" | "movie"): string => {
    const known = media.get(path);
    if (known) return known;
    const name = `${kind}${media.size + 1}.${path.split(".").at(-1)}`;
    media.set(path, name);
    entries.push({ name: `ppt/media/${name}`, path });
    return name;
  };

  const officeLink = (type: string, to: string): Link => ({ type, to });
  const embeds = [...new Map(Object.values(fonts).map((font) => [font.name, font])).values()].flatMap(({ name, embed }) => (embed ? [{ name, embed }] : []));
  const own = new Map(Object.values(fonts).map(({ family, name }) => [family, name]));
  // Words in ALM's own type were measured against these, whatever the theme has for words he adds.
  const nameOf = ({ family, isTall }: Words): string => own.get(family ?? "") ?? (isTall ? (fonts.head ? "Impact" : "+mj-lt") : fonts.read ? "Arial" : "+mn-lt");
  add("ppt/presentation.xml", `${TYPE}.presentationml.presentation.main+xml`, presentation(slides.length, width, height, embeds.map(({ name }) => name)), [
    officeLink("slideMaster", "slideMasters/slideMaster1.xml"),
    officeLink("notesMaster", "notesMasters/notesMaster1.xml"),
    officeLink("theme", "theme/theme1.xml"),
    ...slides.map((_, at) => officeLink("slide", `slides/slide${at + 1}.xml`)),
    ...embeds.map((_, at) => officeLink("font", `fonts/font${at + 1}.fntdata`)),
  ]);
  embeds.forEach(({ embed }, at) => entries.push({ name: `ppt/fonts/font${at + 1}.fntdata`, data: embed }));
  add("ppt/slideMasters/slideMaster1.xml", `${TYPE}.presentationml.slideMaster+xml`, master(width, height), [
    officeLink("slideLayout", "../slideLayouts/slideLayout1.xml"),
    officeLink("theme", "../theme/theme1.xml"),
  ]);
  add("ppt/slideLayouts/slideLayout1.xml", `${TYPE}.presentationml.slideLayout+xml`, layout(width, height), [officeLink("slideMaster", "../slideMasters/slideMaster1.xml")]);
  add("ppt/notesMasters/notesMaster1.xml", `${TYPE}.presentationml.notesMaster+xml`, notesMaster(), [officeLink("theme", "../theme/theme2.xml")]);
  for (const at of [1, 2]) add(`ppt/theme/theme${at}.xml`, `${TYPE}.theme+xml`, theme(fonts.head?.name, fonts.read?.name));

  slides.forEach((slide, at) => {
    const number = at + 1;
    const to: Link[] = [
      officeLink("slideLayout", "../slideLayouts/slideLayout1.xml"),
      officeLink("notesSlide", `../notesSlides/notesSlide${number}.xml`),
      officeLink("image", `../media/${store(slide.picture.path, "image")}`),
    ];
    if (slide.movie) {
      const movie = `../media/${store(slide.movie.path, "movie")}`;
      to.push(officeLink("video", movie), { type: MEDIA, to: movie });
    }
    add(`ppt/slides/slide${number}.xml`, `${TYPE}.presentationml.slide+xml`, slideXml(slide, { width, height }, unit, nameOf), to);
    add(`ppt/notesSlides/notesSlide${number}.xml`, `${TYPE}.presentationml.notesSlide+xml`, notesPage(slide.notes), [
      officeLink("notesMaster", "../notesMasters/notesMaster1.xml"),
      officeLink("slide", `../slides/slide${number}.xml`),
    ]);
  });

  const core = `<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${escaped(title)}</dc:title></cp:coreProperties>`;
  add("docProps/core.xml", "application/vnd.openxmlformats-package.core-properties+xml", file(core));
  const app = '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>ALM</Application></Properties>';
  add("docProps/app.xml", `${TYPE}.extended-properties+xml`, file(app));

  const plain = [["rels", "application/vnd.openxmlformats-package.relationships+xml"], ["xml", "application/xml"], ["png", "image/png"], ["jpg", "image/jpeg"], ["mp4", "video/mp4"], ["fntdata", "application/x-fontdata"]];
  const types = [
    ...plain.map(([ending, type]) => `<Default Extension="${ending}" ContentType="${type}"/>`),
    ...parts.map(({ name, type }) => `<Override PartName="/${name}" ContentType="${type}"/>`),
  ];
  // Readers look for the list of parts first.
  await writeZip(target, [
    { name: "[Content_Types].xml", text: file(`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">${types.join("")}</Types>`) },
    {
      name: "_rels/.rels",
      text: links([officeLink("officeDocument", "ppt/presentation.xml"), { type: `${PACKAGE}/core-properties`, to: "docProps/core.xml" }, officeLink("extended-properties", "docProps/app.xml")]),
    },
    ...entries,
  ]);
}

function presentation(count: number, width: number, height: number, embedded: readonly string[]): string {
  const list = embedded.map((name, at) => `<p:embeddedFont><p:font typeface="${escaped(name)}"/><p:regular r:id="rId${count + 4 + at}"/></p:embeddedFont>`).join("");
  const fonts = list && `<p:embeddedFontLst>${list}</p:embeddedFontLst>`;
  // Ids below 256 are not allowed.
  const slides = Array.from({ length: count }, (_, at) => `<p:sldId id="${256 + at}" r:id="rId${at + 4}"/>`).join("");
  return file(
    `<p:presentation ${NAMES} ${list && 'embedTrueTypeFonts="1" '}saveSubsetFonts="1"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:notesMasterIdLst><p:notesMasterId r:id="rId2"/></p:notesMasterIdLst><p:sldIdLst>${slides}</p:sldIdLst><p:sldSz cx="${width}" cy="${height}"/>${NOTES_SIZE}${fonts}</p:presentation>`,
  );
}

function slideXml(slide: DrawnSlide, page: Size, unit: number, nameOf: (words: Words) => string): string {
  const { movie, words, after } = slide;
  const picture = movie ? movieShape(movie, slide, page) : pictureShape(page);
  // The largest words name the slide in PowerPoint's outline.
  const heading = words.length ? words.reduce((most, one) => (one.size > most.size ? one : most)) : undefined;
  const text = words.map((one, at) => textShape(one, at + 3, unit, one === heading, nameOf)).join("");
  const moves = after === undefined ? "" : `<p:transition advTm="${after}"/>`;
  return file(
    `<p:sld ${NAMES}><p:cSld>${tree(picture + text)}</p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>${moves}${movie ? playsAtOnce(movie) : ""}</p:sld>`,
  );
}

const box = (x: number, y: number, width: number, height: number): string =>
  `<a:xfrm><a:off x="${Math.round(x)}" y="${Math.round(y)}"/><a:ext cx="${Math.round(width)}" cy="${Math.round(height)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>`;

const pictureShape = ({ width, height }: Size): string =>
  `<p:pic><p:nvPicPr><p:cNvPr id="2" name="Picture"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rId3"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${box(0, 0, width, height)}</p:spPr></p:pic>`;

/** The clip, cropped or fitted as on the stage. */
function movieShape(movie: Movie, { clip }: DrawnSlide, page: Size): string {
  const shape = movie.width / movie.height;
  const wanted = page.width / page.height;
  let place = { x: 0, y: 0, ...page };
  let crop = "";
  if (clip?.picture.fit === "contain") {
    const width = Math.min(page.width, page.height * shape);
    const height = width / shape;
    place = { x: (page.width - width) / 2, y: (page.height - height) / 2, width, height };
  } else if (Math.abs(shape / wanted - 1) > 0.002) {
    const { x, y } = clip?.picture.focus ?? { x: 0.5, y: 0.5 };
    const cut = 100000 * (1 - Math.min(shape / wanted, wanted / shape));
    const [before, after] = [Math.round(cut * (shape > wanted ? x : y)), Math.round(cut * (1 - (shape > wanted ? x : y)))];
    crop = shape > wanted ? `<a:srcRect l="${before}" r="${after}"/>` : `<a:srcRect t="${before}" b="${after}"/>`;
  }
  const { from, to, length } = movie;
  // `end` counts from the end of the file. A clip that carries on over the next slide stops here in time.
  const rest = length - to;
  const trim = from > 0 || rest > 40 ? `<p14:trim${from > 0 ? ` st="${from}"` : ""}${rest > 40 ? ` end="${rest}"` : ""}/>` : "";
  const media = `<p:extLst><p:ext uri="{DAA4B4D4-6D71-4841-9C94-3DE7FCFB9230}"><p14:media xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main" r:embed="rId5">${trim}</p14:media></p:ext></p:extLst>`;
  return `<p:pic><p:nvPicPr><p:cNvPr id="2" name="Clip"><a:hlinkClick r:id="" action="ppaction://media"/></p:cNvPr><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr><a:videoFile r:link="rId4"/>${media}</p:nvPr></p:nvPicPr><p:blipFill><a:blip r:embed="rId3"/>${crop}<a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${box(place.x, place.y, place.width, place.height)}</p:spPr></p:pic>`;
}

/** Starts the clip with its slide, not with a click of its own. This is what PowerPoint writes for "Automatically". */
function playsAtOnce({ from, to }: Movie): string {
  const now = '<p:stCondLst><p:cond delay="0"/></p:stCondLst>';
  const turn = (when: string): string => `<p:cond evt="${when}" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond>`;
  const play = `<p:cmd type="call" cmd="playFrom(0.0)"><p:cBhvr><p:cTn id="6" dur="${to - from}" fill="hold"/><p:tgtEl><p:spTgt spid="2"/></p:tgtEl></p:cBhvr></p:cmd>`;
  const effect = `<p:par><p:cTn id="5" presetID="1" presetClass="mediacall" presetSubtype="0" fill="hold" nodeType="afterEffect">${now}<p:childTnLst>${play}</p:childTnLst></p:cTn></p:par>`;
  const group = `<p:par><p:cTn id="4" fill="hold">${now}<p:childTnLst>${effect}</p:childTnLst></p:cTn></p:par>`;
  const first = `<p:par><p:cTn id="3" fill="hold"><p:stCondLst><p:cond delay="indefinite"/><p:cond evt="onBegin" delay="0"><p:tn val="2"/></p:cond></p:stCondLst><p:childTnLst>${group}</p:childTnLst></p:cTn></p:par>`;
  const main = `<p:seq concurrent="1" nextAc="seek"><p:cTn id="2" dur="indefinite" nodeType="mainSeq"><p:childTnLst>${first}</p:childTnLst></p:cTn><p:prevCondLst>${turn("onPrev")}</p:prevCondLst><p:nextCondLst>${turn("onNext")}</p:nextCondLst></p:seq>`;
  const clip = `<p:video><p:cMediaNode vol="80000"><p:cTn id="7" fill="hold" display="0"><p:stCondLst><p:cond delay="indefinite"/></p:stCondLst></p:cTn><p:tgtEl><p:spTgt spid="2"/></p:tgtEl></p:cMediaNode></p:video>`;
  return `<p:timing><p:tnLst><p:par><p:cTn id="1" dur="indefinite" restart="never" nodeType="tmRoot"><p:childTnLst>${main}${clip}</p:childTnLst></p:cTn></p:par></p:tnLst></p:timing>`;
}

const ALIGN = { left: "l", center: "ctr", right: "r" } as const;

/**
 * Words where they were, as wide as they were, in the brand's own font or in one that every computer has. The lines break where
 * they did, and there is room at the sides for a longer word.
 */
function textShape(words: Words, id: number, unit: number, isHeading: boolean, nameOf: (words: Words) => string): string {
  const { lines, size, fit, color, bold, italic, align, isTall, lineHeight, ground } = words;
  const slack = words.width * 0.04;
  const place = box((words.x - (align === "left" ? 0 : align === "right" ? slack : slack / 2)) * unit, words.y * unit, (words.width + slack) * unit, words.height * unit);
  const points = Math.max(100, Math.round((size * fit * unit * 100) / PER_POINT));
  const spacing = Math.max(100, Math.round((lineHeight * unit * 100) / PER_POINT));
  const look = `<a:rPr lang="en-US" sz="${points}" b="${bold && !isTall && !words.family ? 1 : 0}" i="${italic ? 1 : 0}"><a:solidFill><a:srgbClr val="${color.toUpperCase()}"/></a:solidFill><a:latin typeface="${escaped(nameOf(words))}"/></a:rPr>`;
  const runs = lines.map((line) => `<a:r>${look}<a:t>${escaped(line)}</a:t></a:r>`).join(`<a:br>${look}</a:br>`);
  const kind = isHeading ? '<p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="title"/></p:nvPr>' : '<p:cNvSpPr txBox="1"/><p:nvPr/>';
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${isHeading ? "Title" : `Words ${id - 2}`}"/>${kind}</p:nvSpPr><p:spPr>${place}${ground ? `<a:solidFill><a:srgbClr val="${ground.toUpperCase()}"/></a:solidFill>` : "<a:noFill/>"}</p:spPr><p:txBody><a:bodyPr wrap="square" lIns="0" tIns="0" rIns="0" bIns="0" anchor="ctr"><a:noAutofit/></a:bodyPr><a:lstStyle/><a:p><a:pPr algn="${ALIGN[align]}"><a:lnSpc><a:spcPts val="${spacing}"/></a:lnSpc></a:pPr>${runs}</a:p></p:txBody></p:sp>`;
}
