import { and, type Database, desc, type Executor, eq, inArray, isNull, schema as t } from "@agenteschat/db";
import { gridTarget } from "@agenteschat/live/spreadsheet";
import { z } from "zod";
import { type Actor, actorFor, audit, Problem, requireValue, userKey, uuid } from "./core";
import { allow, audience, type FileMeta, fullFile, role } from "./documents";
import { noteAnchor } from "./note-ranges";
import { unpack } from "./text";
import { gridAnchor, gridBook } from "./workbook";

const range = z.object({
  block: z.string().min(1).max(40),
  through: z.string().min(1).max(40).optional(),
  offset: z.number().int().min(0),
  text: z.string().min(1).max(10000),
  expected: z.string().min(1).max(10000),
});
export const commentInput = z
  .object({
    body: z.string().trim().min(1).max(3000),
    range: range.optional(),
    parentId: z.uuid().optional(),
    recipientId: userKey.optional(),
  })
  .refine((x) => Boolean(x.parentId) !== Boolean(x.range), "请选择原文或回复对象");
export type Note = typeof t.scComments.$inferSelect;
export async function accessible(tx: Executor, orgId: string, file: FileMeta, userId: string) {
  if (role(file, userId) === "none") return false;
  try {
    await actorFor(tx, userId, orgId, true);
    return true;
  } catch (e) {
    if (e instanceof Problem && e.status === 401) return false;
    throw e;
  }
}
export async function checkRecipient(tx: Executor, orgId: string, file: FileMeta, userId: string) {
  if (!(await accessible(tx, orgId, file, userId)))
    throw new Problem(403, "接收人无法查看这篇文档，请更换接收人或先处理权限", "recipient");
}
export async function commentFor(tx: Executor, orgId: string, fileId: string, requestId: string) {
  const [row] = await tx
    .select()
    .from(t.scComments)
    .where(and(eq(t.scComments.orgId, orgId), eq(t.scComments.fileId, fileId), eq(t.scComments.requestId, requestId)));
  return row;
}
export async function alert(tx: Executor, n: Note) {
  if (!n.recipientId) return;
  await tx
    .insert(t.notifications)
    .values({
      id: n.id,
      orgId: n.orgId,
      userId: n.recipientId,
      kind: n.parentId ? "sc.reply" : "sc.mention",
      groupKey: `sc:comment:${n.id}`,
      actors: [n.agentId ? { type: "agent", id: n.agentId } : { type: "user", id: n.userId }],
      source: { fileId: n.fileId, threadId: n.parentId ?? n.id, commentId: n.id },
      latest: {},
      alertedAt: new Date(),
    })
    .onConflictDoNothing();
}
export async function addComment(db: Database, a: Actor, fileId: string, input: z.infer<typeof commentInput>) {
  return db.transaction((tx) => addCommentIn(tx, a, fileId, input));
}
export async function addCommentIn(
  tx: Executor,
  a: Actor,
  fileId: string,
  input: z.infer<typeof commentInput>,
  externalName?: string,
) {
  const file = await fullFile(tx, a, fileId, true);
  allow(file, a.userId, "comment");
  let anchor: t.ScAnchor | undefined;
  let recipientId = input.recipientId;
  if (input.parentId) {
    const [thread] = await tx
      .select()
      .from(t.scComments)
      .where(
        and(
          eq(t.scComments.orgId, a.orgId),
          eq(t.scComments.fileId, fileId),
          eq(t.scComments.id, input.parentId),
          isNull(t.scComments.parentId),
        ),
      );
    if (!thread) throw new Problem(404, "找不到这条讨论");
    if (thread.resolved) throw new Problem(409, "这条讨论已解决，请先重新打开");
    const other = thread.userId !== a.userId ? thread.userId : thread.recipientId;
    if (!recipientId && other && other !== a.userId && (await accessible(tx, a.orgId, file, other)))
      recipientId = other;
  } else {
    const r = requireValue(input.range, "请选择一段原文", 400);
    const doc = unpack(file.state);
    try {
      if (file.kind !== "document") {
        const book = gridBook(doc);
        const cell = gridTarget(book, r.block);
        if (!cell || r.through || r.text !== r.expected || r.offset !== 0) throw new Problem(409, "请选择完整单元格");
        anchor = gridAnchor(book, cell.sheet.name, cell.cell, r.expected);
      } else {
        anchor = noteAnchor(doc, file.order, r);
      }
    } finally {
      doc.destroy();
    }
  }
  if (recipientId) await checkRecipient(tx, a.orgId, file, recipientId);
  const [row] = await tx
    .insert(t.scComments)
    .values({
      id: uuid(),
      orgId: a.orgId,
      fileId,
      userId: a.userId,
      parentId: input.parentId,
      externalName,
      body: input.body,
      recipientId,
      anchor,
    })
    .returning();
  const note = requireValue(row);
  await alert(tx, note);
  await audit(tx, a, input.parentId ? "file.reply" : "file.comment", "document", fileId, {
    comment: note.id,
    externalName,
    recipientId,
  });
  return { id: note.id, users: audience(file), recipientId };
}
export async function resolveThread(db: Database, a: Actor, fileId: string, id: string, resolved: boolean) {
  return db.transaction(async (tx) => {
    const f = await fullFile(tx, a, fileId, true);
    allow(f, a.userId, "comment");
    const [row] = await tx
      .update(t.scComments)
      .set({ resolved })
      .where(
        and(
          eq(t.scComments.orgId, a.orgId),
          eq(t.scComments.fileId, fileId),
          eq(t.scComments.id, id),
          isNull(t.scComments.parentId),
        ),
      )
      .returning({ id: t.scComments.id });
    requireValue(row);
    await audit(tx, a, resolved ? "file.resolve" : "file.reopen", "document", fileId, { comment: id });
    return audience(f);
  });
}
export async function notifications(
  db: Executor,
  a: Actor,
  files: { id: string; title: string }[],
  rooms: { id: string; name: string }[],
) {
  const rows = await db
    .select()
    .from(t.notifications)
    .where(
      and(
        eq(t.notifications.orgId, a.orgId),
        eq(t.notifications.userId, a.userId),
        inArray(t.notifications.kind, ["sc.reply", "sc.mention", "sc.chat"]),
        isNull(t.notifications.doneAt),
      ),
    )
    .orderBy(desc(t.notifications.createdAt), desc(t.notifications.id))
    .limit(100);
  const titles = new Map(files.map((f) => [f.id, f.title]));
  const conversations = new Map(rooms.map((f) => [f.id, f.name]));
  const comments = rows.filter((row) => titles.has(String(row.source.fileId))).map((row) => row.id);
  const text = comments.length
    ? await db
        .select({
          id: t.scComments.id,
          person: t.scComments.userId,
          body: t.scComments.body,
          identity: t.scComments.identity,
          agentId: t.scComments.agentId,
          agentKind: t.scAssistants.kind,
        })
        .from(t.scComments)
        .leftJoin(
          t.scAssistants,
          and(eq(t.scAssistants.orgId, t.scComments.orgId), eq(t.scAssistants.agentId, t.scComments.agentId)),
        )
        .where(
          and(
            eq(t.scComments.orgId, a.orgId),
            eq(t.scComments.recipientId, a.userId),
            inArray(t.scComments.id, comments),
          ),
        )
    : [];
  const byId = new Map(text.map((row) => [row.id, row]));
  return rows.map((row) => {
    const common = { id: row.id, createdAt: row.createdAt, read: !!row.readAt };
    if (row.kind === "sc.chat") {
      const room = String(row.source.room);
      if (conversations.has(room))
        return {
          ...common,
          kind: "chat",
          person: row.actors[0]?.id,
          room,
          messageId: String(row.source.messageId),
          title: conversations.get(room),
        };
    } else {
      const file = String(row.source.fileId);
      const note = byId.get(row.id);
      if (note && titles.has(file))
        return {
          ...common,
          kind: row.kind === "sc.reply" ? "reply" : "mention",
          file,
          title: titles.get(file),
          thread: String(row.source.threadId),
          ...note,
        };
    }
    return { ...common, kind: "denied" };
  });
}
export async function markNotification(db: Executor, a: Actor, id: string) {
  const [row] = await db
    .update(t.notifications)
    .set({ readAt: new Date() })
    .where(and(eq(t.notifications.orgId, a.orgId), eq(t.notifications.userId, a.userId), eq(t.notifications.id, id)))
    .returning({ id: t.notifications.id });
  return requireValue(row);
}
