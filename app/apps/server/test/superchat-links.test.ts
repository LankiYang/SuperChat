import { afterEach, beforeEach, expect, test } from "bun:test";
import { join } from "node:path";
import { eq, schema as t } from "@agenteschat/db";
import { setEmployee } from "../src/superchat/accounts";
import { addComment } from "../src/superchat/comments";
import { requireValue, uuid } from "../src/superchat/core";
import { fileLink, issueKey } from "../src/superchat/document-access";
import { createFile, share, viewFile } from "../src/superchat/documents";
import { createHTTP } from "../src/superchat/http";
import { type Fixture, fixture, origin } from "./superchat-fixture";

let f: Fixture;
let server: ReturnType<typeof createHTTP>;
let failures: unknown[];
beforeEach(async () => {
  f = await fixture();
  failures = [];
  server = createHTTP({
    handle: { db: f.db, client: null },
    config: f.config,
    root: join(import.meta.dir, "../../web/superchat"),
    source: "missing.zip",
    onError: (e) => failures.push(e),
  });
});
afterEach(async () => {
  await server.close();
  await f.close();
  expect(failures).toEqual([]);
});
const page = (path: string, headers?: Record<string, string>) => server.app.request(origin + path, { headers });
function api(secret: string, data?: unknown, file = f.file, extra?: Record<string, string>) {
  return server.app.request(`${origin}/api/v1/documents/${file}`, {
    method: data ? "POST" : "GET",
    headers: { "content-type": "application/json", authorization: `Bearer ${secret}`, ...extra },
    body: data ? JSON.stringify(data) : undefined,
  });
}
async function json<T>(response: Response) {
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${await response.text()}`);
  return response.json() as Promise<T>;
}
async function browser(login: string) {
  const r = await server.app.request(`${origin}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body: JSON.stringify({ login, password: f.password }),
  });
  expect(r.status).toBe(200);
  const cookie = r.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  return (path: string, data?: unknown) =>
    server.app.request(`${origin}/api/${path}`, {
      method: data ? "POST" : "GET",
      headers: { cookie, origin, "content-type": "application/json" },
      body: data ? JSON.stringify(data) : undefined,
    });
}
const keySpec = { label: "发布助手", access: "edit" as const, days: 30 as const };

test("owner opts in, readers get only escaped current content and a discoverable no-install guide", async () => {
  const { db, editor } = f;
  const file = await createFile(db, editor, {
    title: "</title><script>bad()</script>",
    space: "秘密分组",
    lines: ["## 目录", "- <img src=x onerror=bad()>", "1. 测试"],
  });
  const original = await viewFile(db, editor, file);
  await addComment(db, editor, file, {
    body: "内部讨论内容",
    range: { block: requireValue(original.lines[0]).id, offset: 0, text: "目录", expected: "目录" },
  });
  const owner = await browser("chen"),
    other = await browser("li");
  const path = `files/${file}/link`;
  expect(await (await owner(path)).json()).toEqual({ code: null });
  expect((await other(path, { enabled: true })).status).toBe(403);
  const { code } = await json<{ code: string }>(await owner(path, { enabled: true }));
  expect(code).toHaveLength(32);
  expect((await fileLink(db, editor, file, true)).code).toBe(code);
  const href = `/s/${code}`;
  const response = await page(href);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.get("referrer-policy")).toBe("no-referrer");
  expect(response.headers.get("x-robots-tag")).toContain("noindex");
  expect(response.headers.get("link")).toContain(`${href}/agent.md`);
  expect(response.headers.has("set-cookie")).toBeFalse();
  const html = await response.text();
  expect(html).toContain("公开只读");
  expect(html).toContain("目录");
  expect(html).toContain("&lt;img");
  expect(html).not.toMatch(/<script|<img src=x|内部讨论内容|秘密分组|陈明|sc_doc_/);
  const guide = await page(`${href}/agent.md`);
  expect(guide.headers.get("content-type")).toContain("text/markdown");
  const md = await guide.text();
  expect(md).toContain(`${origin}/api/v1/documents/${file}`);
  expect(md).toContain("SUPERCHAT_API_KEY");
  expect(md).toBe(await (await page(href, { accept: "text/markdown" })).text());
  expect(await (await page(`${href}/agent`)).text()).toContain("<code>");
  const team = await (await page(`/d/${file}`)).text();
  expect(team).toContain(`/d/${file}/agent.md`);
  expect(team).not.toContain("目录");
  expect((await page(`/api/files/${file}`)).status).toBe(401);
  await owner(path, { enabled: false });
  for (const tail of ["", "/agent", "/agent.md"]) expect((await page(href + tail)).status).toBe(404);
  expect((await fileLink(db, editor, file, true)).code).not.toBe(code);
  expect((await page(href)).status).toBe(404);
});

test("personal credentials appear once and cannot authenticate sessions or change ACLs", async () => {
  const mine = await browser("chen"),
    other = await browser("li");
  const path = "account/document-keys";
  const { secret, key } = await json<Awaited<ReturnType<typeof issueKey>>>(await mine(path, keySpec));
  expect(secret.startsWith("sc_doc_")).toBeTrue();
  const raw = await f.db.select().from(t.scPersonalKeys);
  expect(JSON.stringify(raw).includes(secret)).toBeFalse();
  const listing = await (await mine(path)).text();
  expect(listing.includes(secret)).toBeFalse();
  expect(listing).not.toMatch(/tokenHash|secret/);
  expect(listing).toContain("发布助手");
  expect(await (await other(path)).json()).toEqual({ keys: [] });
  const auth = { authorization: `Bearer ${secret}` };
  for (const route of ["/api/state", "/api/account/document-keys", `/api/files/${f.file}`])
    expect((await page(route, auth)).status).toBe(401);
  const noKey = await mine(`v1/documents/${f.file}`);
  expect(noKey.status).toBe(401);
  expect(noKey.headers.get("www-authenticate")).toContain("Bearer");
  expect(
    (await api(secret, { version: 1, append: "无效" }, f.file, { origin: "https://different.invalid" })).status,
  ).toBe(403);
  expect((await api(secret, undefined, `${f.file}?access_token=bad`)).status).toBe(400);
  expect((await api(secret)).status).toBe(200);
  expect(
    ((await (await mine(path)).json()) as { keys: Array<{ lastUsedAt: string }> }).keys[0]?.lastUsedAt,
  ).toBeTruthy();
  const revoke = `${path}/${key.id}/revoke`;
  expect((await other(revoke, {})).status).toBe(404);
  expect((await mine(revoke, {})).ok).toBeTrue();
  expect((await api(secret)).status).toBe(401);
  const audit = await f.db.select().from(t.auditLog);
  expect(JSON.stringify(audit).includes(secret)).toBeFalse();
  expect(JSON.stringify(audit)).toContain("superchat.key.revoke");
});

test("a single key follows the employee's current rights on every document, independent of public links", async () => {
  const { editor, mention, file, db } = f;
  const { secret } = await issueKey(db, mention, keySpec);
  const another = await createFile(db, mention, { title: "本人文档", lines: [], space: "我的文档" });
  const { code } = await fileLink(db, editor, file, true);
  const data = await json<{ canEdit: boolean; version: number }>(await api(secret));
  expect(data.canEdit).toBeFalse();
  const write = { version: data.version, append: "新内容" };
  expect((await api(secret, write)).status).toBe(403);
  expect((await api(secret, { version: 1, append: "第一段" }, another)).ok).toBeTrue();
  await share(db, editor, file, { userId: mention.userId, role: "edit" });
  expect((await api(secret, write)).status).toBe(200);
  expect(await (await page(`/s/${code}`)).text()).toContain("新内容");
  await share(db, editor, file, { userId: mention.userId, role: "read" });
  expect((await api(secret, { ...write, version: data.version + 1 })).status).toBe(403);
  await share(db, editor, file, { userId: mention.userId, role: "none" });
  expect((await api(secret)).status).toBe(403);
  expect((await page(`/s/${code}`)).ok).toBeTrue();
  expect((await api(secret, undefined, uuid())).status).toBe(403);
  expect((await api(secret, undefined, another)).ok).toBeTrue();
});

test("previews, atomic batch edits, anchored comments and version checks use native history", async () => {
  const { db, editor, file, mention } = f;
  const { secret } = await issueKey(db, editor, keySpec);
  const { version } = await json<{ version: number }>(await api(secret));
  const patch = {
    version,
    replacements: [
      { find: "充值返利为 10%", text: "充值返利为 15%" },
      { find: "邀请返利为 10%", text: "邀请返利为 20%" },
    ],
    comment: { quote: "15%", body: "请核对", mention: "li" },
  };
  const preview = await json<{ version: number; markdown: string }>(await api(secret, { ...patch, dryRun: true }));
  expect(preview.version).toBe(version);
  expect(preview.markdown).toContain("20%");
  expect((await api(secret, { ...patch, comment: { ...patch.comment, mention: "zhou" } })).status).toBe(403);
  expect((await api(secret, { ...patch, comment: { ...patch.comment, quote: "不存在" } })).status).toBe(400);
  const before = await viewFile(db, editor, file);
  expect(before.version).toBe(version);
  expect(before.comments).toHaveLength(0);
  const done = await json<{ version: number; commentId: string }>(await api(secret, patch));
  expect(done.version).toBe(version + 1);
  expect((await api(secret, patch)).status).toBe(409);
  const result = await viewFile(db, editor, file);
  expect(result.lines.map((l) => l.text)).toEqual(["充值返利为 15%。", "邀请返利为 20%。"]);
  expect(result.changes[0]).toMatchObject({ version: version + 1, externalName: keySpec.label, userId: editor.userId });
  expect(result.comments[0]).toMatchObject({
    id: done.commentId,
    position: { text: "15%" },
    externalName: keySpec.label,
    recipientId: mention.userId,
  });
  expect((await db.select().from(t.notifications).where(eq(t.notifications.userId, mention.userId))).length).toBe(1);
  expect((await api(secret, { version: done.version, comment: { quote: "20%", body: "第二处" } })).ok).toBeTrue();
  expect(
    (
      await api(secret, {
        version: done.version,
        edits: [
          { op: "move", block: 2, after: 0 },
          { op: "insert", block: 0, text: "## 调整" },
        ],
      })
    ).ok,
  ).toBeTrue();
  const rewritten = await json<{ version: number }>(
    await api(secret, { version: done.version + 1, markdown: "## 发布\n- 第一项\n1. 第二项" }),
  );
  const next = await json<{ markdown: string }>(await api(secret));
  expect(next.markdown).toBe("## 发布\n- 第一项\n1. 第二项");
  expect(rewritten.version).toBe(version + 3);
});

test("read-only, malformed, expired and suspended access cannot write or revive links", async () => {
  const { db, editor, mention, file } = f;
  const read = await issueKey(db, editor, { ...keySpec, access: "read" });
  expect((await api(read.secret, { version: 1, append: "未授权" })).status).toBe(403);
  await db
    .update(t.scPersonalKeys)
    .set({ expiresAt: new Date(Date.now() - 1000) })
    .where(eq(t.scPersonalKeys.id, read.key.id));
  expect((await api(read.secret)).status).toBe(401);
  const { secret } = await issueKey(db, editor, keySpec);
  for (const payload of [
    { append: "内容" },
    { version: 1, append: "\u0000" },
    { version: 1, append: "\ud800" },
    { version: 1, markdown: "test", append: "hello" },
    { version: 1, replacements: [{ find: "10%", text: "20%" }] },
    { version: 1, append: "文本", userId: editor.userId },
  ]) {
    expect((await api(secret, payload)).status).toBe(400);
  }
  const own = await createFile(db, mention, { title: "员工文档", lines: ["内部正文"], space: "测试" });
  const { code } = await fileLink(db, mention, own, true);
  const key = await issueKey(db, mention, keySpec);
  expect((await api(key.secret, undefined, own)).ok).toBeTrue();
  await setEmployee(db, editor, mention.userId, false);
  await setEmployee(db, editor, mention.userId, true);
  expect((await api(key.secret, undefined, own)).status).toBe(401);
  expect((await page(`/s/${code}`)).status).toBe(404);
  expect((await viewFile(db, editor, file)).version).toBe(1);
});

test("concurrent writes from different keys never overwrite a newer version", async () => {
  const { db, editor, file } = f;
  const a = await issueKey(db, editor, keySpec),
    b = await issueKey(db, editor, keySpec);
  const responses = await Promise.all([
    api(a.secret, { version: 1, append: "版本甲" }),
    api(b.secret, { version: 1, append: "版本乙" }),
  ]);
  expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
  expect((await viewFile(db, editor, file)).changes).toHaveLength(1);
});

test("parallel phrase replacements keep formatting and an intervening comment in its original location", async () => {
  const { db, editor } = f;
  const file = await createFile(db, editor, { title: "调整顺序", lines: [], space: "编辑" }, [
    { id: uuid(), text: "第一组 保留 第二组", styles: [{ from: 4, to: 6, kind: "bold" }] },
  ]);
  const initial = await viewFile(db, editor, file);
  const line = requireValue(initial.lines[0]);
  await addComment(db, editor, file, {
    body: "已有评论",
    range: { block: line.id, offset: 4, expected: line.text, text: "保留" },
  });
  const { secret } = await issueKey(db, editor, keySpec);
  const payload = {
    version: initial.version,
    replacements: [
      { find: "第一组", text: "第二组" },
      { find: "第二组", text: "第一组" },
    ],
  };
  expect(
    (
      await api(
        secret,
        {
          ...payload,
          replacements: [
            { find: "第一组", text: "甲" },
            { find: "第一", text: "乙" },
          ],
        },
        file,
      )
    ).status,
  ).toBe(400);
  expect((await api(secret, payload, file)).status).toBe(200);
  const result = await viewFile(db, editor, file);
  expect(result.lines[0]?.text).toBe("第二组 保留 第一组");
  expect(result.lines[0]?.styles).toEqual([{ from: 4, to: 6, kind: "bold" }]);
  expect(result.comments[0]?.position).toMatchObject({ offset: 4, text: "保留" });
  const { code } = await fileLink(db, editor, file, true);
  expect(await (await page(`/s/${code}`)).text()).toContain("<strong>保留</strong>");
});
