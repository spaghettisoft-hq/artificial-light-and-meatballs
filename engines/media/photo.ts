import { readFile } from "node:fs/promises";
import { CantRead, ffmpeg, ffprobe, run, type RunOptions, ToolError } from "../tool.ts";
import { probe } from "./probe.ts";

const ASK_FOR_ANOTHER = "This computer can't open that HEIC photo. Save it as a JPEG or PNG and add that file instead.";

/**
 * An iPhone photo as a PNG, whole and upright. macOS reads every kind. Elsewhere it depends on the FFmpeg: 6 opens
 * none, 8 does it right, and 7 says nothing while it takes one tile of a large photo for all of it, and leaves a turned
 * one lying down. So what comes out is held against what the photo says about itself.
 */
export async function convertHeic(source: string, target: string, { platform = process.platform, ...options }: RunOptions & { platform?: NodeJS.Platform } = {}): Promise<void> {
  if (platform === "darwin") {
    await run("/usr/bin/sips", ["-s", "format", "png", source, "--out", target], options);
    return;
  }
  try {
    await ffmpeg(["-i", source, "-frames:v", "1", "-update", "1", target], options);
    if (await isRight(source, target, options)) return;
  } catch (error) {
    if (!(error instanceof ToolError)) throw error;
    throw new CantRead(ASK_FOR_ANOTHER, { cause: error });
  }
  throw new CantRead(ASK_FOR_ANOTHER);
}

type Size = { width: number; height: number };

/** Encoders round a side up to a multiple of eight, and don't always say so. */
const PADDING = 8;

async function isRight(source: string, target: string, options: RunOptions): Promise<boolean> {
  const said = factsOf(await readFile(source));
  const { picture } = await probe(target, options);
  if (!picture) return false;
  // Lying down, because it may have been turned.
  const [made, wanted] = [lying(picture), lying(said)];
  if (made.width < wanted.width - PADDING || made.height < wanted.height - PADDING) return false;
  if (!said.isTurned) return true;
  // An FFmpeg that puts tiles together also turns them. For a photo in one piece, it says whether it saw the turn.
  const { streams = [] } = (await ffprobe(["-show_streams", source], options)) as { streams?: (Partial<Size> & { side_data_list?: { rotation?: number }[] })[] };
  const whole = streams.find(({ width, height }) => width === said.width && height === said.height);
  return !whole || (whole.side_data_list ?? []).some(({ rotation }) => rotation);
}

const lying = ({ width, height }: Size): Size => ({ width: Math.max(width, height), height: Math.min(width, height) });

/** How a HEIC starts the size of each picture in it, and how far one is turned: the box's length and its name. */
const SIZE_BOX = Buffer.from("000000146973706500000000", "hex");
const TURN_BOX = Buffer.from("0000000969726f74", "hex");

/** The size of the largest picture in a HEIC, which is the photo while the others are its tiles and extras, and whether it says to turn it. */
function factsOf(heic: Buffer): Size & { isTurned: boolean } {
  const sizes = placesOf(heic, SIZE_BOX, 20).map((at) => ({ width: heic.readUInt32BE(at + 12), height: heic.readUInt32BE(at + 16) }));
  const largest = sizes.reduce((most, one) => (one.width * one.height > most.width * most.height ? one : most), { width: 0, height: 0 });
  // Quarter turns are in the lowest two bits.
  return { ...largest, isTurned: placesOf(heic, TURN_BOX, 9).some((at) => (heic.readUInt8(at + 8) & 3) !== 0) };
}

function placesOf(file: Buffer, box: Buffer, length: number): number[] {
  const places: number[] = [];
  for (let at = file.indexOf(box); at >= 0 && at + length <= file.length; at = file.indexOf(box, at + 1)) places.push(at);
  return places;
}
