import { afterAll, beforeAll, expect, test } from "bun:test";
import { officialAccess } from "../src/superchat/accounts";
import { requireValue, uuid } from "../src/superchat/core";
import { history, send } from "../src/superchat/messages";
import { changeMode, markRead, newRoom, workspace } from "../src/superchat/rooms";
import { type Fixture, fixture } from "./superchat-fixture";

let f: Fixture;
let group: string;
const online = () => true;
beforeAll(async () => {
  f = await fixture();
  group = await f.db.transaction((tx) =>
    newRoom(tx, f.editor, { members: [f.mention.userId, f.observer.userId], name: "产品研发群" }),
  );
});
afterAll(() => f?.close());
test("group mentions are durable and idempotent, read receipts are scoped, quotes paginate, attachments respect current ACL", async () => {
  const { db, editor, mention, observer, file } = f;
  const req = { text: "周会 @李四 讨论需求", clientId: uuid(), channelId: group, fileId: file };
  const [one, two] = await Promise.all([send(db, editor, req, online), send(db, editor, req, online)]);
  expect(one.messageId).toBe(two.messageId);
  expect([one, two].filter((row) => row.duplicate)).toHaveLength(1);
  const initial = await workspace(db, mention, online);
  expect(initial.rooms[0]).toMatchObject({ name: "产品研发群", unread: 1, last: { text: req.text } });
  expect(initial.rooms[0]?.members).toContain(editor.userId);
  expect(initial.inbox).toHaveLength(1);
  expect(initial.inbox[0]).toMatchObject({ kind: "chat", messageId: one.messageId });
  expect((await history(db, observer, group)).messages[0]?.file).toBeUndefined();
  expect((await history(db, mention, group)).messages[0]?.file?.title).toBe("会员系统需求");
  await markRead(db, mention, group, one.messageId);
  expect((await workspace(db, mention, online)).rooms[0]?.unread).toBe(0);
  expect((await workspace(db, observer, online)).rooms[0]?.unread).toBe(1);
  const twoId = await send(
    db,
    mention,
    { channelId: group, clientId: uuid(), quoteId: one.messageId, text: "我来确认" },
    online,
  );
  const latest = await history(db, editor, group, { limit: 1 });
  expect(latest.more).toBeTrue();
  expect(latest.messages[0]?.quote?.body).toBe(req.text);
  expect((await history(db, editor, group, { before: twoId.messageId })).messages[0]?.id).toBe(one.messageId);
  await expect(send(db, editor, { ...req, text: "其他" }, online)).rejects.toMatchObject({ status: 409 });
});
test("private conversations are unique and inaccessible to nonmembers, even through quote metadata", async () => {
  const { db, editor, mention, observer, official } = f;
  const a = await db.transaction((tx) => newRoom(tx, editor, { members: [mention.userId] }));
  const b = await db.transaction((tx) => newRoom(tx, mention, { members: [editor.userId] }));
  expect(a).toBe(b);
  const { messageId } = await send(db, editor, { channelId: a, text: "私聊测试", clientId: uuid() }, online);
  await expect(history(db, observer, a)).rejects.toMatchObject({ status: 404 });
  await expect(
    send(db, editor, { channelId: group, text: "跨会话引用", quoteId: messageId, clientId: uuid() }, online),
  ).rejects.toMatchObject({ status: 404 });
  const direct = await db.transaction((tx) => newRoom(tx, editor, { assistantId: official }));
  const sent = await send(db, editor, { channelId: direct, text: "修改文档", clientId: uuid() }, online);
  expect(sent.start).toBeTrue();
  await expect(history(db, mention, direct)).rejects.toMatchObject({ status: 404 });
  expect(JSON.stringify(await workspace(db, observer, online))).not.toContain("私聊测试");
  expect(JSON.stringify(await workspace(db, mention, online))).not.toContain("修改文档");
});
test("group calls respect owner, administrator audience and explicit mode, no double mention or offline fallback", async () => {
  const { db, editor, mention, mine } = f;
  const id = requireValue(mine[0]).agentId;
  const job = {
    channelId: group,
    text: "把《会员系统需求》里的 10% 改成 20%，@李四 请确认",
    clientId: uuid(),
    assistantId: id,
  };
  await expect(send(db, mention, job, online)).rejects.toMatchObject({ status: 403 });
  await expect(db.transaction((tx) => newRoom(tx, mention, { assistantId: id }))).rejects.toMatchObject({
    status: 403,
  });
  const count = (await workspace(db, mention, online)).inbox.length;
  const offline = await send(db, editor, job, () => false);
  expect(offline.start).toBeFalse();
  expect((await history(db, editor, group)).messages.at(-1)?.request?.status).toBe("offline");
  expect((await workspace(db, mention, online)).inbox).toHaveLength(count);
  expect((await send(db, editor, job, online)).start).toBeFalse();
  await expect(changeMode(db, mention, group, true)).rejects.toMatchObject({ status: 403 });
  await changeMode(db, editor, group, true);
  const proactive = await send(db, editor, { text: job.text, clientId: uuid(), channelId: group }, online);
  expect(proactive.start).toBeTrue();
  expect((await history(db, editor, group)).messages.at(-1)?.request).toMatchObject({ mode: "ask", kind: "official" });
  await officialAccess(db, editor, [editor.userId]);
  await expect(
    send(db, mention, { channelId: group, text: "@超信助手 试试", clientId: uuid() }, online),
  ).rejects.toMatchObject({ status: 403 });
  expect((await workspace(db, mention, online)).tools.find((t) => t.kind === "official")?.allowed).toBeFalse();
});

test("a mail address is not a group mention and explicit handles ending in punctuation still notify", async () => {
  const { db, editor, mention } = f;
  const before = (await workspace(db, mention, online)).inbox.length;
  await send(db, editor, { channelId: group, clientId: uuid(), text: "开发环境邮箱 qa@li" }, online);
  expect((await workspace(db, mention, online)).inbox).toHaveLength(before);
  await send(db, editor, { channelId: group, clientId: uuid(), text: "请确认 @li." }, online);
  expect((await workspace(db, mention, online)).inbox).toHaveLength(before + 1);
});
