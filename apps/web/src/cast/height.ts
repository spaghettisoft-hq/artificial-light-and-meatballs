const CM_PER_INCH = 2.54;

/** Reads a height as people write one: 168, 168 cm, 1.68 m, 5'6" or 5 ft 6. */
export function readHeight(text: string): number | null {
  const clean = text.trim().toLowerCase().replace(",", ".").replace(/[’′]/g, "'").replace(/[”″]/g, '"');
  const feet = /^(\d+)\s*(?:'|ft|feet|foot)\s*(\d+(?:\.\d+)?)?\s*(?:"|''|in|inch|inches)?$/.exec(clean);
  const metric = /^(\d+(?:\.\d+)?)\s*(cm|m)?$/.exec(clean);
  let cm = 0;
  if (feet) cm = (Number(feet[1]) * 12 + Number(feet[2] ?? 0)) * CM_PER_INCH;
  // Nobody is two centimeters tall, and a mouse is five.
  else if (metric) cm = Number(metric[1]) * (metric[2] === "m" || (!metric[2] && Number(metric[1]) < 3) ? 100 : 1);
  return Math.round(cm) > 0 ? Math.round(cm) : null;
}
