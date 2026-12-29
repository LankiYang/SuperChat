import { afterEach, beforeEach, expect, test } from "bun:test";
import { testConfig } from "@agenteschat/config";
import { schema as t } from "@agenteschat/db";
import { createFakeProvider } from "@agenteschat/providers/testing";
import { toolFor } from "../src/superchat/accounts";
import { bailian, modelChange } from "../src/superchat/bailian";
import { requireValue, uuid } from "../src/superchat/core";
import { viewFile } from "../src/superchat/documents";
import { createHTTP } from "../src/superchat/http";
import { history, send } from "../src/superchat/messages";
import { officialModel } from "../src/superchat/models";
import { newRoom, workspace } from "../src/superchat/rooms";
import { workflow } from "../src/superchat/workflow";
import { type Fixture, fixture, origin } from "./superchat-fixture";
import { modelFixture } from "./superchat-model-fixture";

let f: Fixture;
let api: ReturnType<typeof bailian>, fake: ReturnType<typeof modelFixture>;
const model = "deepseek-v4.1-flash-1017";
const apiKey = `sk-${uuid()}`;
const another = `sk-${uuid()}`;
const signal = new AbortController().signal;
beforeEach(async () => {
  f = await fixture();
  fake = modelFixture();
  api = bailian(f.db, f.config, fake.network);
});
afterEach(() => f.close());
async function current() {
  return requireValue((await api.state(f.editor)).modelRevision);
}
async function connect(key?: string, name = model) {
  return api.change(f.editor, { action: "connect", model: name, apiKey: key, revision: await current() }, signal);
}
test("only a workspace administrator can bind a key and neither state nor response returns the key", async () => {
  const http = createHTTP({
    handle: { db: f.db, client: null },
    config: f.config,
    root: "",
    source: "",
    modelNetwork: fake.network,
  });
  const change = { revision: await current(), apiKey, model, action: "connect" };
  const req = (path: string, body?: unknown, cookie = "") =>
    http.app.request(`${origin}/api/${path}`, {
      method: body ? "POST" : "GET",
      headers: { cookie, origin, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  async function cookie(login: string) {
    const res = await req("login", { login, password: f.password });
    return res.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");
  }
  try {
    const owner = await cookie("chen"),
      member = await cookie("li");
    expect((await req("admin/model", change)).status).toBe(401);
    expect((await req("admin/model", change, member)).status).toBe(403);
    expect((await req("admin/model", { ...change, model: apiKey }, owner)).status).toBe(400);
    expect((await req("admin/model", { ...change, baseURL: "https://example.com/" }, owner)).status).toBe(400);
    expect(fake.calls).toEqual([]);
    const result = await req("admin/model", change, owner);
    const response = await result.text();
    expect(result.status).toBe(200);
    expect(response).not.toContain(apiKey);
    expect(JSON.parse(response)).toMatchObject({ model, modelSource: "bailian", inputTokens: 53, outputTokens: 21 });
    for (const token of [owner, member]) {
      const data = await (await req("state", undefined, token)).text();
      expect(data).not.toContain(apiKey);
      expect(JSON.parse(data)).toMatchObject({ model, modelSource: "bailian" });
      expect("modelRevision" in JSON.parse(data)).toBe(token === owner);
    }
    expect(JSON.stringify(await f.db.select().from(t.providerCredentials))).not.toContain(apiKey);
    expect(JSON.stringify(await f.db.select().from(t.auditLog))).not.toContain(apiKey);
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]).toMatchObject({
      model,
      auth: `Bearer ${apiKey}`,
      redirect: "error",
      url: "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions",
    });
    expect(fake.calls[0]?.text).not.toContain("会员");
  } finally {
    await http.close();
  }
});
test("a saved key survives reloading, is attributed and does not repeat inference on approval", async () => {
  const { db, official, editor, mention, orgId, file } = f;
  await connect(apiKey);
  const resumed = bailian(db, f.config, fake.network);
  const online = () => true;
  const channelId = await db.transaction((tx) =>
    newRoom(tx, editor, { members: [mention.userId, f.observer.userId], name: "产品" }),
  );
  const engine = workflow(db, { online, selectOfficial: resumed.select });
  const text = "@超信助手 《会员系统需求》充值返利提至十六个百分点，评论 @李四 请确认排期";
  const request = await send(db, editor, { channelId, text, clientId: uuid() }, online);
  const pending = await engine.start(editor, requireValue(request.requestId));
  expect(pending.status).toBe("pending");
  expect((await viewFile(db, editor, file)).comments.length).toBe(0);
  expect(fake.calls.at(-1)?.auth).toBe(`Bearer ${apiKey}`);
  expect(fake.calls.at(-1)?.text).toContain("充值返利为 10%");
  const done = await engine.decide(editor, pending.id, { op: "approve", revision: pending.revision });
  expect(done.status).toBe("done");
  const doc = await viewFile(db, mention, file);
  expect(doc.lines.map((l) => l.text)).toEqual(["充值返利为 16%。", "邀请返利为 10%。"]);
  expect(doc.comments).toHaveLength(1);
  expect(done.plan.usage).toEqual({ model: `阿里云百炼 / ${model}`, input: 159, output: 63, cached: 36 });
  const ownerView = JSON.stringify(await history(db, editor, channelId));
  const colleagueView = JSON.stringify(await history(db, mention, channelId));
  expect(ownerView).toContain(model);
  expect(ownerView).not.toContain(apiKey);
  expect(colleagueView).not.toContain(model);
  expect((await workspace(db, mention, online)).inbox).toHaveLength(1);
  expect(fake.calls).toHaveLength(4);
  const usage = await db.select().from(t.usageRecords);
  expect(usage).toHaveLength(4);
  expect(usage.find((row) => row.kind === "agent")).toMatchObject({
    agentId: official,
    orgId,
    personId: editor.userId,
    inputTokens: 41,
    cacheReadTokens: 12,
    outputTokens: 21,
    provider: "custom",
  });
});
test("a refused or unusable replacement preserves the old connection, and stale updates cannot change it", async () => {
  const first = await current();
  await connect(apiKey);
  const latest = await current();
  await expect(api.change(f.editor, { action: "disconnect", revision: first }, signal)).rejects.toMatchObject({
    status: 409,
  });
  await expect(connect(another, "refused-model")).rejects.toMatchObject({ status: 400 });
  fake.invalid(true);
  await expect(connect(another)).rejects.toMatchObject({ status: 400 });
  expect(await current()).toBe(latest);
  fake.invalid(false);
  const rotated = await connect(undefined, "new-model");
  expect(rotated.model).toBe("new-model");
  expect(fake.calls.at(-1)?.auth).toBe(`Bearer ${apiKey}`);
  expect(await f.db.select().from(t.providerCredentials)).toHaveLength(1);
  await connect(another);
  expect(await f.db.select().from(t.providerCredentials)).toHaveLength(1);
  await api.change(f.editor, { action: "disconnect", revision: await current() }, signal);
  expect((await api.state(f.editor)).model).toBeNull();
  expect(await f.db.select().from(t.providerCredentials)).toHaveLength(0);
  expect(await api.select(f.editor, (await toolFor(f.db, f.editor, f.official)).item)).toBeUndefined();
});
test("a gateway failure does not run local rules, substitute a personal tool or deliver an unapproved change", async () => {
  await connect(apiKey);
  const { db, editor, mention, file } = f;
  const channelId = await db.transaction((tx) =>
    newRoom(tx, editor, { members: [mention.userId, f.observer.userId], name: "项目" }),
  );
  const online = () => true;
  const msg = await send(
    db,
    editor,
    {
      clientId: uuid(),
      channelId,
      text: "@超信助手 把《会员系统需求》里充值返利从 10% 改成 16%，评论 @李四 请确认排期",
    },
    online,
  );
  fake.refuse(true);
  const r = await workflow(db, { online, selectOfficial: api.select }).start(editor, requireValue(msg.requestId));
  expect(r.problem).toContain("模型服务");
  expect(JSON.stringify(r)).not.toContain(apiKey);
  expect((await viewFile(db, editor, file)).comments.length).toBe(0);
  expect((await workspace(db, mention, online)).inbox).toHaveLength(0);
  expect(fake.calls).toHaveLength(2);
  expect(
    modelChange.safeParse({ action: "connect", model, revision: await current(), apiKey: `sk-sp-${uuid()}` }).success,
  ).toBeFalse();
});

test("an explicit platform model overrides the enterprise provider without reusing its key", async () => {
  const { db, editor, official } = f;
  await connect(apiKey);
  const { item } = await toolFor(db, editor, official);
  const platformKey = uuid(),
    config = testConfig({ PLATFORM_ANTHROPIC_API_KEY: platformKey });
  const platform = createFakeProvider(() => ({ chunks: [JSON.stringify({ needle: "10%", replacement: "11%" })] }));
  const propose = officialModel(db, config, config.AGENT_DEFAULT_MODEL, { anthropic: platform });
  const prompt = { instruction: "把 10% 改成 11%", title: "文档", paragraphs: ["充值返利为 10%。"] };
  expect(await propose(editor, item, prompt, signal)).toMatchObject({ needle: "10%", replacement: "11%" });
  expect(platform.calls[0]?.apiKey).toBe(platformKey);
  expect(fake.calls).toHaveLength(1);
  expect((await api.state(editor)).model).toBe(model);
});

test("a cancelled or duplicate activation cannot trigger more than one billable probe", async () => {
  const revision = await current();
  const input = { action: "connect" as const, revision, model, apiKey };
  await expect(api.change(f.editor, input, AbortSignal.abort())).rejects.toMatchObject({ status: 503 });
  expect(fake.calls).toHaveLength(0);
  const first = api.change(f.editor, input, signal);
  await expect(api.change(f.editor, input, signal)).rejects.toMatchObject({ status: 409 });
  await first;
  expect(fake.calls).toHaveLength(1);
  expect(await f.db.select().from(t.providerCredentials)).toHaveLength(1);
});
