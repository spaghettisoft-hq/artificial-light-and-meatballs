// An address that signs in for whoever calls it, so that a throwaway studio can be used and tested by
// programs that know nothing about sessions. The server behind it checks every request as ever.
//
// Whoever reaches this address is the director. Only throwaway studios get one, never the desktop app's.
import { readFileSync } from "node:fs";
import { createServer, request } from "node:http";

/**
 * Uses the one-time link of a server that has just started. Without a name on it a request is then the
 * director's, and `/mcp` gets the agents' secret. A request that brings a secret of its own keeps that.
 */
export async function startSigningProxy(door, sessionFile) {
  const entered = await fetch(door, { redirect: "manual" });
  const [cookie] = entered.headers.getSetCookie();
  if (!cookie) throw new Error(`The server's link didn't work: ${entered.status}`);
  const owner = cookie.split(";")[0];
  const { origin, agent } = JSON.parse(readFileSync(sessionFile, "utf8"));
  const sign = ({ url, headers }) => {
    if (headers.authorization || headers.cookie?.includes("alm_session=")) return headers;
    if (new URL(url, origin).pathname === "/mcp") return { ...headers, authorization: `Bearer ${agent}` };
    return { ...headers, cookie: [headers.cookie, owner].filter(Boolean).join("; ") };
  };
  const server = createServer((from, to) => {
    const onward = request(new URL(from.url, origin), { method: from.method, headers: sign(from) }, (answer) => {
      to.writeHead(answer.statusCode, answer.headers);
      // An event stream has a head long before it has an event.
      to.flushHeaders();
      answer.pipe(to);
      answer.on("error", () => to.destroy());
    });
    // A server that is gone looks gone from here too.
    onward.on("error", () => to.destroy());
    to.on("close", () => onward.destroy());
    from.pipe(onward);
  });
  // A long upload may take longer than the five minutes Node allows.
  server.requestTimeout = 0;
  await new Promise((done, fail) => server.once("error", fail).listen(0, "127.0.0.1", done));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    stop: () => new Promise((done) => (server.close(done), server.closeAllConnections())),
  };
}
