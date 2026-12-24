// A provider with an API key, on this machine. It writes down every request and answers as it is told.
import { createServer, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { after } from "node:test";

export type Heard = { method: string; path: string; query: URLSearchParams; headers: IncomingHttpHeaders; body: string };
export type Answer = (heard: Heard, response: ServerResponse, request: IncomingMessage) => void;

export const SECRET = "made-up/key+0123456789";
/** The key as it is, and as it could travel. */
export const holdsSecret = (text: string): boolean => [SECRET, encodeURIComponent(SECRET), Buffer.from(SECRET).toString("base64")].some((form) => text.includes(form));

export async function fakeService(answer: Answer): Promise<{ url: string; heard: Heard[] }> {
  const heard: Heard[] = [];
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += String(chunk);
    const { pathname, searchParams } = new URL(request.url ?? "/", "http://127.0.0.1");
    const one = { method: request.method ?? "", path: pathname, query: searchParams, headers: request.headers, body };
    heard.push(one);
    answer(one, response, request);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, heard };
}

/** An address on this machine where nobody listens. */
export async function nobodyThere(): Promise<string> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((done) => void server.close(() => done()));
  return `http://127.0.0.1:${port}`;
}

export const json = (response: ServerResponse, status: number, body: unknown): void => void response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));

/** What a paid call can answer when it certainly did nothing, and when nobody can tell. */
export const REFUSED = [400, 401, 402, 403, 404, 413, 422, 429];
export const UNCLEAR: Readonly<Record<string, Answer>> = {
  ...Object.fromEntries([408, 409, 500, 502, 503, 504].map((status) => [`a ${status}`, (_heard, response) => json(response, status, { detail: `No, ${SECRET}.` })] satisfies [string, Answer])),
  "a dropped connection": (_heard, _response, request) => void request.socket.destroy(),
  "an answer that breaks off": (_heard, response, request) => {
    response.writeHead(200, { "content-type": "application/json", "content-length": "1000" });
    response.write('{"request_id": "', () => setTimeout(() => request.socket.destroy(), 20));
  },
  "no answer in time": () => undefined,
  "a redirect": (_heard, response) => void response.writeHead(307, { location: "/elsewhere" }).end(),
};
