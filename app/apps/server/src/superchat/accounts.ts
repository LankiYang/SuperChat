import { createMemoryRateLimiter, createPostgresRateLimiter } from "@agenteschat/adapters";
import type { Config } from "@agenteschat/config";
import { and, type Database, type DatabaseHandle, type Executor, eq, isNull, ne, schema as t } from "@agenteschat/db";
import { hashPassword, verifyPassword } from "better-auth/crypto";
import type { z } from "zod";
import { createAuth } from "../auth";
import { createLogger } from "../logger";
import {
  type Actor,
  actorFor,
  audit,
  defaults,
  Problem,
  type personInput,
  requireValue,
  type Settings,
  signInAddress,
  supervisor,
  type Tool,
  uuid,
} from "./core";
import { filesFor } from "./documents";

export function sessionsFor(handle: Pick<DatabaseHandle, "db" | "client">, config: Config) {
  const auth = createAuth({
    db: handle.db,
    config,
    log: createLogger(config.LOG_LEVEL, undefined, config.LOG_FORMAT),
    rateLimiter: handle.client ? createPostgresRateLimiter(handle.db) : createMemoryRateLimiter(),
  });
  async function login(login: string, password: string, h: Headers) {
    const headers = new Headers({
      origin: new URL(config.PUBLIC_URL).origin,
      "user-agent": h.get("user-agent")?.slice(0, 240) ?? "SuperChat",
    });
    const res = await auth.api.signInEmail({
      asResponse: true,
      headers,
      body: { email: signInAddress(login), password, rememberMe: true },
    });
    if (!res.ok) {
      if (res.status === 429) throw new Problem(429, "尝试次数过多，请稍后再登录");
      throw new Problem(401, "账号或密码不正确");
    }
    const body = (await res.json()) as { user?: { id?: string }; token?: string };
    const userId = requireValue(body.user?.id, "登录失败", 401);
    try {
      const me = await actorFor(handle.db, userId);
      return { me, cookies: res.headers.getSetCookie() };
    } catch (error) {
      // The employee may have been disabled while the password was being checked.
      if (body.token)
        await handle.db.delete(t.sessions).where(and(eq(t.sessions.userId, userId), eq(t.sessions.token, body.token)));
      throw error;
    }
  }
  async function get(headers: Headers) {
    const v = await auth.api.getSession({ headers, query: { disableCookieCache: true } });
    if (!v) throw new Problem(401, "请先登录", "session");
    return { me: await actorFor(handle.db, v.user.id), sessionId: v.session.id };
  }
  async function logout(headers: Headers) {
    const res = await auth.api.signOut({ asResponse: true, headers });
    return res.headers.getSetCookie();
  }
  return { login, get, logout };
}
export const toolNames = { official: "超信助手", codex: "Codex", claude: "Claude Code" };
export async function makeAgent(db: Executor, orgId: string, kind: Tool["kind"], owner: string | null) {
  const id = uuid();
  const official = kind === "official";
  await db.insert(t.agents).values({
    orgId,
    id,
    name: toolNames[kind],
    handle: `${kind}-${id.replaceAll("-", "").slice(-12)}`,
    ownerUserId: owner,
    audienceMode: official ? "everyone" : "owner",
    approvalsLevel: "always",
    approvalsLevelOwn: true,
    brain: kind === "claude" ? "claude_code" : official ? "model" : "codex",
    model: "auto",
  });
  await db.insert(t.scAssistants).values({ orgId, kind, agentId: id, owner });
  return id;
}
export async function addEmployee(
  db: Executor,
  orgId: string,
  input: z.infer<typeof personInput>,
  opts: { owner?: boolean; avatar?: string; temporary?: boolean } = {},
) {
  const userId = uuid(),
    email = signInAddress(input.login);
  const hash = await hashPassword(input.password);
  const [created] = await db
    .insert(t.users)
    .values({ id: userId, email, name: input.name, locale: "zh-Hans", emailVerified: true })
    .onConflictDoNothing()
    .returning({ id: t.users.id });
  if (!created) throw new Problem(409, "这个账号已被使用");
  await db
    .insert(t.accounts)
    .values({ id: uuid(), userId, accountId: userId, providerId: "credential", password: hash });
  await db
    .insert(t.organizationMembers)
    .values({ orgId, userId, handle: input.login, role: opts.owner ? "owner" : "member", timezone: "Asia/Shanghai" });
  await db
    .insert(t.scPeople)
    .values({ orgId, userId, title: input.title, avatar: opts.avatar || "", mustChange: !!opts.temporary });
  for (const kind of ["codex", "claude"] as const) await makeAgent(db, orgId, kind, userId);
  return userId;
}
export async function resetPassword(
  db: Database,
  a: Actor,
  sessionId: string,
  oldPassword: string,
  newPassword: string,
) {
  if (oldPassword === newPassword) throw new Problem(400, "新密码应与旧密码不同");
  const [credential] = await db
    .select()
    .from(t.accounts)
    .where(and(eq(t.accounts.userId, a.userId), eq(t.accounts.providerId, "credential")));
  if (!credential?.password || !(await verifyPassword({ hash: credential.password, password: oldPassword })))
    throw new Problem(403, "原密码不正确");
  const previous = credential.password;
  const value = await hashPassword(newPassword);
  return db.transaction(async (tx) => {
    const changed = await tx
      .update(t.accounts)
      .set({ password: value, updatedAt: new Date() })
      .where(and(eq(t.accounts.id, credential.id), eq(t.accounts.password, previous)))
      .returning({ id: t.accounts.id });
    if (!changed.length) throw new Problem(409, "账号状态已变化，请重新登录");
    await tx
      .update(t.scPeople)
      .set({ mustChange: false })
      .where(and(eq(t.scPeople.userId, a.userId), eq(t.scPeople.orgId, a.orgId)));
    await tx.delete(t.sessions).where(and(eq(t.sessions.userId, a.userId), ne(t.sessions.id, sessionId)));
    await audit(tx, a, "password.changed", "person", a.userId);
  });
}
export async function setEmployee(db: Database, a: Actor, userId: string, enabled: boolean) {
  supervisor(a);
  if (a.userId === userId) throw new Problem(400, "不能停用当前账号");
  await db.transaction(async (tx) => {
    const [row] = await tx
      .update(t.scPeople)
      .set({ enabled })
      .where(and(eq(t.scPeople.orgId, a.orgId), eq(t.scPeople.userId, userId)))
      .returning({ id: t.scPeople.userId });
    requireValue(row);
    if (!enabled) {
      await tx.delete(t.sessions).where(eq(t.sessions.userId, userId));
      await tx
        .update(t.scPersonalKeys)
        .set({ revokedAt: new Date() })
        .where(
          and(
            eq(t.scPersonalKeys.orgId, a.orgId),
            eq(t.scPersonalKeys.userId, userId),
            isNull(t.scPersonalKeys.revokedAt),
          ),
        );
      await tx
        .delete(t.scPublicDocuments)
        .where(and(eq(t.scPublicDocuments.orgId, a.orgId), eq(t.scPublicDocuments.userId, userId)));
      await tx
        .update(t.scAssistants)
        .set({ pairHash: null, pairUntil: null, deviceHash: null, pairedAt: null, deviceName: null })
        .where(and(eq(t.scAssistants.orgId, a.orgId), eq(t.scAssistants.owner, userId)));
    }
    await audit(tx, a, enabled ? "person.enable" : "person.disable", "person", userId);
  });
}

export async function toolFor(
  db: Executor,
  a: Actor,
  agentId: string,
  lock = false,
): Promise<{ item: Tool; settings: Settings }> {
  const q = db
    .select()
    .from(t.scAssistants)
    .where(and(eq(t.scAssistants.orgId, a.orgId), eq(t.scAssistants.agentId, agentId)));
  const [tool] = await (lock ? q.for("share") : q);
  if (!tool || (tool.owner && tool.owner !== a.userId) || (tool.kind !== "official" && !tool.owner))
    throw new Problem(403, "不能调用他人的私人助手");
  if (tool.owner) return { item: tool, settings: defaults(tool.prefs) };
  const acl = db
    .select({ audience: t.agents.audienceMode, allowed: t.agents.audienceUserIds })
    .from(t.agents)
    .where(and(eq(t.agents.orgId, a.orgId), eq(t.agents.id, agentId)));
  const [rule] = await (lock ? acl.for("share") : acl);
  if (!rule || (rule.audience !== "everyone" && !rule.allowed.includes(a.userId)))
    throw new Problem(403, "管理员尚未为你开放这个助手");
  const [profile] = await db
    .select({ settings: t.scPeople.official })
    .from(t.scPeople)
    .where(and(eq(t.scPeople.orgId, a.orgId), eq(t.scPeople.userId, a.userId)));
  return { item: tool, settings: defaults(profile?.settings) };
}
export async function officialAccess(db: Database, a: Actor, users: string[] | null) {
  supervisor(a);
  await db.transaction(async (tx) => {
    for (const id of users ?? []) await actorFor(tx, id, a.orgId);
    const [row] = await tx
      .select()
      .from(t.scAssistants)
      .where(and(eq(t.scAssistants.orgId, a.orgId), eq(t.scAssistants.kind, "official")));
    const id = requireValue(row).agentId;
    await tx
      .update(t.agents)
      .set({ audienceMode: users === null ? "everyone" : "people", audienceUserIds: users ?? [] })
      .where(and(eq(t.agents.orgId, a.orgId), eq(t.agents.id, id)));
    await audit(tx, a, "agent.access", "agent", id, { users });
  });
}
export async function configureTool(db: Database, a: Actor, agentId: string, patch: t.ScSettings) {
  await db.transaction(async (tx) => {
    const [agent] = await tx
      .select()
      .from(t.scAssistants)
      .where(and(eq(t.scAssistants.orgId, a.orgId), eq(t.scAssistants.agentId, agentId)))
      .for("update");
    if (!agent || (agent.owner && agent.owner !== a.userId)) throw new Problem(403, "不能更改他人的私人助手");
    const { settings } = await toolFor(tx, a, agentId);
    const prefs = { ...settings, ...patch };
    if (patch.documentIds) {
      const visible = new Set((await filesFor(tx, a)).map((f) => f.id));
      if (patch.documentIds.some((id) => !visible.has(id)))
        throw new Problem(403, "文档权限已更改，请重新选择可访问的文档");
      prefs.documentIds = Array.from(new Set(patch.documentIds));
    }
    if (agent.owner)
      await tx
        .update(t.scAssistants)
        .set({ prefs })
        .where(and(eq(t.scAssistants.orgId, a.orgId), eq(t.scAssistants.agentId, agentId)));
    else
      await tx
        .update(t.scPeople)
        .set({ official: prefs })
        .where(and(eq(t.scPeople.orgId, a.orgId), eq(t.scPeople.userId, a.userId)));
    await audit(tx, a, "agent.preferences", "agent", agentId, prefs);
  });
}
