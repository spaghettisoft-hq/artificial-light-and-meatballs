import { escaped, file, NAMES } from "./xml.ts";

// The parts of a PowerPoint file that are the same in every talk: the master, its one layout, the
// theme and the page that notes are printed on. PowerPoint refuses to open a file without them.

const GROUP =
  '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';
/** Everything on a slide, in drawing order. */
export const tree = (shapes: string): string => `<p:spTree>${GROUP}${shapes}</p:spTree>`;

export const BLACK = '<p:bg><p:bgPr><a:solidFill><a:srgbClr val="000000"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>';
/** Light words on a dark slide, so one he adds looks like the rest. */
const COLORS =
  'bg1="dk1" tx1="lt1" bg2="dk2" tx2="lt2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"';

const place = (x: number, y: number, cx: number, cy: number): string => `<a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>`;

function titleBox(width: number, height: number): string {
  const at = place(Math.round(width * 0.08), Math.round(height * 0.3), Math.round(width * 0.84), Math.round(height * 0.4));
  return `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr>${at}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr lIns="0" tIns="0" rIns="0" bIns="0" anchor="ctr"/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US"/><a:t>Title</a:t></a:r></a:p></p:txBody></p:sp>`;
}

const level = (size: number, fonts: string): string =>
  `<a:lvl1pPr algn="ctr" defTabSz="914400" rtl="0" eaLnBrk="1" latinLnBrk="0" hangingPunct="1"><a:spcBef><a:spcPct val="0"/></a:spcBef><a:buNone/><a:defRPr sz="${size}" kern="1200"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="${fonts}-lt"/><a:ea typeface="${fonts}-ea"/><a:cs typeface="${fonts}-cs"/></a:defRPr></a:lvl1pPr>`;

export const master = (width: number, height: number): string =>
  file(
    `<p:sldMaster ${NAMES}><p:cSld>${BLACK}${tree(titleBox(width, height))}</p:cSld><p:clrMap ${COLORS}/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst><p:txStyles><p:titleStyle>${level(6000, "+mj")}</p:titleStyle><p:bodyStyle>${level(2800, "+mn")}</p:bodyStyle><p:otherStyle>${level(1800, "+mn")}</p:otherStyle></p:txStyles></p:sldMaster>`,
  );

export const layout = (width: number, height: number): string =>
  file(`<p:sldLayout ${NAMES} type="titleOnly" preserve="1"><p:cSld name="Slide">${tree(titleBox(width, height))}</p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`);

const color = (name: string, value: string): string => `<a:${name}><a:srgbClr val="${value}"/></a:${name}>`;

export function theme(headings = "Impact", body = "Arial"): string {
  const colors = [
    color("dk1", "000000"), color("lt1", "F4F2EE"), color("dk2", "141414"), color("lt2", "C9C5BC"), color("accent1", "4FB8FF"),
    color("accent2", "C46631"), color("accent3", "F2C14E"), color("accent4", "7FA99B"), color("accent5", "D1495B"), color("accent6", "A8A49B"),
    color("hlink", "4FB8FF"), color("folHlink", "A8A49B"),
  ];
  const font = (tag: string, face: string): string => `<a:${tag}><a:latin typeface="${face}"/><a:ea typeface=""/><a:cs typeface=""/></a:${tag}>`;
  const fill = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
  const line = `<a:ln w="6350" cap="flat" cmpd="sng" algn="ctr">${fill}<a:prstDash val="solid"/><a:miter lim="800000"/></a:ln>`;
  const effect = "<a:effectStyle><a:effectLst/></a:effectStyle>";
  const three = (one: string): string => one.repeat(3);
  return file(
    `<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="ALM"><a:themeElements><a:clrScheme name="ALM">${colors.join("")}</a:clrScheme><a:fontScheme name="ALM">${font("majorFont", escaped(headings))}${font("minorFont", escaped(body))}</a:fontScheme><a:fmtScheme name="ALM"><a:fillStyleLst>${three(fill)}</a:fillStyleLst><a:lnStyleLst>${three(line)}</a:lnStyleLst><a:effectStyleLst>${three(effect)}</a:effectStyleLst><a:bgFillStyleLst>${three(fill)}</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`,
  );
}

const NOTES = { width: 6858000, height: 9144000 };
const PICTURE = place(685800, 1143000, 5486400, 3086100);
const WORDS = place(685800, 4400550, 5486400, 3600450);

const notesShapes = (picture: string, words: string, text: string): string =>
  `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Slide"/><p:cNvSpPr><a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/></p:cNvSpPr><p:nvPr><p:ph type="sldImg"${picture ? ' idx="2"' : ""}/></p:nvPr></p:nvSpPr><p:spPr>${picture}</p:spPr></p:sp><p:sp><p:nvSpPr><p:cNvPr id="3" name="Notes"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body"${picture ? ' sz="quarter" idx="3"' : ' idx="1"'}/></p:nvPr></p:nvSpPr><p:spPr>${words}</p:spPr><p:txBody><a:bodyPr/><a:lstStyle/>${text}</p:txBody></p:sp>`;

export const notesMaster = (): string => {
  const box = (at: string): string => `${at}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>`;
  const style = '<a:lvl1pPr algn="l"><a:defRPr sz="1400" kern="1200"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/><a:cs typeface="+mn-cs"/></a:defRPr></a:lvl1pPr>';
  const colors = COLORS.replace('bg1="dk1" tx1="lt1" bg2="dk2" tx2="lt2"', 'bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2"');
  return file(
    `<p:notesMaster ${NAMES}><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg>${tree(notesShapes(box(PICTURE), box(WORDS), "<a:p><a:r><a:rPr lang=\"en-US\"/><a:t>Notes</a:t></a:r></a:p>"))}</p:cSld><p:clrMap ${colors}/><p:notesStyle>${style}</p:notesStyle></p:notesMaster>`,
  );
};

/** What he says while a slide is up. */
export function notesPage(lines: readonly string[]): string {
  const text = (lines.length ? lines : [""]).map((line) => (line ? `<a:p><a:r><a:rPr lang="en-US"/><a:t>${escaped(line)}</a:t></a:r></a:p>` : "<a:p/>")).join("");
  return file(`<p:notes ${NAMES}><p:cSld>${tree(notesShapes("", "", text))}</p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:notes>`);
}

export const NOTES_SIZE = `<p:notesSz cx="${NOTES.width}" cy="${NOTES.height}"/>`;
