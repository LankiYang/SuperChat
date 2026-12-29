import { afterAll, beforeAll, expect, test } from "bun:test";
import { testConfig } from "@agenteschat/config";
import { eq, schema as t } from "@agenteschat/db";
import { createFakeProvider } from "@agenteschat/providers/testing";
import { toolFor } from "../src/superchat/accounts";
import { bridge } from "../src/superchat/bridge";
import { none, requireValue, uuid } from "../src/superchat/core";
import { officialModel } from "../src/superchat/models";
import { workspace } from "../src/superchat/rooms";
import { type Fixture, fixture } from "./superchat-fixture";

let f: Fixture;
beforeAll(async () => {
  f = await fixture();
});
afterAll(() => f?.close());

function device() {
  const frames: Array<Record<string, unknown>> = [];
  let closed = false;
  return {
    frames,
    send(data: string) {
      frames.push(JSON.parse(data));
    },
    close() {
      closed = true;
    },
    isClosed: () => closed,
  };
}
const prompt = { instruction: "把“10%”改成“12%”", title: "会员系统需求", paragraphs: ["充值返利为 10%。"] };
test("one-use device claims, owner-only settings, no result spoofing and immediate revocation", async () => {
  const { db, editor, mention, mine } = f;
  const hub = bridge(db, none);
  const id = requireValue(mine.find((x) => x.kind === "codex")).agentId;
  await expect(hub.pair(mention, id)).rejects.toMatchObject({ status: 403 });
  const { code } = await hub.pair(editor, id);
  const data = { code, kind: "codex" as const, device: "测试电脑" };
  await expect(hub.exchange({ ...data, kind: "claude" })).rejects.toMatchObject({ status: 401 });
  const { token } = await hub.exchange(data);
  await expect(hub.exchange(data)).rejects.toMatchObject({ status: 401 });
  const { item } = await toolFor(db, editor, id);
  expect(item.pairHash).toBeNull();
  expect(item.deviceHash).not.toBe(token);
  const ws = device(),
    fail = device();
  hub.hello(ws);
  await hub.receive(ws, JSON.stringify({ type: "hello", token }));
  expect(hub.online(item)).toBeTrue();
  const view = JSON.stringify(await workspace(db, editor, hub.online));
  expect(view).not.toContain(token);
  expect(view).not.toContain(requireValue(item.deviceHash));
  const signal = new AbortController().signal;
  await expect(hub.propose(mention, item, prompt, signal)).rejects.toMatchObject({ status: 503 });
  const task = hub.propose(editor, item, prompt, signal);
  const frame = requireValue(ws.frames[1]);
  expect(frame).toMatchObject({ type: "plan", input: prompt });
  const answer = JSON.stringify({
    type: "result",
    id: frame.id,
    text: JSON.stringify({ needle: "10%", replacement: "12%" }),
  });
  await expect(hub.receive(fail, answer)).rejects.toMatchObject({ status: 503 });
  await hub.receive(ws, answer);
  expect(await task).toEqual({ needle: "10%", replacement: "12%" });
  const lost = hub.propose(editor, item, prompt, signal);
  const stop = lost.catch((e) => e);
  await hub.unpair(editor, id);
  expect(await stop).toMatchObject({ status: 503 });
  expect(ws.isClosed()).toBeTrue();
  expect(hub.online(item)).toBeFalse();
  hub.hello(fail);
  await expect(hub.receive(fail, JSON.stringify({ type: "hello", token }))).rejects.toMatchObject({ status: 503 });
  hub.leave(fail);
});
test("a cancelled request signals the paired device and prevents a late result from being applied", async () => {
  const { db, editor, mine } = f;
  const hub = bridge(db, none);
  const id = requireValue(mine.find((x) => x.kind === "claude")).agentId;
  const { code } = await hub.pair(editor, id);
  const { token } = await hub.exchange({ code, kind: "claude", device: "测试电脑" });
  const ws = device();
  hub.hello(ws);
  await hub.receive(ws, JSON.stringify({ type: "hello", token }));
  const ctrl = new AbortController();
  const { item } = await toolFor(db, editor, id);
  const task = hub.propose(editor, item, prompt, ctrl.signal);
  const assertion = task.catch((e) => e);
  ctrl.abort();
  expect(await assertion).toMatchObject({ status: 503 });
  expect(ws.frames.at(-1)).toEqual({ type: "cancel", id: ws.frames[1]?.id });
  await hub.receive(ws, JSON.stringify({ type: "result", id: ws.frames[1]?.id, text: "{}" }));
  expect(hub.online(item)).toBeTrue();
  hub.close();
});
test("an official model uses the upstream gateway with attribution, and only a scoped proposal", async () => {
  const { db, editor, official, orgId } = f;
  const config = testConfig({ PLATFORM_ANTHROPIC_API_KEY: uuid() });
  const response = JSON.stringify({ needle: "10%", replacement: "12%" });
  const fake = createFakeProvider(() => ({ chunks: [response], usage: { inputTokens: 63, outputTokens: 14 } }));
  const propose = officialModel(db, config, config.AGENT_DEFAULT_MODEL, { anthropic: fake });
  const { item } = await toolFor(db, editor, official);
  const result = await propose(editor, item, prompt, new AbortController().signal);
  expect(result).toEqual(JSON.parse(response));
  expect(fake.calls).toHaveLength(1);
  expect(JSON.parse(String(fake.calls[0]?.request.messages[0]?.content))).toEqual(prompt);
  const log = await db.select().from(t.usageRecords).where(eq(t.usageRecords.orgId, orgId));
  expect(log[0]).toMatchObject({ agentId: official, personId: editor.userId, inputTokens: 63, outputTokens: 14 });
});
