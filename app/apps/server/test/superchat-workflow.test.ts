import { afterEach, beforeEach, expect, test } from "bun:test";
import { addEmployee, configureTool } from "../src/superchat/accounts";
import { addComment } from "../src/superchat/comments";
import { type Actor, type RequestRow, requireValue, uuid } from "../src/superchat/core";
import { createFile, editFile, share, viewFile } from "../src/superchat/documents";
import { history, send } from "../src/superchat/messages";
import { localIntent } from "../src/superchat/planner";
import { newRoom, workspace } from "../src/superchat/rooms";
import { find } from "../src/superchat/tickets";
import { workflow } from "../src/superchat/workflow";
import { type Fixture, fixture } from "./superchat-fixture";

let f: Fixture;
let room: string;
const online = () => true;
const sample = "@超信助手 把《会员系统需求》里充值返利从 10% 改成 15%，在这句话上评论，@李四 请他确认对开发的影响。";
beforeEach(async () => {
  f = await fixture();
  room = await f.db.transaction((tx) =>
    newRoom(tx, f.editor, { members: [f.mention.userId, f.observer.userId], name: "产品研发群" }),
  );
});
afterEach(() => f?.close());
function run() {
  return workflow(f.db, { online, onError: (e) => console.error(e) });
}
async function issue(engine = run(), text = sample, person = f.editor, where = room) {
  const msg = await send(f.db, person, { channelId: where, text, clientId: uuid() }, online);
  return engine.start(person, requireValue(msg.requestId));
}
async function counts() {
  const { db, mention, file } = f;
  const doc = await viewFile(db, mention, file);
  const { inbox } = await workspace(db, mention, online);
  return [doc.changes.length, doc.comments.length, inbox.length];
}
async function approve(r: RequestRow, person: Actor = f.editor) {
  return run().decide(person, r.id, { op: "approve", revision: r.revision });
}
test("01 automatic execution changes only the intended rate, persists a single anchored mention and accepts a reply", async () => {
  const { db, editor, mention, official, file } = f;
  await configureTool(db, editor, official, { mode: "auto", identity: "both" });
  const row = await issue();
  expect(row.status).toBe("done");
  expect(await counts()).toEqual([1, 1, 1]);
  const doc = await viewFile(db, mention, file);
  expect(doc.lines.map((l) => l.text)).toEqual(["充值返利为 15%。", "邀请返利为 10%。"]);
  const comment = requireValue(doc.comments[0]);
  expect(comment).toMatchObject({
    position: { text: "15%", offset: 6, block: "charge" },
    body: "@李四 请确认对开发的影响",
    userId: editor.userId,
    agentId: official,
    requestId: row.id,
    identity: "both",
  });
  expect((await workspace(db, mention, online)).inbox[0]).toMatchObject({ thread: comment.id, file, kind: "mention" });
  await addComment(db, mention, file, { parentId: comment.id, body: "需要同步调整计算逻辑" });
  const fresh = await viewFile(db, editor, file);
  expect(fresh.comments[1]?.parentId).toBe(comment.id);
  expect(fresh.changes[0]).toMatchObject({ version: 2, requestId: row.id, agentId: official, userId: editor.userId });
});
test("02 re-entry and simultaneous approvals across two clients keep exactly one write, comment and inbox record", async () => {
  const { db, orgId, editor } = f;
  const r = await issue();
  expect(r.status).toBe("pending");
  expect(await counts()).toEqual([0, 0, 0]);
  const live = (await history(db, editor, room)).messages[0]?.request;
  expect(live).toMatchObject({ id: r.id, status: "pending", plan: { line: "充值返利为 10%。", replacement: "15%" } });
  await Promise.all([approve(r), approve(r)]);
  await approve(r);
  expect((await find(db, orgId, r.id)).status).toBe("done");
  expect(await counts()).toEqual([1, 1, 1]);
});
test("03 declined changes stay declined on stale approval", async () => {
  const r = await issue();
  expect((await run().decide(f.editor, r.id, { op: "decline", revision: r.revision })).status).toBe("declined");
  await expect(approve(r)).rejects.toMatchObject({ status: 409 });
  expect(await counts()).toEqual([0, 0, 0]);
});
test("04 clarifies file, repeated block and colleague sequentially, then still waits for a decision", async () => {
  const { db, orgId, file, editor, mention, observer } = f;
  await db.transaction(async (tx) => {
    await createFile(tx, editor, { space: "第二份", title: "会员系统需求", lines: ["不同文档"] });
    await createFile(tx, observer, { space: "保密", title: "会员系统需求", lines: ["隐私"] });
    await addEmployee(tx, orgId, { name: "李四", password: uuid(), title: "设计", login: "li2" });
  });
  await editFile(db, editor, file, { op: "insert", text: "充值返利为 10%。" });
  const choose = (r: RequestRow, id: string) =>
    run().decide(editor, r.id, { op: "choose", choice: id, revision: r.revision });
  const pick = await issue();
  expect(pick.status).toBe("which");
  expect(pick.plan.choices).toHaveLength(2);
  await expect(choose(pick, uuid())).rejects.toMatchObject({ status: 409 });
  const block = await choose(pick, file);
  expect(block.status).toBe("block");
  expect(block.plan.choices).toHaveLength(2);
  const who = await choose(block, requireValue(block.plan.choices?.[0]).id);
  expect(who.status).toBe("person");
  expect(who.plan.choices).toHaveLength(2);
  const pending = await choose(who, mention.userId);
  expect(pending.status).toBe("pending");
  expect(await counts()).toEqual([1, 0, 0]);
  expect((await approve(pending)).status).toBe("done");
  expect((await viewFile(db, mention, file)).lines[2]?.text).toBe("充值返利为 10%。");
});
test("05 edits to other blocks survive, stale text in the selected block cannot be overwritten", async () => {
  const { db, editor, file, observer } = f;
  await db.transaction((tx) => share(tx, editor, file, { userId: observer.userId, role: "edit" }));
  const stale = await issue();
  await editFile(db, observer, file, {
    op: "edit",
    id: "charge",
    expected: "充值返利为 10%。",
    text: "充值返利为 12%。",
  });
  expect((await approve(stale)).status).toBe("conflict");
  expect(await counts()).toEqual([1, 0, 0]);
  const fresh = await issue(run(), sample.replace("10%", "12%"));
  await editFile(db, observer, file, {
    op: "edit",
    id: "invite",
    expected: "邀请返利为 10%。",
    text: "邀请返利为 8%。",
  });
  expect((await approve(fresh)).status).toBe("done");
  expect((await viewFile(db, editor, file)).lines.map((l) => l.text)).toEqual(["充值返利为 15%。", "邀请返利为 8%。"]);
});
test("06 rechecks editor, recipient and tool permissions just before committing", async () => {
  const { db, editor, file, observer, official, mention } = f;
  await db.transaction((tx) => share(tx, editor, file, { userId: observer.userId, role: "edit" }));
  const revoke = await issue(run(), sample, observer);
  await db.transaction((tx) => share(tx, editor, file, { userId: observer.userId, role: "read" }));
  expect((await approve(revoke, observer)).status).toBe("blocked");
  const restrict = await issue();
  await configureTool(db, editor, official, { readOnly: true });
  expect((await approve(restrict)).status).toBe("blocked");
  await configureTool(db, editor, official, { readOnly: false });
  const target = await issue();
  await db.transaction((tx) => share(tx, editor, file, { userId: mention.userId, role: "none" }));
  expect((await approve(target)).status).toBe("blocked");
  expect((await viewFile(db, editor, file)).changes).toHaveLength(0);
});
test("07 a third party cannot inspect a proposal or approve, decline or retry it, even with a guessed id", async () => {
  const { db, observer } = f;
  const pending = await issue();
  for (const op of ["approve", "decline", "retry", "stop"] as const) {
    await expect(run().decide(observer, pending.id, { op, revision: pending.revision })).rejects.toMatchObject({
      status: 403,
    });
  }
  const card = async () => (await history(db, observer, room)).messages[0]?.request;
  expect(await card()).not.toHaveProperty("plan");
  await approve(pending);
  expect(await card()).toMatchObject({ status: "done", restricted: true });
  for (const key of ["plan", "thread", "fileId", "version", "choices", "problem"])
    expect(await card()).not.toHaveProperty(key);
});
test("08 personal agents offline at dispatch or approval never resume on reconnect", async () => {
  const { db, editor } = f;
  const text = sample.replace("超信助手", "Codex");
  const opts = { online: () => false };
  const first = await send(db, editor, { text, clientId: uuid(), channelId: room }, opts.online);
  const engine = workflow(db, { online, propose: async (_a, _t, p) => localIntent(p.instruction, p.paragraphs) });
  expect((await engine.start(editor, requireValue(first.requestId))).status).toBe("offline");
  const waiting = await issue(engine, text);
  expect(waiting.status).toBe("pending");
  expect(
    (await workflow(db, opts).decide(editor, waiting.id, { op: "approve", revision: waiting.revision })).status,
  ).toBe("offline");
  await engine.recover();
  expect(await counts()).toEqual([0, 0, 0]);
});
test("09 missing comment, then uncertain delivery, repair only missing steps even if the alert already exists", async () => {
  const { db, editor } = f;
  const outages = new Set(["beforeComment", "afterNotify"]);
  const engine = workflow(db, {
    online,
    fault: (point) => {
      if (outages.delete(point)) throw Error("interruption");
    },
  });
  const r = await issue(engine);
  const c = await engine.decide(editor, r.id, { op: "approve", revision: r.revision });
  expect(c.status).toBe("failedComment");
  expect(await counts()).toEqual([1, 0, 0]);
  const n = await engine.decide(editor, r.id, { op: "retry", revision: c.revision });
  expect(n.status).toBe("failedNotify");
  expect(await counts()).toEqual([1, 1, 1]);
  const done = await run().decide(editor, r.id, { op: "retry", revision: n.revision });
  expect(done.status).toBe("done");
  expect(await counts()).toEqual([1, 1, 1]);
});
test("10 offline recipient can open the moved range, replaced content leaves a detached conversation", async () => {
  const { db, editor, file, mention } = f;
  const r = await issue();
  await approve(r);
  await editFile(db, editor, file, { op: "move", id: "charge", version: 2, delta: 1 });
  const received = (await workspace(db, mention, online)).inbox[0];
  const view = await viewFile(db, mention, file);
  expect(received).toMatchObject({ read: false, file, thread: requireValue(view.comments[0]).id });
  expect(view.lines[1]?.id).toBe(view.comments[0]?.position?.block);
  await editFile(db, editor, file, { op: "edit", id: "charge", expected: "充值返利为 15%。", text: "已删除" });
  expect((await viewFile(db, mention, file)).comments[0]?.position).toBeNull();
});
test("11 pending private model inference releases the database for group traffic, no private messages appear in group", async () => {
  const { db, editor, official, mention } = f;
  const dm = await db.transaction((tx) => newRoom(tx, editor, { assistantId: official }));
  const gate = Promise.withResolvers<unknown>(),
    entered = Promise.withResolvers<void>();
  const engine = workflow(db, {
    online,
    useModel: true,
    propose: async () => {
      entered.resolve();
      return gate.promise;
    },
  });
  const task = issue(engine, sample, editor, dm);
  await entered.promise;
  const post = await send(db, mention, { channelId: room, text: "群里继续讨论", clientId: uuid() }, online);
  expect(post.messageId).toBeTruthy();
  const historyNow = await history(db, editor, room);
  expect(historyNow.messages).toHaveLength(1);
  expect(historyNow.messages[0]?.body).toBe("群里继续讨论");
  gate.resolve(localIntent(sample, []));
  expect((await task).status).toBe("pending");
  await expect(history(db, mention, dm)).rejects.toMatchObject({ status: 404 });
});
test("12 Codex and Claude Code accept scoped proposals only, and versions, comments and request ids agree", async () => {
  const { db, editor, mention, file } = f;
  const kinds: string[] = [];
  const engine = workflow(db, {
    online,
    propose: async (a, t, p) => {
      expect(a.userId).toBe(editor.userId);
      expect(t.owner).toBe(editor.userId);
      kinds.push(t.kind);
      return localIntent(p.instruction, p.paragraphs);
    },
  });
  for (const text of [
    sample.replace("超信助手", "Codex"),
    sample.replace("超信助手", "Claude Code").replace("10%", "15%").replace("15%，", "18%，"),
  ]) {
    const x = await issue(engine, text);
    expect(x.status).toBe("pending");
    expect((await engine.decide(editor, x.id, { op: "approve", revision: x.revision })).status).toBe("done");
  }
  expect(kinds).toEqual(["codex", "claude"]);
  const result = await viewFile(db, mention, file);
  expect(result.lines[0]?.text).toBe("充值返利为 18%。");
  expect(result.comments.map((n) => n.requestId)).toEqual(result.changes.reverse().map((c) => c.requestId));
  expect(result.comments[0]?.position).toBeNull();
  expect(result.comments[1]?.position?.text).toBe("18%");
  expect(await counts()).toEqual([2, 2, 2]);
});

test("the employee can narrow one assistant's readable documents and remove access before approval", async () => {
  const { db, editor, observer, file, official } = f;
  const other = await db.transaction((tx) =>
    createFile(tx, editor, { title: "内部评估", space: "设计", lines: ["仅本人可读"] }),
  );
  await expect(configureTool(db, observer, official, { documentIds: [file] })).rejects.toMatchObject({ status: 403 });
  await configureTool(db, editor, official, { documentIds: [other] });
  const calls: string[] = [];
  const engine = workflow(db, {
    online,
    useModel: true,
    propose: async (_who, _tool, prompt) => {
      calls.push(prompt.title);
      return localIntent(sample, prompt.paragraphs);
    },
  });
  expect((await issue(engine)).status).toBe("blocked");
  const attached = await send(db, editor, { text: sample, clientId: uuid(), channelId: room, fileId: file }, online);
  expect((await engine.start(editor, requireValue(attached.requestId))).status).toBe("blocked");
  const choose = await issue(engine, sample.replace("《会员系统需求》", ""));
  expect(choose.plan.choices?.map((x) => x.id)).toEqual([other]);
  expect(calls).toEqual([]);
  await configureTool(db, editor, official, { documentIds: [file] });
  const granted = await issue(engine);
  expect(granted.status).toBe("pending");
  expect(calls).toEqual(["会员系统需求"]);
  await configureTool(db, editor, official, { documentIds: [] });
  expect((await approve(granted)).status).toBe("blocked");
  expect(await counts()).toEqual([0, 0, 0]);
  await configureTool(db, editor, official, { documentIds: null });
  expect((await issue()).status).toBe("pending");
});
