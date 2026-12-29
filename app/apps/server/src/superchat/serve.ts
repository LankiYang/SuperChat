import type { ServerWebSocket } from "bun";
import type { Viewer } from "./events";
import { createHTTP, type Options } from "./http";

type Connection = ({ kind: "device" } | { kind: "viewer"; viewer: Viewer }) & { frames: number; window: number };
type Socket = ServerWebSocket<Connection>;

export async function serve(opts: Options) {
  const http = createHTTP(opts);
  const { devices, hub, app, auth, origin, flow } = http;
  const { config } = opts;
  const host = new URL(origin).host;
  await flow.recover();
  const server = Bun.serve<Connection>({
    hostname: config.HOST,
    port: config.PORT,
    maxRequestBodySize: 2 * 1024 * 1024,
    idleTimeout: 45,
    async fetch(req, server) {
      const url = new URL(req.url);
      const headers = req.headers;
      if (url.host !== host || headers.get("host") !== host) return new Response("Invalid host", { status: 403 });
      if (url.pathname === "/live" || url.pathname === "/bridge/connect") {
        const device = url.pathname === "/bridge/connect";
        const from = headers.get("origin");
        if (device ? !!from : from !== origin) return new Response(null, { status: 403 });
        const initial = { frames: 0, window: Date.now() };
        let data: Connection;
        if (device) data = { kind: "device", ...initial };
        else {
          const viewer = await auth.get(headers).catch(() => null);
          if (!viewer || viewer.me.mustChange) return new Response(null, { status: 401 });
          data = { kind: "viewer", viewer, ...initial };
        }
        if (server.upgrade(req, { data })) return;
        return new Response(null, { status: 400 });
      }
      return app.fetch(req);
    },
    websocket: {
      maxPayloadLength: 96 * 1024,
      perMessageDeflate: false,
      idleTimeout: 60,
      backpressureLimit: 1024 * 1024,
      closeOnBackpressureLimit: true,
      open(ws: Socket) {
        if (ws.data.kind === "viewer") {
          hub.register(ws, ws.data.viewer);
          return;
        }
        devices.hello(ws);
        setTimeout(() => {
          if (ws.readyState === 1 && !devices.ready(ws)) ws.close(4003, "authentication timeout");
        }, 5000).unref();
      },
      async message(ws: Socket, message) {
        if (typeof message !== "string") {
          ws.close(1003, "text only");
          return;
        }
        const data = ws.data;
        if (Date.now() - data.window >= 1000) {
          data.window = Date.now();
          data.frames = 0;
        }
        if (++data.frames > 40) {
          ws.close(1008, "rate limit");
          return;
        }
        try {
          if (data.kind === "viewer") await hub.receive(ws, message);
          else await devices.receive(ws, message);
        } catch {
          ws.close(4003, "invalid connection or message");
        }
      },
      close(ws: Socket) {
        if (ws.data.kind === "viewer") hub.leave(ws);
        else devices.leave(ws);
      },
    },
  });
  const timer = setInterval(() => {
    devices.expire();
    void hub.refresh();
  }, 20000);
  let closing = false;
  async function close() {
    if (closing) return;
    closing = true;
    clearInterval(timer);
    await http.close();
    await server.stop(true);
  }
  return { server, close, http };
}
