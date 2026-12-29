import { afterEach, beforeEach, expect, test } from "bun:test";
import { testConfig } from "@agenteschat/config";
import { eq, schema as t } from "@agenteschat/db";
import { createTestDatabase } from "@agenteschat/db/testing";
import { provision } from "../src/superchat/bootstrap";
import { type Actor, requireValue, uuid } from "../src/superchat/core";
import type { viewFile } from "../src/superchat/documents";
import type { workspace } from "../src/superchat/rooms";

type State = Awaited<ReturnType<typeof workspace>>;
type NativeFile = Awaited<ReturnType<typeof viewFile>>;
type Feed = { messages: Array<{ body: string; request?: { id: string; fileId?: string; revision?: number } }> };

import { createHTTP } from "../src/superchat/http";
import { origin } from "./superchat-fixture";

let db: Awaited<ReturnType<typeof createTestDatabase>>;
let http: ReturnType<typeof createHTTP>;
const failures: unknown[] = [];
beforeEach(async () => {
  db = await createTestDatabase();
  http = createHTTP({
    handle: { db: db.db, client: null },
    root: import.meta.dir,
    source: "missing.zip",
    config: testConfig({ PUBLIC_URL: origin }),
    onError: (e) => failures.push(e),
  });
});
afterEach(async () => {
  await http.close();
  await db.close();
  expect(failures).toEqual([]);
});
async function bootstrap(sample: boolean) {
  const credentials = new Map<string, string>();
  const input = { company: "内部协作", name: "陈明", login: "chen", sample };
  await provision(db.db, input, async (people) => {
    for (const p of people) credentials.set(p.login, p.password);
  });
  return credentials;
}
function browser() {
  let cookie = "";
  async function request(url: string, body?: unknown, from = origin) {
    const h = new Headers({ cookie });
    if (body) {
      h.set("content-type", "application/json");
      if (from) h.set("origin", from);
    }
    const response = await http.app.request(`${origin}/api${url}`, {
      method: body ? "POST" : "GET",
      headers: h,
      body: body ? JSON.stringify(body) : undefined,
    });
    const updates = response.headers.getSetCookie();
    if (updates.length) cookie = updates.map((c) => c.split(";")[0]).join("; ");
    return response;
  }
  async function data<T = unknown>(url: string, body?: unknown) {
    const response = await request(url, body);
    if (!response.ok) throw Error(`${url} ${response.status} ${await response.text()}`);
    return response.json() as Promise<T>;
  }
  return { request, data };
}
test("example organization starts with a real pending approval, requires cookies and rejects cross-origin writes", async () => {
  const creds = await bootstrap(true);
  const user = browser(),
    li = browser(),
    outsider = browser();
  expect((await user.request("/state")).status).toBe(401);
  const login = { login: "chen", password: creds.get("chen") };
  expect((await user.request("/login", login, "https://outside.invalid")).status).toBe(403);
  expect((await user.request("/login", login, "")).status).toBe(403);
  expect((await user.request("/signup", login)).status).toBe(401);
  expect((await user.data<{ me: Actor }>("/login", login)).me.name).toBe("陈明");
  const state = await user.data<State>("/state");
  expect(state.people).toHaveLength(7);
  expect(state.me.admin).toBeTrue();
  const room = requireValue(state.rooms[0]).id;
  const url = `/rooms/${room}/messages`;
  const last = requireValue((await user.data<Feed>(url)).messages.at(-1)?.request);
  expect(last).toMatchObject({ status: "pending", plan: { needle: "10%", replacement: "15%", name: "李四" } });
  const id = requireValue(last.fileId);
  const file = await user.data<NativeFile>(`/files/${id}`);
  expect(requireValue(file.lines[0]).heading).toBe(2);
  expect(requireValue(file.lines[3]).list).toBe("bullet");
  expect(requireValue(file.lines[3]).text).toContain("10%");
  await li.data("/login", { login: "li", password: creds.get("li") });
  await outsider.data("/login", { login: "zhou", password: creds.get("zhou") });
  const action = `/requests/${last.id}`;
  const approve = { op: "approve", revision: last.revision };
  expect((await li.request(action, approve)).status).toBe(403);
  expect((await outsider.request(`/files/${id}`)).status).toBe(403);
  expect((await outsider.data<Feed>(url)).messages.at(-1)?.request).not.toHaveProperty("plan");
  await user.data(action, approve);
  await http.flow.close();
  const updated = await li.data<NativeFile>(`/files/${id}`);
  expect(requireValue(updated.lines[3]).text).toContain("15%");
  expect(requireValue(updated.comments[0]).position?.text).toBe("15%");
  const { inbox } = await li.data<State>("/state");
  expect(inbox).toHaveLength(1);
  expect(inbox[0]).toMatchObject({ thread: requireValue(updated.comments[0]).id, file: id });
  expect((await user.request(`/notifications/${requireValue(inbox[0]).id}/read`, {})).status).toBe(404);
  await li.data(`/notifications/${requireValue(inbox[0]).id}/read`, {});
  expect((await li.data<State>("/state")).inbox[0]?.read).toBeTrue();
  await li.data("/logout", {});
  expect((await li.request("/state")).status).toBe(401);
});
test("readiness requires a provisioned database and exposes no organization or account data", async () => {
  const probe = () => http.app.request(`${origin}/ready`);
  const empty = await probe();
  expect(empty.status).toBe(503);
  expect(await empty.json()).toEqual({ ok: false });
  await bootstrap(false);
  for (const available of await Promise.all([probe(), probe()])) {
    expect(available.status).toBe(200);
    expect(await available.json()).toEqual({ ok: true });
  }
});
test("blank workspace only creates the admin, no sign-up and mandatory password change before use", async () => {
  const credentials = await bootstrap(false);
  expect(credentials.size).toBe(1);
  const admin = browser(),
    staff = browser();
  await admin.data("/login", { login: "chen", password: credentials.get("chen") });
  const me = await admin.data<State>("/state");
  expect(me.me.mustChange).toBeTrue();
  expect(me).not.toHaveProperty("people");
  expect((await admin.request("/tools")).status).toBe(403);
  await admin.data("/account/password", { old: credentials.get("chen"), password: uuid() });
  expect((await admin.data<State>("/state")).people).toHaveLength(1);
  const account = { login: "lin", name: "林悦", password: uuid(), title: "设计" };
  const { userId } = await admin.data<{ userId: string }>("/admin/people", account);
  expect((await admin.request("/admin/people", account)).status).toBe(409);
  await staff.data("/login", account);
  await staff.data("/account/password", { old: account.password, password: `${account.password}-updated` });
  expect((await staff.request("/admin/people", account)).status).toBe(403);
  const room = await admin.data<{ id: string; room: State["rooms"][number] }>("/rooms", {
    members: [userId],
    name: "项目群",
  });
  expect(room.room).toMatchObject({ id: room.id, name: "项目群", unread: 0 });
  expect(room.room.members).toContain(userId);
  const direct = await admin.data<{ room: State["rooms"][number] }>("/rooms", { members: [userId] });
  expect(direct.room).toMatchObject({ kind: "dm", name: "林悦" });
  const sender = { clientId: uuid(), channelId: room.id, text: "你好" };
  await staff.data("/messages", sender);
  expect((await admin.data<Feed>(`/rooms/${room.id}/messages`)).messages[0]?.body).toBe("你好");
  await admin.data(`/admin/people/${userId}`, { enabled: false });
  expect((await staff.request("/state")).status).toBe(401);
  expect(
    (await staff.request("/login", { login: account.login, password: `${account.password}-updated` })).status,
  ).toBe(401);
  const sessions = await db.db.select({ id: t.sessions.id }).from(t.sessions).where(eq(t.sessions.userId, userId));
  expect(sessions).toHaveLength(0);
});
test("native document and body edits, nested bullets and drag as a group, read-only ACL, annotated content is always data", async () => {
  const credentials = await bootstrap(true);
  const user = browser(),
    staff = browser();
  await user.data("/login", { login: "chen", password: credentials.get("chen") });
  await staff.data("/login", { login: "li", password: credentials.get("li") });
  const { me } = await staff.data<State>("/state");
  const { id } = await user.data<{ id: string }>("/files", { title: "测试", lines: ["父段", "子段", "<img src=x>"] });
  const url = `/files/${id}`;
  const doc = await user.data<NativeFile>(url);
  const edit = (input: unknown) => user.data(`${url}/edit`, input);
  await edit({ op: "format", id: requireValue(doc.lines[1]).id, version: 1, level: 1, list: "bullet" });
  await edit({ op: "drag", id: requireValue(doc.lines[0]).id, to: requireValue(doc.lines[2]).id, version: 2 });
  const moved = await user.data<NativeFile>(url);
  expect(moved.lines.map((l: { text: string }) => l.text)).toEqual(["<img src=x>", "父段", "子段"]);
  expect(requireValue(moved.lines[2]).level).toBe(1);
  await user.data(`${url}/share`, { userId: me.userId, role: "read" });
  expect((await staff.data<NativeFile>(url)).role).toBe("read");
  expect((await staff.request(`${url}/edit`, { op: "insert", text: "越权" })).status).toBe(403);
  expect(
    (
      await staff.request(`${url}/comments`, {
        body: "请看",
        range: { block: requireValue(doc.lines[0]).id, text: "父", offset: 0, expected: "父段" },
      })
    ).status,
  ).toBe(403);
  await user.data(`${url}/share`, { userId: me.userId, role: "none" });
  expect((await staff.request(url)).status).toBe(403);
});
