import { type IncomingMessage, request as plain } from "node:http";
import { request as secure } from "node:https";
import type { LookupFunction } from "node:net";
import { locate, type Network, Unreachable } from "./address.ts";

const MOST_REDIRECTS = 5;
const PATIENCE_MS = 10_000;

export type Answer = { url: URL; type: string; body: Buffer };

/**
 * Reads a few small files from one website, as a stranger would: no cookies, no name, nothing of ours.
 * The director typed the first address, so it may be on his own network. Once any step was on the open web,
 * nothing it leads to may be on his network again.
 */
export class Visit {
  private wasPublic = false;
  private readonly signal: AbortSignal;
  private readonly network: Network;

  constructor(signal: AbortSignal, network: Network) {
    this.signal = signal;
    this.network = network;
  }

  async read(from: URL, most: number): Promise<Answer> {
    let url = from;
    for (let step = 0; step <= MOST_REDIRECTS; step++) {
      const response = await this.ask(url);
      const { statusCode = 0, headers } = response;
      if (statusCode >= 300 && statusCode < 400 && headers.location) {
        response.destroy();
        url = new URL(headers.location, url);
        continue;
      }
      if (statusCode !== 200) {
        response.destroy();
        throw new Unreachable(`${url.host} answered ${statusCode}.`);
      }
      return { url, type: (headers["content-type"] ?? "").split(";")[0]?.trim().toLowerCase() ?? "", body: await bodyOf(response, most) };
    }
    throw new Unreachable(`${from.host} leads around in circles.`);
  }

  private async ask(url: URL): Promise<IncomingMessage> {
    if (url.protocol !== "http:" && url.protocol !== "https:") throw new Unreachable("That is not a web address.");
    const { address, family, reach } = await locate(url, !this.wasPublic, this.network);
    if (reach === "public") this.wasPublic = true;
    const lookup: LookupFunction = (_host, options, done) => (options.all ? done(null, [{ address, family }]) : done(null, address, family));
    const signal = AbortSignal.any([this.signal, AbortSignal.timeout(PATIENCE_MS)]);
    const headers = { accept: "text/html,image/*,*/*", "accept-encoding": "identity", "user-agent": "Mozilla/5.0 (compatible; icon reader)" };
    return new Promise((resolve, reject) => {
      const send = url.protocol === "https:" ? secure : plain;
      // A name and password in the address would only be sent to somebody else.
      send({ protocol: url.protocol, hostname: url.hostname.replace(/^\[|\]$/g, ""), port: url.port, path: url.pathname + url.search, headers, lookup, signal, agent: false }, resolve)
        .once("error", reject)
        .end();
    });
  }
}

async function bodyOf(response: IncomingMessage, most: number): Promise<Buffer> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of response as AsyncIterable<Buffer>) {
    size += part.length;
    if (size > most) {
      response.destroy();
      throw new Unreachable("That file is too large for an icon.");
    }
    parts.push(part);
  }
  return Buffer.concat(parts);
}
