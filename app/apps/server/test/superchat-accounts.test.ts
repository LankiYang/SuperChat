import { afterAll, beforeAll, expect, test } from "bun:test";
import { configureTool, resetPassword, sessionsFor, setEmployee, toolFor } from "../src/superchat/accounts";
import { addComment, markNotification, notifications, resolveThread } from "../src/superchat/comments";
import { requireValue, uuid } from "../src/superchat/core";
import { editFile, filesFor, share, viewFile } from "../src/superchat/documents";
import { type Fixture, fixture } from "./superchat-fixture";

let f: Fixture;
beforeAll(async () => {
  f = await fixture();
});
afterAll(() => f?.close());
test("individual logins, logout, password rotation and disabling employees invalidate active sessions", async () => {
  const { db, config, password, editor, observer } = f;
  const auth = sessionsFor({ db, client: null }, config);
  async function login(name: string, secret: string) {
    const { cookies } = await auth.login(name, secret, new Headers());
    const h = new Headers({ cookie: cookies.map((x) => x.split(";")[0]).join("; ") });
    const { me, sessionId } = await auth.get(h);
    return { me, h, sessionId };
  }
  await expect(login("chen", uuid())).rejects.toMatchObject({ status: 401 });
  const first = await login("chen", password);
  expect(first.me.userId).toBe(editor.userId);
  const second = await login("chen", password),
    newPassword = uuid();
  await resetPassword(db, first.me, first.sessionId, password, newPassword);
  await expect(auth.get(second.h)).rejects.toMatchObject({ status: 401 });
  expect((await auth.get(first.h)).me.name).toBe("陈明");
  await auth.logout(first.h);
  await expect(auth.get(first.h)).rejects.toMatchObject({ status: 401 });
  await expect(login("chen", password)).rejects.toMatchObject({ status: 401 });
  expect((await login("chen", newPassword)).me.admin).toBeTrue();
  const member = await login("zhou", password);
  await expect(setEmployee(db, observer, editor.userId, false)).rejects.toMatchObject({ status: 403 });
  await setEmployee(db, editor, observer.userId, false);
  await expect(auth.get(member.h)).rejects.toMatchObject({ status: 401 });
  await setEmployee(db, editor, observer.userId, true);
  await expect(auth.get(member.h)).rejects.toMatchObject({ status: 401 });
});
test("private assistants cannot be inspected or configured by peers and shared preferences stay personal", async () => {
  const { db, editor, mention, official, mine } = f;
  const tool = requireValue(mine[0]).agentId;
  await expect(toolFor(db, mention, tool)).rejects.toMatchObject({ status: 403 });
  await expect(configureTool(db, mention, tool, { mode: "auto" })).rejects.toMatchObject({ status: 403 });
  await configureTool(db, editor, official, { mode: "auto" });
  expect((await toolFor(db, mention, official)).settings.mode).toBe("ask");
  expect((await toolFor(db, editor, official)).settings.mode).toBe("auto");
});
test("Yjs ranges survive paragraph moves and prefix edits, never jump to a different match, and revocation hides old alerts", async () => {
  const { db, editor, mention, observer, file } = f;
  const post = {
    body: "请确认",
    recipientId: mention.userId,
    range: { block: "charge", offset: 6, text: "10%", expected: "充值返利为 10%。" },
  };
  const notify = async () => notifications(db, mention, await filesFor(db, mention), []);
  expect(await filesFor(db, observer)).toHaveLength(0);
  await expect(viewFile(db, observer, file)).rejects.toMatchObject({ status: 403 });
  await expect(addComment(db, editor, file, { ...post, recipientId: observer.userId })).rejects.toMatchObject({
    status: 403,
  });
  const { id } = await addComment(db, editor, file, post);
  expect((await notify())[0]).toMatchObject({ file, kind: "mention", read: false, body: "请确认", thread: id });
  await expect(markNotification(db, editor, id)).rejects.toMatchObject({ status: 404 });
  await markNotification(db, mention, id);
  expect((await notify())[0]?.read).toBeTrue();
  const move = { op: "move" as const, id: "charge", version: 1, delta: 1 as const };
  await expect(editFile(db, mention, file, move)).rejects.toMatchObject({ status: 403 });
  await editFile(db, editor, file, move);
  const text = `📌 ${post.range.expected}`;
  const edit = { op: "edit" as const, id: "charge", text, expected: post.range.expected };
  await editFile(db, editor, file, edit);
  await expect(editFile(db, editor, file, edit)).rejects.toMatchObject({ status: 409 });
  const doc = await viewFile(db, mention, file);
  expect(doc.lines[1]).toEqual({ id: "charge", text });
  expect(doc.comments[0]?.position).toEqual({ block: "charge", offset: 9, text: "10%" });
  await addComment(db, mention, file, { parentId: id, body: "已核对" });
  expect((await notifications(db, editor, await filesFor(db, editor), []))[0]).toMatchObject({
    kind: "reply",
    thread: id,
    body: "已核对",
  });
  await resolveThread(db, mention, file, id, true);
  await expect(addComment(db, mention, file, { parentId: id, body: "继续" })).rejects.toMatchObject({ status: 409 });
  await resolveThread(db, editor, file, id, false);
  await editFile(db, editor, file, { op: "delete", id: "charge", expected: text });
  const after = await viewFile(db, mention, file);
  expect(after.comments[0]?.position).toBeNull();
  expect(after.comments[0]?.quote).toBe("10%");
  expect(after.lines[0]?.text).toContain("10%");
  await db.transaction((tx) => share(tx, editor, file, { userId: mention.userId, role: "none" }));
  await expect(viewFile(db, mention, file)).rejects.toMatchObject({ status: 403 });
  const hidden = (await notify())[0];
  expect(hidden?.kind).toBe("denied");
  expect(hidden).not.toHaveProperty("body");
  expect(hidden).not.toHaveProperty("title");
});
