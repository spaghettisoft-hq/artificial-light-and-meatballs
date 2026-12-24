import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import * as z from "zod/mini";
import { detail, log } from "../log.ts";
import type { Hands } from "./hands.ts";
import { isTool, type Result, TOOLS } from "./tools.ts";

const request = z.object({ id: z.optional(z.unknown()), method: z.string(), params: z.optional(z.looseObject({ name: z.optional(z.string()), arguments: z.optional(z.unknown()), protocolVersion: z.optional(z.string()) })) });

/**
 * Splicey's tools, for the one Claude that stays open. It speaks MCP on this Mac only, behind a key nobody else
 * knows. Whose turn it is changes, and the address doesn't.
 */
export class SpliceyDesk {
  /** The turn that is under way. Between two of them nothing can be done. */
  hands: Hands | undefined;
  onCall: ((name: string) => void) | undefined;
  private readonly key = `/${crypto.randomUUID()}`;
  private readonly server = createServer((incoming, response) => void this.answer(incoming, response));

  static async open(): Promise<SpliceyDesk> {
    const desk = new SpliceyDesk();
    await new Promise<void>((resolve, reject) => desk.server.once("error", reject).listen(0, "127.0.0.1", resolve));
    return desk;
  }

  get url(): string {
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}${this.key}`;
  }

  async close(): Promise<void> {
    this.hands = undefined;
    this.server.closeAllConnections();
    await new Promise((resolve) => this.server.close(resolve));
  }

  private async answer(incoming: IncomingMessage, response: ServerResponse): Promise<void> {
    const send = (status: number, body?: object): void => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(body && JSON.stringify({ jsonrpc: "2.0", ...body }));
    };
    if (incoming.url !== this.key) return send(404);
    if (incoming.method !== "POST") return send(405);
    let id: unknown = null;
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of incoming) chunks.push(chunk as Buffer);
      const { method, params, ...about } = request.parse(JSON.parse(Buffer.concat(chunks).toString()));
      if (about.id === undefined) return send(202);
      id = about.id;
      if (method === "initialize") return send(200, { id, result: { protocolVersion: params?.protocolVersion ?? "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: "alm", version: "1" } } });
      if (method === "tools/list") return send(200, { id, result: { tools: TOOLS } });
      if (method !== "tools/call") return send(200, { id, result: {} });
      return send(200, { id, result: await this.call(params?.name ?? "", params?.arguments ?? {}) });
    } catch (error) {
      log("Splicey's desk broke", { error: detail(error) });
      send(200, { id, result: { content: [{ type: "text", text: "ALM can't be reached. That may have worked all the same, so look before you try it again." }], isError: true } satisfies Result });
    }
  }

  private async call(name: string, args: unknown): Promise<Result> {
    if (!isTool(name)) return { content: [{ type: "text", text: `There is no tool called ${name}.` }], isError: true };
    if (!this.hands) return { content: [{ type: "text", text: "That turn is over." }], isError: true };
    this.onCall?.(name);
    return this.hands.do(name, args);
  }
}
