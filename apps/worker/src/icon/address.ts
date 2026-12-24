import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";

/** Never, whoever asks: this machine, the link it is on, and what isn't an address of one machine. */
const NEVER = new BlockList();
NEVER.addSubnet("0.0.0.0", 8, "ipv4");
NEVER.addSubnet("127.0.0.0", 8, "ipv4");
NEVER.addSubnet("169.254.0.0", 16, "ipv4");
NEVER.addSubnet("192.0.0.0", 24, "ipv4");
NEVER.addSubnet("224.0.0.0", 3, "ipv4");
NEVER.addSubnet("::", 127, "ipv6");
NEVER.addSubnet("fe80::", 10, "ipv6");
NEVER.addSubnet("ff00::", 8, "ipv6");

/** Networks of our own: at home, at work, and private overlays. */
const PRIVATE = new BlockList();
PRIVATE.addSubnet("10.0.0.0", 8, "ipv4");
PRIVATE.addSubnet("100.64.0.0", 10, "ipv4");
PRIVATE.addSubnet("172.16.0.0", 12, "ipv4");
PRIVATE.addSubnet("192.168.0.0", 16, "ipv4");
PRIVATE.addSubnet("198.18.0.0", 15, "ipv4");
PRIVATE.addSubnet("fc00::", 7, "ipv6");

export type Reach = "public" | "private" | "never";

/** Forms of IPv6 that carry an IPv4 address: mapped, translated (64:ff9b::/96) and 6to4. */
const CARRIERS = new BlockList();
CARRIERS.addSubnet("::ffff:0:0", 96, "ipv6");
CARRIERS.addSubnet("64:ff9b::", 96, "ipv6");
CARRIERS.addSubnet("2002::", 16, "ipv6");

export function reachOf(address: string): Reach {
  const family = isIP(address) === 6 ? "ipv6" : "ipv4";
  if (isIP(address) === 0 || (family === "ipv6" && CARRIERS.check(address, family))) return "never";
  if (NEVER.check(address, family)) return "never";
  return PRIVATE.check(address, family) ? "private" : "public";
}

export type Place = { address: string; family: 4 | 6; reach: "public" | "private" };

/** Not allowed, or not there. */
export class Unreachable extends Error {
  override name = "Unreachable";
}

/** Where names lead and what may be reached. Only a test has another one. */
export type Network = { resolve: (host: string) => Promise<readonly { address: string; family: number }[]>; reachOf: (address: string) => Reach };
export const network: Network = { resolve: (host) => lookup(host, { all: true, verbatim: true }), reachOf };

/**
 * The machine to connect to. It is looked up once and then connected to by its number, so a name can't
 * say one thing while it is checked and another right after. One bad answer makes all of them bad.
 */
export async function locate({ hostname }: URL, mayBePrivate: boolean, { resolve, reachOf: reach }: Network): Promise<Place> {
  const host = hostname.replace(/^\[|\]$/g, "");
  const found = isIP(host) ? [{ address: host, family: isIP(host) }] : await resolve(host).catch(() => []);
  const places = found.map(({ address, family }) => ({ address, family: family === 6 ? (6 as const) : (4 as const), reach: reach(address) }));
  const [first] = places;
  if (!first) throw new Unreachable(`${host} has no address.`);
  if (places.some((place) => place.reach === "never" || (place.reach === "private" && !mayBePrivate))) throw new Unreachable(`${host} is not a place ALM may look.`);
  return { address: first.address, family: first.family, reach: first.reach === "private" ? "private" : "public" };
}
