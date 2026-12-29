import { and, type Database, eq, gt, schema as t } from "@agenteschat/db";
import { z } from "zod";
import type { Link } from "./bridge";
import { type Actor, actorFor, type Publish } from "./core";
import { filesFor } from "./documents";
import { roomMembers } from "./rooms";

export type Viewer = { me: Actor; sessionId: string };
const presence = z
  .object({
    type: z.literal("presence"),
    file: z.uuid().nullable(),
    block: z.string().max(40).optional(),
    offset: z.number().int().min(0).max(10000).optional(),
  })
  .strict();
type Peer = Viewer & { file?: string; block?: string; offset?: number; serial: number; last: number };
function send(ws: Link, value: unknown) {
  try {
    ws.send(JSON.stringify(value));
  } catch {
    /* A lost connection re-fetches authoritative state on reconnect. */
  }
}

export function events(db: Database) {
  const sockets = new Map<Link, Peer>();
  function watching(orgId: string, file: string) {
    return [...sockets].filter(([, p]) => p.me.orgId === orgId && p.file === file);
  }
  function announce(orgId: string, id: string) {
    const active = watching(orgId, id);
    const people = Array.from(
      new Map(active.map(([, p]) => [p.me.userId, { id: p.me.userId, block: p.block, offset: p.offset }])).values(),
    );
    for (const [ws] of active) send(ws, { type: "presence", file: id, people });
  }
  function register(ws: Link, viewer: Viewer) {
    sockets.set(ws, { ...viewer, serial: 0, last: 0 });
    send(ws, { type: "ready" });
  }
  function leave(ws: Link) {
    const p = sockets.get(ws);
    sockets.delete(ws);
    if (p?.file) announce(p.me.orgId, p.file);
  }
  function terminate(ws: Link) {
    leave(ws);
    ws.close(4003, "session");
  }
  async function receive(ws: Link, payload: string) {
    const p = sockets.get(ws);
    if (!p) return;
    const raw = JSON.parse(payload);
    if (raw.type === "ping") {
      send(ws, { type: "pong" });
      return;
    }
    const msg = presence.parse(raw);
    if (Date.now() - p.last < 50 && p.file === msg.file) return;
    p.last = Date.now();
    const serial = ++p.serial,
      old = p.file;
    if (msg.file && old !== msg.file) {
      const access = await filesFor(db, p.me, { id: msg.file });
      if (!access.length || p.serial !== serial || !sockets.has(ws)) return;
    }
    p.file = msg.file ?? undefined;
    p.block = msg.block;
    p.offset = msg.offset;
    if (old && old !== p.file) announce(p.me.orgId, old);
    if (p.file) announce(p.me.orgId, p.file);
  }
  function revokeFile(orgId: string, file: string, user: string) {
    for (const p of sockets.values())
      if (p.me.orgId === orgId && p.me.userId === user) {
        p.serial++;
        if (p.file === file) {
          p.file = undefined;
          p.block = undefined;
          p.offset = undefined;
        }
      }
    announce(orgId, file);
  }
  const publish: Publish = (event) => {
    const deliver = (users?: string[]) => {
      const filter = users ? new Set(users) : null;
      for (const [ws, p] of sockets) {
        if (p.me.orgId !== event.orgId || (filter && !filter.has(p.me.userId))) continue;
        if (event.scope === "session") {
          terminate(ws);
          continue;
        }
        // The position is sent only to current viewers, after the change commits. No source text or private command goes over the socket.
        const cursor = event.file && event.file === p.file ? event.cursor : undefined;
        send(ws, { type: "invalidate", scope: event.scope, room: event.room, file: event.file, cursor });
      }
    };
    if (event.room && !event.users) {
      if (sockets.size)
        void roomMembers(db, event.orgId, event.room)
          .then(deliver)
          .catch(() => {});
    } else deliver(event.users);
  };
  function signout(sessionId: string) {
    for (const [ws, p] of sockets) if (p.sessionId === sessionId) terminate(ws);
  }
  async function refresh() {
    for (const [ws, p] of sockets) {
      try {
        const [row] = await db
          .select({ id: t.sessions.id })
          .from(t.sessions)
          .where(
            and(
              eq(t.sessions.id, p.sessionId),
              eq(t.sessions.userId, p.me.userId),
              gt(t.sessions.expiresAt, new Date()),
            ),
          );
        if (!row) {
          terminate(ws);
          continue;
        }
        p.me = await actorFor(db, p.me.userId, p.me.orgId);
        if (p.me.mustChange) terminate(ws);
      } catch {
        terminate(ws);
      }
    }
  }
  function close() {
    for (const ws of sockets.keys()) ws.close(1001, "shutdown");
    sockets.clear();
  }
  return { register, receive, leave, publish, refresh, signout, revokeFile, close };
}
