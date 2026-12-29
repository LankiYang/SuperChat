import { and, type Executor, eq, isNull, schema as t } from "@agenteschat/db";
import { z } from "zod";

export class Problem extends Error {
  constructor(
    readonly status: 400 | 401 | 403 | 404 | 409 | 413 | 429 | 503,
    message: string,
    readonly code = "error",
  ) {
    super(message);
  }
}
export function requireValue<T>(
  value: T | undefined | null | false,
  message = "找不到记录或无权访问",
  code: 400 | 401 | 403 | 404 | 409 | 413 | 429 | 503 = 404,
): T {
  if (value == null || value === false) throw new Problem(code, message);
  return value as T;
}
export const uuid = () => Bun.randomUUIDv7();
export const loginName = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z][a-z0-9._-]{1,39}$/, "账号须以字母开头，可使用字母、数字、点、下划线或连字符");
export const password = z.string().min(12, "密码至少需要 12 位").max(120);
export const personInput = z.object({
  login: loginName,
  name: z.string().trim().min(1).max(40),
  title: z.string().trim().max(60).default(""),
  password,
});
export const messageInput = z.object({
  channelId: z.uuid(),
  clientId: z.uuid(),
  text: z.string().trim().min(1).max(8000),
  quoteId: z.uuid().optional(),
  fileId: z.uuid().optional(),
  contextFileId: z.uuid().optional(),
  selection: z.string().trim().min(1).max(480).optional(),
  assistantId: z.uuid().optional(),
});
export const newRoomInput = z.object({
  members: z.array(z.string().min(1).max(128)).min(1).max(1000),
  name: z.string().trim().max(72).optional(),
});
export const settingsInput = z
  .object({
    mode: z.enum(["ask", "auto"]).optional(),
    readOnly: z.boolean().optional(),
    documentIds: z.array(z.uuid()).max(1500).nullable().optional(),
    identity: z.enum(["owner", "agent", "both"]).optional(),
  })
  .strict();
export const roleInput = z.enum(["read", "comment", "edit", "none"]);
export const userKey = z.string().trim().min(1).max(128);
export type FileRole = z.infer<typeof roleInput>;
export type Actor = { orgId: string; userId: string; admin: boolean; name: string; login: string; mustChange: boolean };
export type Tool = typeof t.scAssistants.$inferSelect;
export type RequestRow = typeof t.scRequests.$inferSelect;
export type Settings = Required<t.ScSettings>;
export function defaults(prefs?: t.ScSettings): Settings {
  return {
    mode: prefs?.mode ?? "ask",
    identity: prefs?.identity ?? "both",
    readOnly: prefs?.readOnly ?? false,
    documentIds: prefs?.documentIds ?? null,
  };
}
export function supervisor(a: Actor) {
  if (!a.admin) throw new Problem(403, "只有管理员可以进行这项操作");
}
export function signInAddress(name: string) {
  return `${name.toLowerCase()}@superchat.invalid`;
}

export async function actorFor(db: Executor, userId: string, orgId?: string, lock = false): Promise<Actor> {
  const q = db
    .select({
      orgId: t.scPeople.orgId,
      userId: t.scPeople.userId,
      role: t.organizationMembers.role,
      name: t.users.name,
      login: t.organizationMembers.handle,
      mustChange: t.scPeople.mustChange,
    })
    .from(t.scPeople)
    .innerJoin(
      t.organizationMembers,
      and(eq(t.scPeople.orgId, t.organizationMembers.orgId), eq(t.scPeople.userId, t.organizationMembers.userId)),
    )
    .innerJoin(t.users, eq(t.scPeople.userId, t.users.id))
    .where(
      and(
        eq(t.scPeople.userId, userId),
        eq(t.scPeople.enabled, true),
        isNull(t.users.blockedAt),
        orgId ? eq(t.scPeople.orgId, orgId) : undefined,
      ),
    );
  const [row] = await (lock ? q.for("share") : q);
  if (!row) throw new Problem(401, "登录已失效，请重新登录", "session");
  return { ...row, login: row.login ?? "", admin: row.role === "owner" };
}
export async function roster(db: Executor, orgId: string, includeDisabled = false) {
  return db
    .select({
      id: t.scPeople.userId,
      name: t.users.name,
      login: t.organizationMembers.handle,
      title: t.scPeople.title,
      avatar: t.scPeople.avatar,
      admin: t.organizationMembers.role,
      enabled: t.scPeople.enabled,
    })
    .from(t.scPeople)
    .innerJoin(
      t.organizationMembers,
      and(eq(t.scPeople.orgId, t.organizationMembers.orgId), eq(t.scPeople.userId, t.organizationMembers.userId)),
    )
    .innerJoin(t.users, eq(t.scPeople.userId, t.users.id))
    .where(
      and(
        eq(t.scPeople.orgId, orgId),
        includeDisabled ? undefined : eq(t.scPeople.enabled, true),
        isNull(t.users.blockedAt),
      ),
    )
    .orderBy(t.scPeople.createdAt, t.users.id);
}
export async function audit(
  db: Executor,
  a: Pick<Actor, "orgId" | "userId">,
  action: string,
  targetType: string,
  targetId: string,
  details: Record<string, unknown> = {},
) {
  await db.insert(t.auditLog).values({
    orgId: a.orgId,
    actorType: "person",
    actorId: a.userId,
    action: `superchat.${action}`,
    targetType,
    targetId,
    details,
  });
}
export function unique<T>(xs: T[]) {
  return [...new Set(xs)];
}
export async function memberOf(db: Executor, a: Actor, channelId: string, lock = false) {
  const q = db
    .select({
      id: t.scRooms.channelId,
      createdBy: t.channels.createdByUserId,
      kind: t.channels.kind,
      agentId: t.scRooms.assistantId,
      proactive: t.scRooms.proactive,
    })
    .from(t.scRooms)
    .innerJoin(t.channels, and(eq(t.channels.id, t.scRooms.channelId), eq(t.channels.orgId, t.scRooms.orgId)))
    .innerJoin(
      t.channelMembers,
      and(eq(t.channelMembers.channelId, t.channels.id), eq(t.channelMembers.orgId, t.channels.orgId)),
    )
    .where(
      and(
        eq(t.scRooms.orgId, a.orgId),
        eq(t.scRooms.channelId, channelId),
        eq(t.channelMembers.userId, a.userId),
        isNull(t.channels.deletedAt),
        isNull(t.channels.archivedAt),
      ),
    );
  const [row] = await (lock ? q.for("share") : q);
  return requireValue(row, "无法访问这个会话");
}
export type AgentCursor = { kind: Tool["kind"]; version: number; block: string; offset: number; length: number };
export type Signal = {
  orgId: string;
  cursor?: AgentCursor;
  users?: string[];
  room?: string;
  file?: string;
  scope: "workspace" | "room" | "file" | "notify" | "session" | "tools";
};
export type Publish = (event: Signal) => void;
export const none: Publish = () => {};
