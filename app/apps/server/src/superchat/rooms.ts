import { and, type Database, type Executor, eq, inArray, isNull, or, sql, schema as t } from "@agenteschat/db";
import { toolFor, toolNames } from "./accounts";
import { notifications } from "./comments";
import { type Actor, audit, defaults, memberOf, Problem, requireValue, roster, type Tool, unique, uuid } from "./core";
import { filesFor } from "./documents";

export async function newRoom(
  tx: Executor,
  a: Actor,
  params: { members?: string[]; name?: string; assistantId?: string; icon?: string },
) {
  const orgId = a.orgId,
    id = uuid();
  const members = unique([a.userId, ...(params.members ?? [])]);
  const named = !!params.name?.trim(),
    assistantId = params.assistantId;
  if (assistantId) {
    if (named || members.length !== 1) throw new Problem(400, "个人助手私聊只能由本人打开");
    await toolFor(tx, a, assistantId);
  } else if (members.length < 2 || (!named && members.length !== 2))
    throw new Problem(400, "请为群组命名，并至少选择一名同事");
  const valid = await tx
    .select({ user: t.scPeople.userId })
    .from(t.scPeople)
    .where(and(eq(t.scPeople.orgId, orgId), eq(t.scPeople.enabled, true), inArray(t.scPeople.userId, members)));
  if (valid.length !== members.length) throw new Problem(400, "成员已变更，请重新选择");
  const dmKey = named
    ? null
    : [...members.map((uid) => `u:${uid}`), ...(assistantId ? [`a:${assistantId}`] : [])].sort().join("|");
  const name = params.name?.trim() || `dm-${id}`;
  const [created] = await tx
    .insert(t.channels)
    .values({
      orgId,
      id,
      name,
      visibility: "private",
      kind: named ? "channel" : "dm",
      dmKey,
      createdByUserId: a.userId,
    })
    .onConflictDoNothing()
    .returning({ id: t.channels.id });
  if (!created) {
    if (!dmKey) throw new Problem(409, "这个群名已经存在，请更换名称");
    const [row] = await tx
      .select({ id: t.channels.id })
      .from(t.channels)
      .where(and(eq(t.channels.orgId, orgId), eq(t.channels.dmKey, dmKey)));
    const existing = requireValue(row).id;
    await memberOf(tx, a, existing);
    return existing;
  }
  await tx.insert(t.channelMembers).values(members.map((userId) => ({ orgId, userId, channelId: id })));
  if (assistantId)
    await tx.insert(t.channelMembers).values({ orgId, channelId: id, agentId: assistantId, autoReply: true });
  await tx
    .insert(t.scRooms)
    .values({ orgId, channelId: id, icon: params.icon ?? (named ? "group" : "person"), assistantId });
  await audit(tx, a, named ? "room.create" : "room.dm", "channel", id);
  return id;
}
export async function changeMode(db: Database, a: Actor, id: string, proactive: boolean) {
  return db.transaction(async (tx) => {
    const room = await memberOf(tx, a, id);
    if (room.kind !== "channel" || (!a.admin && room.createdBy !== a.userId))
      throw new Problem(403, "只有群主或管理员能设置群助手");
    await tx
      .update(t.scRooms)
      .set({ proactive })
      .where(and(eq(t.scRooms.orgId, a.orgId), eq(t.scRooms.channelId, id)));
    await audit(tx, a, "room.proactive", "channel", id, { proactive });
  });
}
export async function roomMembers(tx: Executor, orgId: string, channelId: string) {
  const rows = await tx
    .select({ userId: t.channelMembers.userId })
    .from(t.channelMembers)
    .where(and(eq(t.channelMembers.channelId, channelId), eq(t.channelMembers.orgId, orgId)));
  return rows.flatMap((x) => (x.userId ? [x.userId] : []));
}
export async function markRead(db: Database, a: Actor, id: string, messageId: string) {
  await db.transaction(async (tx) => {
    await memberOf(tx, a, id);
    const [last] = await tx
      .select({ at: t.messages.createdAt })
      .from(t.messages)
      .where(and(eq(t.messages.orgId, a.orgId), eq(t.messages.channelId, id), eq(t.messages.id, messageId)));
    const at = requireValue(last).at;
    await tx
      .insert(t.channelReads)
      .values({ orgId: a.orgId, userId: a.userId, channelId: id, lastReadAt: at, seenAt: at })
      .onConflictDoUpdate({
        target: [t.channelReads.channelId, t.channelReads.userId],
        set: {
          lastReadAt: sql`greatest(${t.channelReads.lastReadAt},excluded.last_read_at)`,
          seenAt: sql`greatest(${t.channelReads.seenAt},excluded.seen_at)`,
        },
      });
  });
}
type People = Awaited<ReturnType<typeof roster>>;
export async function roomsFor(db: Executor, a: Actor, people: People, channelId?: string) {
  const ch = t.channels,
    sc = t.scRooms;
  const match = sql`m.org_id = ${sc.orgId} AND m.channel_id = ${sc.channelId} AND m.deleted_at IS NULL`;
  const rows = await db
    .select({
      id: sc.channelId,
      name: ch.name,
      icon: sc.icon,
      agentId: sc.assistantId,
      proactive: sc.proactive,
      kind: ch.kind,
      owner: ch.createdByUserId,
      created: sc.createdAt,
      members: sql<
        string[]
      >`ARRAY(SELECT cm.user_id FROM channel_members cm WHERE cm.org_id = ${sc.orgId} AND cm.channel_id = ${sc.channelId} AND cm.user_id IS NOT NULL)`,
      last: sql<{
        id: string;
        by: string;
        text: string;
        created: string;
      } | null>`(SELECT json_build_object('id',m.id,'by',m.author_user_id,'text',left(m.body,120),'created',m.created_at)
     FROM messages m WHERE ${match} ORDER BY m.id DESC LIMIT 1)`,
      unread: sql<number>`(SELECT count(*)::int FROM messages m WHERE ${match} AND m.author_user_id IS DISTINCT FROM ${a.userId} AND m.created_at>coalesce(${t.channelReads.lastReadAt},'-infinity'::timestamptz))`,
    })
    .from(sc)
    .innerJoin(ch, and(eq(ch.orgId, sc.orgId), eq(ch.id, sc.channelId)))
    .innerJoin(
      t.channelMembers,
      and(
        eq(t.channelMembers.orgId, sc.orgId),
        eq(t.channelMembers.channelId, sc.channelId),
        eq(t.channelMembers.userId, a.userId),
      ),
    )
    .leftJoin(
      t.channelReads,
      and(
        eq(t.channelReads.orgId, sc.orgId),
        eq(t.channelReads.channelId, sc.channelId),
        eq(t.channelReads.userId, a.userId),
      ),
    )
    .where(
      and(
        eq(sc.orgId, a.orgId),
        channelId ? eq(sc.channelId, channelId) : undefined,
        isNull(ch.archivedAt),
        isNull(ch.deletedAt),
      ),
    );
  const map = new Map(people.map((p) => [p.id, p.name]));
  const agents = await db
    .select({ id: t.scAssistants.agentId, kind: t.scAssistants.kind })
    .from(t.scAssistants)
    .where(
      and(eq(t.scAssistants.orgId, a.orgId), or(eq(t.scAssistants.owner, a.userId), isNull(t.scAssistants.owner))),
    );
  function display(r: (typeof rows)[number]) {
    if (r.kind !== "dm") return r.name;
    if (r.agentId) {
      const tool = agents.find((x) => x.id === r.agentId);
      return tool ? toolNames[tool.kind] : "个人助手";
    }
    return map.get(r.members.find((m) => m !== a.userId) ?? "") ?? "已停用的同事";
  }
  return rows
    .map((r) => ({ ...r, name: display(r) }))
    .sort(
      (x, y) =>
        new Date(y.last?.created ?? y.created).getTime() - new Date(x.last?.created ?? x.created).getTime() ||
        x.id.localeCompare(y.id),
    );
}
export type Online = (tool: Tool) => boolean;
export async function toolsFor(db: Executor, a: Actor, online: Online) {
  const q = await db
    .select({
      tool: t.scAssistants,
      mode: t.agents.audienceMode,
      ids: t.agents.audienceUserIds,
      prefs: t.scPeople.official,
    })
    .from(t.scAssistants)
    .innerJoin(t.agents, and(eq(t.agents.orgId, t.scAssistants.orgId), eq(t.agents.id, t.scAssistants.agentId)))
    .innerJoin(t.scPeople, and(eq(t.scPeople.orgId, t.scAssistants.orgId), eq(t.scPeople.userId, a.userId)))
    .where(
      and(
        eq(t.scAssistants.orgId, a.orgId),
        or(eq(t.scAssistants.owner, a.userId), isNull(t.scAssistants.owner)),
        isNull(t.agents.deletedAt),
      ),
    );
  return q
    .map(({ tool, mode, ids, prefs }) => ({
      id: tool.agentId,
      kind: tool.kind,
      name: toolNames[tool.kind],
      online: online(tool),
      allowed: !!tool.owner || mode === "everyone" || ids.includes(a.userId),
      access: a.admin && !tool.owner ? (mode === "everyone" ? null : ids) : undefined,
      paired: !!tool.deviceHash,
      device: tool.deviceName,
      pairedAt: tool.pairedAt,
      ...defaults(tool.owner ? tool.prefs : prefs),
    }))
    .sort((x, y) => ["official", "codex", "claude"].indexOf(x.kind) - ["official", "codex", "claude"].indexOf(y.kind));
}
export async function workspace(db: Database, a: Actor, online: Online) {
  const [org] = await db
    .select({ name: t.organizations.name })
    .from(t.organizations)
    .where(eq(t.organizations.id, a.orgId));
  const people = await roster(db, a.orgId, a.admin);
  const [rooms, files, tools] = await Promise.all([roomsFor(db, a, people), filesFor(db, a), toolsFor(db, a, online)]);
  const inbox = await notifications(db, a, files, rooms);
  return { me: a, company: requireValue(org).name, people, rooms, files, tools, inbox };
}
