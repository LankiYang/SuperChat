import { and, type Database, desc, type Executor, eq, inArray, isNull, lt, schema as t } from "@agenteschat/db";
import type { z } from "zod";
import { toolFor, toolNames } from "./accounts";
import {
  type Actor,
  actorFor,
  audit,
  memberOf,
  type messageInput,
  Problem,
  type RequestRow,
  requireValue,
  roster,
  unique,
  uuid,
} from "./core";
import { filesFor } from "./documents";
import { type Online, roomMembers } from "./rooms";

export const assistantMention = /^@(超信助手|Codex|Claude(?:\s+Code)?)(?=$|[\s，,：:])/iu;
function detected(text: string) {
  const s = text.match(assistantMention)?.[1]?.toLowerCase();
  return !s ? null : s === "codex" ? "codex" : s.startsWith("claude") ? "claude" : "official";
}
export const offlineMessage = "当前 Agent 离线，请在电脑上连接后重新发送。不会排队或自动切换。";
export async function toolByKind(tx: Executor, a: Actor, kind: "codex" | "claude" | "official") {
  const [row] = await tx
    .select({ id: t.scAssistants.agentId })
    .from(t.scAssistants)
    .where(
      and(
        eq(t.scAssistants.orgId, a.orgId),
        eq(t.scAssistants.kind, kind),
        kind === "official" ? isNull(t.scAssistants.owner) : eq(t.scAssistants.owner, a.userId),
      ),
    );
  return requireValue(row, "助手不可用", 403).id;
}
type ChatInput = z.infer<typeof messageInput>;
async function calledTool(tx: Executor, a: Actor, room: Awaited<ReturnType<typeof memberOf>>, input: ChatInput) {
  const kind = detected(input.text);
  if (room.agentId && input.assistantId && room.agentId !== input.assistantId)
    throw new Problem(403, "请在对应助手的私聊里发起");
  const direct = room.agentId ?? input.assistantId;
  if (direct || kind) {
    const id = direct ?? (await toolByKind(tx, a, requireValue(kind)));
    const tool = await toolFor(tx, a, id, true);
    if (kind && kind !== tool.item.kind) throw new Problem(400, "正文中的助手与选择的助手不一致");
    return { ...tool, proactive: false };
  }
  if (room.proactive && /《[^》]+》/.test(input.text) && /(?:改成|改为|替换为|调整为)/.test(input.text)) {
    try {
      const id = await toolByKind(tx, a, "official");
      const tool = await toolFor(tx, a, id, true);
      return { ...tool, proactive: true };
    } catch (err) {
      if (!(err instanceof Problem) || err.status !== 403) throw err;
    }
  }
  return null;
}
async function mentions(tx: Executor, a: Actor, room: string, text: string) {
  if (!text.includes("@")) return [];
  const members = new Set(await roomMembers(tx, a.orgId, room));
  const people = (await roster(tx, a.orgId)).filter((p) => members.has(p.id));
  const result: string[] = [];
  for (const m of text.matchAll(/(?<![A-Za-z0-9._+-])@([^\s@,，。!！：:;；?？、（）()]+)/gu)) {
    const raw = m[0].slice(1).replace(/\.+$/u, "");
    const match = people.filter((p) => p.name === raw || p.login === raw.toLowerCase());
    if (match.length > 1) throw new Problem(400, "群里有同名同事，请使用 @账号");
    if (match[0] && match[0].id !== a.userId) result.push(match[0].id);
  }
  return unique(result);
}
export async function send(db: Database, a: Actor, input: ChatInput, online: Online) {
  return db.transaction(async (tx) => {
    const { orgId, userId } = a,
      { clientId, channelId, quoteId, text } = input;
    await actorFor(tx, userId, orgId, true);
    const room = await memberOf(tx, a, channelId, true);
    const messageId = uuid();
    const [reservation] = await tx
      .insert(t.messageClientIds)
      .values({ orgId, userId, clientId, messageId })
      .onConflictDoNothing()
      .returning();
    if (!reservation) {
      const [existing] = await tx
        .select({ id: t.messages.id, room: t.messages.channelId, meta: t.messages.meta, body: t.messages.body })
        .from(t.messageClientIds)
        .innerJoin(
          t.messages,
          and(eq(t.messages.orgId, t.messageClientIds.orgId), eq(t.messages.id, t.messageClientIds.messageId)),
        )
        .where(
          and(
            eq(t.messageClientIds.orgId, orgId),
            eq(t.messageClientIds.userId, userId),
            eq(t.messageClientIds.clientId, clientId),
          ),
        );
      if (
        !existing ||
        existing.room !== channelId ||
        existing.body !== text ||
        existing.meta.selection !== input.selection ||
        (input.selection && existing.meta.fileId !== input.fileId)
      )
        throw new Problem(409, "这次发送已经处理过，请勿使用相同编号提交新消息");
      return {
        messageId: existing.id,
        requestId: existing.meta.requestId as string | undefined,
        start: false,
        duplicate: true,
      };
    }
    let attached = input.fileId;
    if (quoteId) {
      const [quote] = await tx
        .select({ meta: t.messages.meta })
        .from(t.messages)
        .where(
          and(
            eq(t.messages.orgId, orgId),
            eq(t.messages.channelId, channelId),
            eq(t.messages.id, quoteId),
            isNull(t.messages.deletedAt),
          ),
        );
      if (!quote) throw new Problem(404, "引用的消息不可用");
      if (
        !attached &&
        typeof quote.meta.fileId === "string" &&
        (await filesFor(tx, a, { id: quote.meta.fileId })).length
      )
        attached = quote.meta.fileId;
    }
    if (attached && !(await filesFor(tx, a, { id: attached })).length) throw new Problem(403, "无法引用这份文档");
    const tool = await calledTool(tx, a, room, input);
    if (input.selection && (!tool || !input.fileId || !room.agentId))
      throw new Problem(400, "选区仅可随指定文件发送到助手私聊");
    const requestId = tool ? uuid() : undefined;
    const people = tool ? [] : await mentions(tx, a, channelId, text);
    const agentId = tool?.item.agentId;
    const createdAt = new Date();
    await tx.insert(t.messages).values({
      orgId,
      channelId,
      id: messageId,
      body: text,
      authorType: "person",
      authorUserId: userId,
      createdAt,
      origin: "app",
      mentionedAgentIds: agentId ? [agentId] : [],
      mentionedUserIds: people,
      meta: { quoteId, fileId: attached, requestId, selection: input.selection },
    });
    let start = false;
    if (tool && requestId && agentId) {
      start = online(tool.item);
      const mode = tool.proactive ? "ask" : tool.settings.mode;
      await tx.insert(t.scRequests).values({
        id: requestId,
        orgId,
        channelId,
        messageId,
        userId,
        agentId,
        mode,
        identity: tool.settings.identity,
        source: text,
        fileId: attached,
        plan: input.contextFileId && !attached ? { contextFileId: input.contextFileId } : {},
        status: start ? "planning" : "offline",
        problem: start ? "" : offlineMessage,
      });
      await audit(tx, a, start ? "request.create" : "request.offline", "request", requestId, {
        agentId,
        mode,
        channelId,
      });
    }
    if (people.length)
      await tx.insert(t.notifications).values(
        people.map((recipient) => ({
          orgId,
          userId: recipient,
          kind: "sc.chat",
          groupKey: `sc:chat:${messageId}:${recipient}`,
          actors: [{ type: "user" as const, id: userId }],
          source: { room: channelId, messageId },
          alertedAt: createdAt,
        })),
      );
    return { messageId, requestId, start, duplicate: false };
  });
}

export type VisibleFile = Awaited<ReturnType<typeof filesFor>>[number];
export async function present(tx: Executor, a: Actor, list: RequestRow[], visible: VisibleFile[]) {
  if (!list.length) return new Map();
  const files = new Map(visible.map((f) => [f.id, f]));
  const ids = list.map((x) => x.id);
  const [changes, notes, agents] = await Promise.all([
    tx
      .select({ request: t.scChanges.requestId, version: t.scChanges.version })
      .from(t.scChanges)
      .where(and(eq(t.scChanges.orgId, a.orgId), inArray(t.scChanges.requestId, ids))),
    tx
      .select({ request: t.scComments.requestId, id: t.scComments.id })
      .from(t.scComments)
      .where(and(eq(t.scComments.orgId, a.orgId), inArray(t.scComments.requestId, ids))),
    tx
      .select({ id: t.scAssistants.agentId, kind: t.scAssistants.kind })
      .from(t.scAssistants)
      .where(
        and(eq(t.scAssistants.orgId, a.orgId), inArray(t.scAssistants.agentId, unique(list.map((r) => r.agentId)))),
      ),
  ]);
  const tools = new Map(agents.map((v) => [v.id, v.kind]));
  const versions = new Map(changes.map((v) => [v.request, v.version]));
  const threads = new Map(notes.map((v) => [v.request, v.id]));
  const allowedPeople = list.some((r) => r.status === "person" && r.userId === a.userId)
    ? new Set((await roster(tx, a.orgId)).map((p) => p.id))
    : null;
  return new Map(
    list.map((r) => {
      const mine = r.userId === a.userId;
      const file = r.fileId ? files.get(r.fileId) : undefined;
      const restricted = (!!r.fileId && !file) || (!r.plan.edited && !!r.plan.sources?.some((id) => !files.has(id)));
      const kind = tools.get(r.agentId) ?? "official";
      const common = {
        id: r.id,
        owner: r.userId,
        mine,
        status: r.status,
        agent: toolNames[kind],
        kind,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
        restricted,
      };
      const answered = !!r.plan.answer && r.status === "done";
      if (!mine && !answered && (!file || !r.plan.edited)) return [r.id, common] as const;
      const owner = mine
        ? { revision: r.revision, mode: r.mode, problem: restricted ? "你已无权查看这份文档" : r.problem }
        : undefined;
      if (restricted) return [r.id, { ...common, ...owner }] as const;
      const p = r.plan;
      const choices = mine
        ? p.choices?.filter((x) =>
            r.status === "person" ? allowedPeople?.has(x.id) : r.status === "which" ? files.has(x.id) : !!file,
          )
        : undefined;
      const plan =
        file || p.answer || p.steps?.length
          ? {
              title: file?.title ?? "",
              space: file?.space ?? "",
              answer: p.answer,
              steps: mine ? p.steps : undefined,
              run: mine ? p.run : undefined,
              patch: p.patch,
              grid: p.grid,
              revertedVersion: p.revertedVersion,
              canRevert: !!(
                mine &&
                file &&
                file.role === "edit" &&
                r.status === "done" &&
                p.edited &&
                (p.patch || p.grid) &&
                !p.revertedVersion &&
                (p.patch ?? p.grid)?.base === file.version - 1
              ),
              needle: p.needle,
              replacement: p.replacement,
              block: p.block,
              line: p.line,
              name: p.name,
              personId: p.personId,
              who: p.who,
              note: p.note,
              identity: r.identity,
              edited: p.edited,
              commented: p.commented,
              notified: p.notified,
              offset: p.where,
              usage: mine ? p.usage : undefined,
            }
          : undefined;
      return [
        r.id,
        {
          ...common,
          ...owner,
          fileId: file?.id,
          plan,
          choices,
          version: versions.get(r.id),
          thread: threads.get(r.id),
        },
      ] as const;
    }),
  );
}
export async function history(
  db: Database,
  a: Actor,
  id: string,
  options: { before?: string; limit?: number; ids?: string[] } = {},
) {
  await memberOf(db, a, id);
  const limit = Math.min(100, Math.max(1, options.ids?.length ?? options.limit ?? 60));
  const orgId = a.orgId;
  const scope = and(eq(t.messages.orgId, orgId), eq(t.messages.channelId, id), isNull(t.messages.deletedAt));
  const page = await db
    .select()
    .from(t.messages)
    .where(
      and(
        scope,
        options.before ? lt(t.messages.id, options.before) : undefined,
        options.ids ? inArray(t.messages.id, options.ids) : undefined,
      ),
    )
    .orderBy(desc(t.messages.id))
    .limit(limit + 1);
  const more = page.length > limit;
  const rows = page.slice(0, limit).reverse();
  if (!rows.length) return { messages: [], more: false };
  const ids = rows.map((row) => row.id);
  const quotes = unique(rows.flatMap((row) => (typeof row.meta.quoteId === "string" ? [row.meta.quoteId] : [])));
  const [jobs, files, refs] = await Promise.all([
    db
      .select()
      .from(t.scRequests)
      .where(and(eq(t.scRequests.orgId, orgId), eq(t.scRequests.channelId, id), inArray(t.scRequests.messageId, ids))),
    filesFor(db, a),
    quotes.length
      ? db
          .select({ id: t.messages.id, body: t.messages.body, userId: t.messages.authorUserId })
          .from(t.messages)
          .where(and(scope, inArray(t.messages.id, quotes)))
      : [],
  ]);
  const cards = await present(db, a, jobs, files);
  const map = new Map(refs.map((q) => [q.id, { ...q, body: q.body.slice(0, 180) }]));
  const byId = new Map(files.map((x) => [x.id, x]));
  const messages = rows.map((r) => ({
    id: r.id,
    createdAt: r.createdAt,
    body: r.body,
    userId: r.authorUserId,
    quote: map.get(String(r.meta.quoteId)),
    file: byId.get(String(r.meta.fileId)),
    request: cards.get(String(r.meta.requestId)),
  }));
  return { messages, more };
}
