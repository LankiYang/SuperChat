import { join } from "node:path";
import { createMemoryRateLimiter } from "@agenteschat/adapters";
import type { Config } from "@agenteschat/config";
import { type DatabaseHandle, schema as t } from "@agenteschat/db";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { addEmployee, configureTool, officialAccess, resetPassword, sessionsFor, setEmployee } from "./accounts";
import { bailian, type ModelNetwork, modelChange } from "./bailian";
import { bridge, exchangeInput } from "./bridge";
import { addComment, commentInput, markNotification, resolveThread } from "./comments";
import {
  type Actor,
  audit,
  loginName,
  messageInput,
  newRoomInput,
  Problem,
  password,
  personInput,
  requireValue,
  roster,
  settingsInput,
  supervisor,
  unique,
  userKey,
} from "./core";
import {
  bearerPattern,
  fileLink,
  issueKey,
  keyInput,
  listKeys,
  publicDocument,
  revokeKey,
  withKey,
} from "./document-access";
import { documentAPI, writeInput } from "./document-api";
import { instructions, readPage, teamPage, unavailablePage } from "./document-pages";
import { allow, createFile, editFile, editInput, fullFile, newFile, share, shareInput, viewFile } from "./documents";
import { events } from "./events";
import { history, send } from "./messages";
import type { Propose } from "./planner";
import { changeMode, markRead, newRoom, roomsFor, toolsFor, workspace } from "./rooms";
import { gridConflict } from "./sheet-edits";
import { unpack } from "./text";
import { authorized, own, taskInput } from "./tickets";
import { exportBook, gridBook } from "./workbook";
import { workflow } from "./workflow";

type ContextVars = { Variables: { a: Actor; sessionId: string } };
export type Options = {
  handle: Pick<DatabaseHandle, "db" | "client">;
  config: Config;
  root: string;
  source: string;
  model?: Propose;
  modelName?: string;
  modelNetwork?: ModelNetwork;
  onError?: (err: unknown) => void;
};
const id = z.uuid();
const allowedType = /^application\/json(?:;|$)/i;
async function body<T extends z.ZodType>(c: Context, input: T): Promise<z.output<T>> {
  const payload = await c.req.json().catch(() => {
    throw new Problem(400, "请发送有效的 JSON");
  });
  return input.parse(payload);
}
function cookies(c: Context, items: string[]) {
  for (const item of items) c.header("Set-Cookie", item, { append: true });
}
export function createHTTP(opts: Options) {
  const { handle, config, model } = opts,
    { db } = handle;
  const origin = new URL(config.PUBLIC_URL).origin;
  const auth = sessionsFor(handle, config);
  const hub = events(db),
    pub = hub.publish;
  const devices = bridge(db, pub);
  const managed = model ? undefined : bailian(db, config, opts.modelNetwork);
  const flow = workflow(db, {
    selectOfficial: managed?.select ?? (async () => model),
    online: devices.online,
    publish: pub,
    useModel: !!model,
    onError: opts.onError,
    propose: devices.propose,
  });
  const limiter = createMemoryRateLimiter();
  const app = new Hono<ContextVars>();
  app.onError((error, c) => {
    if (error instanceof Problem) return c.json({ error: error.message, code: error.code }, error.status);
    if (error instanceof z.ZodError) {
      const issue = error.issues[0]?.message;
      return c.json(
        { error: issue && /[\u4e00-\u9fff]/u.test(issue) ? issue : "输入内容或格式无效，请检查后重试", code: "input" },
        400,
      );
    }
    opts.onError?.(error);
    return c.json({ error: "服务暂时无法处理请求，请稍后重试", code: "internal" }, 500);
  });
  app.use("*", async (c, next) => {
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "no-referrer");
    c.header("Cache-Control", "no-store");
    c.header("X-Frame-Options", "DENY");
    c.header("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    c.header(
      "Content-Security-Policy",
      "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' " +
        origin.replace(/^http/, "ws") +
        "; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
    );
    if (new URL(c.req.url).host !== new URL(origin).host) throw new Problem(403, "服务地址无效");
    const from = c.req.header("origin");
    if (from && from !== origin) throw new Problem(403, "请求来源无效");
    if (c.req.method === "POST") {
      if (!allowedType.test(c.req.header("content-type") ?? "")) throw new Problem(400, "请使用 JSON");
      const external =
        /^\/api\/v1\/documents\/[0-9a-f-]{36}$/iu.test(c.req.path) &&
        bearerPattern.test(c.req.header("Authorization") ?? "");
      if (c.req.path !== "/bridge/pair" && from !== origin && !external) throw new Problem(403, "请求来源无效");
    }
    await next();
  });
  app.use("*", bodyLimit({ maxSize: 2 * 1024 * 1024, onError: (c) => c.json({ error: "请求过大" }, 413) }));
  app.get("/health", (c) => c.json({ ok: true, service: "SuperChat" }));
  // Coalesce probes even when PostgreSQL stalls. A live process may not yet be ready to accept team traffic.
  let probing: Promise<boolean> | undefined;
  app.get("/ready", async (c) => {
    probing ??= db
      .select({ id: t.scPeople.userId })
      .from(t.scPeople)
      .limit(1)
      .then(
        (rows) => rows.length === 1,
        () => false,
      )
      .finally(() => {
        probing = undefined;
      });
    let cancel: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise<boolean>((resolve) => {
        cancel = setTimeout(() => resolve(false), 2500);
      });
      const ok = await Promise.race([probing, timeout]);
      return c.json({ ok }, ok ? 200 : 503);
    } finally {
      clearTimeout(cancel);
    }
  });
  app.post("/bridge/pair", async (c) => {
    if (c.req.header("origin")) throw new Problem(403, "请在本机连接器中配对");
    if (!(await limiter.consume("devices", { limit: 120, windowMs: 60000 })).allowed)
      throw new Problem(429, "配对过于频繁");
    return c.json(await devices.exchange(await body(c, exchangeInput)));
  });
  app.on(["GET", "POST"], "/api/v1/documents/:id", async (c) => {
    const file = id.parse(c.req.param("id"));
    if (new URL(c.req.url).search) throw new Problem(400, "API 不接受查询参数，请在请求头中传递密钥");
    if (!(await limiter.consume("document-api", { limit: 1200, windowMs: 60000 })).allowed)
      throw new Problem(429, "访问过于频繁");
    try {
      const input = c.req.method === "POST" ? await body(c, writeInput) : undefined;
      const { orgId, result } = await withKey(db, c.req.header("Authorization"), async (tx, a, key) => {
        if (!(await limiter.consume(`document-api:${a.userId}`, { limit: 180, windowMs: 60000 })).allowed)
          throw new Problem(429, "访问过于频繁");
        return { orgId: a.orgId, result: await documentAPI(tx, a, key, file, input) };
      });
      if (result.users) pub({ orgId, scope: "file", file, users: result.users });
      if (result.recipientId) pub({ orgId, scope: "notify", users: [result.recipientId] });
      return c.json(result.data);
    } catch (e) {
      if (e instanceof Problem && e.status === 401) c.header("WWW-Authenticate", 'Bearer realm="SuperChat documents"');
      throw e;
    }
  });
  app.on("GET", ["/s/:code", "/s/:code/agent", "/s/:code/agent.md"], async (c) => {
    c.header("X-Robots-Tag", "noindex, nofollow, noarchive");
    if (!(await limiter.consume("document-links", { limit: 1500, windowMs: 60000 })).allowed)
      throw new Problem(429, "访问过于频繁");
    const code = c.req.param("code");
    try {
      const file = await publicDocument(db, code);
      const base = `${origin}/s/${code}`;
      const guide = c.req.path.endsWith("/agent");
      if (guide || c.req.path.endsWith("/agent.md") || c.req.header("Accept")?.includes("text/markdown"))
        return instructions(c, origin, base, file.id, !guide);
      return c.html(readPage(c, base, file));
    } catch (e) {
      if (e instanceof Problem && e.status === 404) return c.html(unavailablePage(), 404);
      throw e;
    }
  });
  app.on("GET", ["/d/:id", "/d/:id/", "/d/:id/agent", "/d/:id/agent.md"], async (c) => {
    const file = id.parse(c.req.param("id"));
    const base = `${origin}/d/${file}`;
    const guide = c.req.path.endsWith("/agent");
    if (guide || c.req.path.endsWith("/agent.md") || c.req.header("Accept")?.includes("text/markdown"))
      return instructions(c, origin, base, file, !guide);
    const html = await Bun.file(join(opts.root, "index.html")).text();
    return c.html(teamPage(c, base, html));
  });
  app.post("/api/login", async (c) => {
    const input = await body(c, z.object({ login: loginName, password: z.string().min(1).max(120) }));
    const key = `login:${input.login}`;
    const rule = { limit: 12, windowMs: 60000 };
    if (!(await limiter.consume(key, rule)).allowed) throw new Problem(429, "登录尝试过多，请稍后重试");
    const result = await auth.login(input.login, input.password, c.req.raw.headers);
    cookies(c, result.cookies);
    await limiter.release(key);
    return c.json({ me: result.me });
  });
  app.post("/api/logout", async (c) => {
    const old = await auth.get(c.req.raw.headers).catch(() => null);
    cookies(c, await auth.logout(c.req.raw.headers));
    if (old) hub.signout(old.sessionId);
    return c.json({ ok: true });
  });
  app.use("/api/*", async (c, next) => {
    const { me, sessionId } = await auth.get(c.req.raw.headers);
    if (me.mustChange && !["/api/state", "/api/account/password"].includes(c.req.path))
      throw new Problem(403, "请先修改初始密码", "password");
    c.set("a", me);
    c.set("sessionId", sessionId);
    if (
      c.req.method === "POST" &&
      !(await limiter.consume(`user:${me.userId}`, { limit: 300, windowMs: 60000 })).allowed
    )
      throw new Problem(429, "操作太快，请稍后重试");
    await next();
  });
  app.get("/api/state", async (c) => {
    const a = c.get("a");
    if (a.mustChange) return c.json({ me: a });
    const selected = managed ? await managed.state(a) : { model: opts.modelName ?? null, modelSource: "platform" };
    return c.json({ ...(await workspace(db, a, devices.online)), ...selected });
  });
  app.get("/api/account/document-keys", async (c) => c.json({ keys: await listKeys(db, c.get("a")) }));
  app.post("/api/account/document-keys", async (c) => {
    const a = c.get("a");
    if (!(await limiter.consume(`document-keys:${a.userId}`, { limit: 12, windowMs: 60000 })).allowed)
      throw new Problem(429, "创建密钥过于频繁");
    return c.json(await issueKey(db, a, await body(c, keyInput)), 201);
  });
  app.post("/api/account/document-keys/:id/revoke", async (c) => {
    await revokeKey(db, c.get("a"), id.parse(c.req.param("id")));
    return c.json({ ok: true });
  });
  app.get("/api/files/:id/link", async (c) => {
    const { code } = await fileLink(db, c.get("a"), id.parse(c.req.param("id")));
    return c.json({ code });
  });
  app.post("/api/files/:id/link", async (c) => {
    const a = c.get("a"),
      file = id.parse(c.req.param("id"));
    const { enabled } = await body(c, z.strictObject({ enabled: z.boolean() }));
    const { code, users } = await fileLink(db, a, file, enabled);
    pub({ orgId: a.orgId, scope: "file", file, users });
    return c.json({ code });
  });
  app.post("/api/account/password", async (c) => {
    const input = await body(c, z.object({ old: z.string().max(120), password }));
    await resetPassword(db, c.get("a"), c.get("sessionId"), input.old, input.password);
    await hub.refresh();
    return c.json({ ok: true });
  });
  app.post("/api/admin/people", async (c) => {
    const a = c.get("a");
    supervisor(a);
    const p = await body(c, personInput);
    const userId = await db.transaction(async (tx) => {
      const created = await addEmployee(tx, a.orgId, p, { temporary: true });
      await audit(tx, a, "person.create", "person", created);
      return created;
    });
    pub({ orgId: a.orgId, scope: "workspace" });
    return c.json({ userId }, 201);
  });
  app.post("/api/admin/people/:id", async (c) => {
    const a = c.get("a"),
      userId = userKey.parse(c.req.param("id"));
    const { enabled } = await body(c, z.object({ enabled: z.boolean() }));
    await setEmployee(db, a, userId, enabled);
    if (!enabled) {
      devices.revokePerson(a.orgId, userId);
      pub({ orgId: a.orgId, scope: "session", users: [userId] });
    }
    pub({ orgId: a.orgId, scope: "workspace" });
    return c.json({ ok: true });
  });
  app.post("/api/admin/model", async (c) => {
    const a = c.get("a");
    supervisor(a);
    if (!managed) throw new Problem(409, "官方模型由启动配置管理，请联系服务管理员");
    const input = await body(c, modelChange);
    if (
      input.action === "connect" &&
      !(await limiter.consume(`model:${a.orgId}`, { limit: 6, windowMs: 60000 })).allowed
    )
      throw new Problem(429, "连接测试过于频繁，请稍后再试");
    const result = await managed.change(a, input, c.req.raw.signal);
    pub({ orgId: a.orgId, scope: "workspace" });
    return c.json(result);
  });
  app.post("/api/admin/official", async (c) => {
    const a = c.get("a");
    const { users } = await body(c, z.object({ users: z.array(userKey).max(1500).nullable() }));
    await officialAccess(db, a, users);
    pub({ orgId: a.orgId, scope: "tools" });
    return c.json({ ok: true });
  });
  app.get("/api/tools", async (c) => c.json(await toolsFor(db, c.get("a"), devices.online)));
  app.post("/api/tools/:id/settings", async (c) => {
    const a = c.get("a");
    await configureTool(db, a, id.parse(c.req.param("id")), await body(c, settingsInput));
    pub({ orgId: a.orgId, scope: "tools", users: [a.userId] });
    return c.json({ ok: true });
  });
  app.post("/api/tools/:id/pair", async (c) => c.json(await devices.pair(c.get("a"), id.parse(c.req.param("id")))));
  app.post("/api/tools/:id/disconnect", async (c) => {
    await devices.unpair(c.get("a"), id.parse(c.req.param("id")));
    return c.json({ ok: true });
  });
  app.post("/api/rooms", async (c) => {
    const a = c.get("a");
    const input = await body(c, z.union([z.object({ assistantId: id }).strict(), newRoomInput.strict()]));
    const room = await db.transaction(async (tx) => {
      const channelId = await newRoom(tx, a, input);
      const people = "members" in input && !input.name ? await roster(tx, a.orgId) : [];
      const [entry] = await roomsFor(tx, a, people, channelId);
      return requireValue(entry, "找不到刚建立的会话");
    });
    pub({
      orgId: a.orgId,
      scope: "workspace",
      users: unique([a.userId, ...("members" in input ? input.members : [])]),
    });
    return c.json({ id: room.id, room }, 201);
  });
  app.post("/api/rooms/:id/mode", async (c) => {
    const a = c.get("a"),
      room = id.parse(c.req.param("id"));
    const { proactive } = await body(c, z.object({ proactive: z.boolean() }));
    await changeMode(db, a, room, proactive);
    pub({ orgId: a.orgId, scope: "room", room });
    return c.json({ ok: true });
  });
  app.get("/api/rooms/:id/messages", async (c) => {
    const options = z
      .object({
        before: id.optional(),
        limit: z.coerce.number().int().positive().max(100).optional(),
        ids: z
          .string()
          .max(3700)
          .transform((s) => s.split(","))
          .pipe(z.array(id).min(1).max(100))
          .optional(),
      })
      .parse(c.req.query());
    return c.json(await history(db, c.get("a"), id.parse(c.req.param("id")), options));
  });
  app.post("/api/rooms/:id/read", async (c) => {
    const a = c.get("a"),
      { messageId } = await body(c, z.object({ messageId: id }));
    await markRead(db, a, id.parse(c.req.param("id")), messageId);
    pub({ orgId: a.orgId, users: [a.userId], scope: "workspace" });
    return c.json({ ok: true });
  });
  app.post("/api/messages", async (c) => {
    const a = c.get("a"),
      input = await body(c, messageInput);
    const sent = await send(db, a, input, devices.online);
    if (!sent.duplicate) pub({ orgId: a.orgId, scope: "room", room: input.channelId });
    if (sent.start && sent.requestId) flow.background(flow.start(a, sent.requestId));
    return c.json(
      { id: sent.messageId, requestId: sent.requestId, duplicate: sent.duplicate },
      sent.duplicate ? 200 : 201,
    );
  });
  app.get("/api/requests/:id/workbook", async (c) => {
    const a = c.get("a");
    const book = await db.transaction(async (tx) => {
      const r = await own(tx, a, id.parse(c.req.param("id")));
      if (!r.plan.grid || !r.plan.gridState?.next || r.status !== "pending")
        throw new Problem(409, "当前表格草稿已失效");
      await authorized(tx, r, devices.online);
      const file = await fullFile(tx, a, requireValue(r.fileId));
      allow(file, a.userId, "edit");
      if (file.version !== r.plan.grid.base || file.title !== r.plan.title || file.kind === "document") gridConflict();
      const doc = unpack(r.plan.gridState.next);
      try {
        return gridBook(doc);
      } finally {
        doc.destroy();
      }
    });
    return c.json(book);
  });
  app.post("/api/requests/:id", async (c) => {
    const a = c.get("a"),
      input = await body(c, taskInput);
    const { r, duplicate } = await flow.act(a, id.parse(c.req.param("id")), input);
    if (!duplicate) flow.background(flow.advance(r));
    return c.json({ id: r.id, status: r.status, revision: r.revision, duplicate });
  });
  app.post("/api/files", async (c) => {
    const a = c.get("a"),
      input = await body(c, newFile);
    const file = await db.transaction((tx) => createFile(tx, a, input));
    pub({ orgId: a.orgId, scope: "file", file, users: [a.userId] });
    return c.json({ id: file }, 201);
  });
  app.get("/api/files/:id", async (c) => c.json(await viewFile(db, c.get("a"), id.parse(c.req.param("id")))));
  app.get("/api/files/:id/workbook", async (c) => {
    const a = c.get("a");
    const f = await fullFile(db, a, id.parse(c.req.param("id")));
    if (f.kind === "document") throw new Problem(400, "请选择可导出的表格");
    return new Response(new Uint8Array(exportBook(f.state)), {
      headers: {
        "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "content-disposition":
          "attachment; filename=SuperChat.xlsx; filename*=UTF-8''" +
          encodeURIComponent(`${f.title}.xlsx`).replaceAll("'", "%27"),
        "cache-control": "private, no-store",
      },
    });
  });
  app.post("/api/files/:id/edit", async (c) => {
    const a = c.get("a"),
      file = id.parse(c.req.param("id"));
    const { users, ...result } = await editFile(db, a, file, await body(c, editInput));
    pub({ orgId: a.orgId, scope: "file", file, users });
    return c.json(result);
  });
  app.post("/api/files/:id/share", async (c) => {
    const a = c.get("a"),
      file = id.parse(c.req.param("id")),
      input = await body(c, shareInput);
    const users = await db.transaction((tx) => share(tx, a, file, input));
    if (input.role === "none") hub.revokeFile(a.orgId, file, input.userId);
    pub({ orgId: a.orgId, scope: "file", file, users });
    return c.json({ ok: true });
  });
  app.post("/api/files/:id/comments", async (c) => {
    const a = c.get("a"),
      file = id.parse(c.req.param("id"));
    const note = await addComment(db, a, file, await body(c, commentInput));
    pub({ orgId: a.orgId, scope: "file", file, users: note.users });
    if (note.recipientId) pub({ orgId: a.orgId, scope: "notify", users: [note.recipientId] });
    return c.json({ id: note.id }, 201);
  });
  app.post("/api/files/:id/comments/:thread", async (c) => {
    const a = c.get("a"),
      file = id.parse(c.req.param("id")),
      thread = id.parse(c.req.param("thread"));
    const input = await body(c, z.object({ resolved: z.boolean() }));
    const users = await resolveThread(db, a, file, thread, input.resolved);
    pub({ orgId: a.orgId, scope: "file", file, users });
    return c.json({ ok: true });
  });
  app.post("/api/notifications/:id/read", async (c) => {
    const a = c.get("a");
    await markNotification(db, a, id.parse(c.req.param("id")));
    pub({ orgId: a.orgId, scope: "notify", users: [a.userId] });
    return c.json({ ok: true });
  });
  async function download(path: string, name: string, kind: string) {
    const file = Bun.file(path);
    if (!(await file.exists())) throw new Problem(503, "下载文件尚未准备好");
    return new Response(file, {
      headers: {
        "content-type": kind,
        "content-disposition": `attachment; filename="${name}"`,
        "cache-control": "no-store",
      },
    });
  }
  app.get("/api/connector", () =>
    download(
      join(import.meta.dir, "../../superchat-agent.mjs"),
      "superchat-agent.mjs",
      "text/javascript; charset=utf-8",
    ),
  );
  app.get("/api/source", () => download(opts.source, "SuperChat-source.zip", "application/zip"));
  app.get("*", async (c) => {
    const path = c.req.path === "/" ? "index.html" : c.req.path.slice(1);
    if (!/^(?:index\.html|[A-Za-z0-9_-]+\.(?:js|css|svg|woff2|png|ico))$/.test(path)) return c.notFound();
    const file = Bun.file(join(opts.root, path));
    if (!(await file.exists())) return c.notFound();
    return new Response(file, { headers: { "content-type": file.type || "application/octet-stream" } });
  });
  app.notFound((c) => c.json({ error: "找不到该页面" }, 404));
  async function close() {
    await flow.close();
    devices.close();
    hub.close();
  }
  return { app, auth, flow, devices, hub, origin, close };
}
