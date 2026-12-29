import { createHash, randomBytes } from "node:crypto";
import { and, type Database, eq, gt, schema as t } from "@agenteschat/db";
import { z } from "zod";
import { toolFor } from "./accounts";
import { type Actor, actorFor, audit, Problem, type Publish, requireValue, type Tool, uuid } from "./core";
import { offlineMessage } from "./messages";
import { jsonProposal, type Propose, plannerPrompt } from "./planner";

export interface Link {
  send(text: string): unknown;
  close(code?: number, reason?: string): unknown;
}
export const exchangeInput = z
  .object({
    code: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9_-]{32}$/),
    kind: z.enum(["codex", "claude"]),
    device: z.string().trim().min(1).max(64),
  })
  .strict();
const packet = z.discriminatedUnion("type", [
  z.object({ type: z.literal("hello"), token: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }),
  z.object({ type: z.literal("ping") }),
  z.object({ type: z.literal("result"), id: z.uuid(), text: z.string().max(24000) }),
  z.object({ type: z.literal("error"), id: z.uuid(), reason: z.enum(["failed", "busy", "timeout", "format"]) }),
]);
type Connection = { ws: Link; tool: Tool; last: number };
type Waiter = { link: Connection; finish: (err: Error | null, value?: unknown) => void };
const digest = (secret: string) => createHash("sha256").update(secret).digest("hex");
const unavailable = () => new Problem(503, offlineMessage, "offline");
export function bridge(db: Database, publish: Publish) {
  const byId = new Map<string, Connection>(),
    bySocket = new Map<Link, Connection>();
  const opening = new Set<Link>();
  const pending = new Map<string, Waiter>();
  const changed = (tool: Tool) => {
    if (tool.owner) publish({ scope: "tools", orgId: tool.orgId, users: [tool.owner] });
  };
  function online(tool: Tool) {
    if (tool.kind === "official") return true;
    const link = byId.get(tool.agentId);
    return !!link && !!tool.deviceHash && link.tool.deviceHash === tool.deviceHash && Date.now() - link.last < 35000;
  }
  function leave(ws: Link) {
    opening.delete(ws);
    const link = bySocket.get(ws);
    if (!link) return;
    bySocket.delete(ws);
    if (byId.get(link.tool.agentId) === link) byId.delete(link.tool.agentId);
    for (const job of pending.values()) if (job.link === link) job.finish(unavailable());
    changed(link.tool);
  }
  function disconnect(id: string) {
    const link = byId.get(id);
    if (link) {
      leave(link.ws);
      link.ws.close(4001, "disconnected");
    }
  }
  function revokePerson(orgId: string, userId: string) {
    for (const [id, l] of byId) if (l.tool.orgId === orgId && l.tool.owner === userId) disconnect(id);
  }
  function hello(ws: Link) {
    opening.add(ws);
  }
  async function receive(ws: Link, payload: string) {
    const msg = packet.parse(JSON.parse(payload));
    if (msg.type === "hello") {
      if (!opening.has(ws) || bySocket.has(ws)) throw unavailable();
      const [tool] = await db
        .select()
        .from(t.scAssistants)
        .where(eq(t.scAssistants.deviceHash, digest(msg.token)));
      if (!tool?.owner || tool.kind === "official") throw unavailable();
      await actorFor(db, tool.owner, tool.orgId);
      if (!opening.delete(ws)) throw unavailable();
      disconnect(tool.agentId);
      const entry = { ws, tool, last: Date.now() };
      bySocket.set(ws, entry);
      byId.set(tool.agentId, entry);
      ws.send(JSON.stringify({ type: "ready", kind: tool.kind }));
      changed(tool);
      return;
    }
    const link = bySocket.get(ws);
    if (!link) throw unavailable();
    link.last = Date.now();
    if (msg.type === "ping") {
      ws.send('{"type":"pong"}');
      return;
    }
    const job = pending.get(msg.id);
    if (!job || job.link !== link) return;
    if (msg.type === "error") {
      const messages = {
        failed: "本机助手调用失败，请检查 CLI 版本、登录和额度。",
        busy: "本机助手正在处理其他指令，请稍后重发。",
        timeout: "本机助手超时，请重发。",
        format: "本机助手没有返回有效的修改建议。",
      };
      job.finish(new Problem(503, messages[msg.reason]));
    } else {
      try {
        job.finish(null, jsonProposal(msg.text));
      } catch (e) {
        job.finish(e as Error);
      }
    }
  }
  async function pair(a: Actor, id: string) {
    const code = randomBytes(24).toString("base64url");
    const pairUntil = new Date(Date.now() + 300000);
    await db.transaction(async (tx) => {
      const { item } = await toolFor(tx, a, id);
      if (!item.owner) throw new Problem(403, "平台助手无需配对");
      await tx
        .update(t.scAssistants)
        .set({ pairHash: digest(code), pairUntil })
        .where(
          and(eq(t.scAssistants.orgId, a.orgId), eq(t.scAssistants.agentId, id), eq(t.scAssistants.owner, a.userId)),
        );
      await audit(tx, a, "device.begin", "agent", id);
    });
    return { code, expires: pairUntil };
  }
  async function exchange(input: z.infer<typeof exchangeInput>) {
    const token = randomBytes(32).toString("base64url");
    const tool = await db.transaction(async (tx) => {
      const [row] = await tx
        .update(t.scAssistants)
        .set({
          deviceHash: digest(token),
          deviceName: input.device,
          pairedAt: new Date(),
          pairHash: null,
          pairUntil: null,
        })
        .where(
          and(
            eq(t.scAssistants.pairHash, digest(input.code)),
            eq(t.scAssistants.kind, input.kind),
            gt(t.scAssistants.pairUntil, new Date()),
          ),
        )
        .returning();
      if (!row?.owner) throw new Problem(401, "配对码无效、已使用或已过期");
      const a = await actorFor(tx, row.owner, row.orgId);
      if (a.mustChange) throw new Problem(403, "请先修改初始密码");
      await audit(tx, a, "device.paired", "agent", row.agentId);
      return row;
    });
    disconnect(tool.agentId);
    changed(tool);
    return { token, kind: tool.kind };
  }
  async function unpair(a: Actor, id: string) {
    await db.transaction(async (tx) => {
      const [row] = await tx
        .update(t.scAssistants)
        .set({ deviceHash: null, deviceName: null, pairedAt: null, pairHash: null, pairUntil: null })
        .where(
          and(eq(t.scAssistants.orgId, a.orgId), eq(t.scAssistants.owner, a.userId), eq(t.scAssistants.agentId, id)),
        )
        .returning({ id: t.scAssistants.agentId });
      requireValue(row, "不能断开其他人的助手", 403);
      await audit(tx, a, "device.remove", "agent", id);
    });
    disconnect(id);
    publish({ scope: "tools", orgId: a.orgId, users: [a.userId] });
  }
  const enqueue = async (
    a: Actor,
    tool: Tool,
    prompt: unknown,
    signal: AbortSignal,
    instruction: string,
  ): Promise<unknown> => {
    if (tool.owner !== a.userId || a.orgId !== tool.orgId || signal.aborted || !online(tool)) throw unavailable();
    const link = requireValue(byId.get(tool.agentId), "设备已断开", 503);
    if ([...pending.values()].some((j) => j.link === link))
      throw new Problem(409, "本机助手正在处理其他指令，请稍后重发");
    const id = uuid();
    return new Promise((resolve, reject) => {
      function abort() {
        try {
          link.ws.send(JSON.stringify({ type: "cancel", id }));
        } finally {
          finish(new Problem(503, "本次调用已停止或超时"));
        }
      }
      function finish(err: Error | null, value?: unknown) {
        pending.delete(id);
        signal.removeEventListener("abort", abort);
        if (err) reject(err);
        else resolve(value);
      }
      pending.set(id, { link, finish });
      signal.addEventListener("abort", abort, { once: true });
      try {
        const packet = JSON.stringify({ type: "plan", id, instruction, input: prompt });
        if (packet.length > 65000) return finish(new Problem(413, "本机助手上下文过长，请缩小文档范围"));
        link.ws.send(packet);
      } catch {
        finish(unavailable());
      }
    });
  };
  const propose: Propose = (a, tool, prompt, signal) => enqueue(a, tool, prompt, signal, plannerPrompt);
  propose.turn = async (a, tool, { system, tools, messages, signal }) => {
    const rule =
      system +
      '\n你不能直接访问任何本机工具。根据 messages 和 tools 只返回一个 JSON 决策，由超信服务端校验。请求服务器执行一步时返回 {"tool":"工具名","input":{...}}。聊天或只读回答返回 {"answer":"正文"}。不要附加解释或代码围栏。';
    const raw = await enqueue(a, tool, { messages, tools }, signal, rule);
    const data = z
      .union([
        z.strictObject({ tool: z.string(), input: z.record(z.string(), z.unknown()) }),
        z.strictObject({ answer: z.string() }),
      ])
      .safeParse(raw);
    if (!data.success) throw new Problem(400, "本机助手返回了无效决策，本次未写入", "nothing");
    const result = data.data;
    return {
      content:
        "answer" in result
          ? [{ type: "text", text: result.answer }]
          : [{ type: "tool_use", id: uuid(), name: result.tool, input: result.input }],
    };
  };
  function expire() {
    for (const [id, link] of byId) if (Date.now() - link.last >= 35000) disconnect(id);
  }
  function close() {
    for (const id of byId.keys()) disconnect(id);
  }
  return {
    online,
    pair,
    exchange,
    unpair,
    revokePerson,
    hello,
    receive,
    leave,
    expire,
    close,
    propose,
    ready: (ws: Link) => bySocket.has(ws),
  };
}
export type Bridge = ReturnType<typeof bridge>;
