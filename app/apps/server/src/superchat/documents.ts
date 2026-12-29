import {
  and,
  arrayContains,
  type Database,
  desc,
  type Executor,
  eq,
  inArray,
  isNull,
  or,
  sql,
  schema as t,
} from "@agenteschat/db";
import { gridTarget, type SuperFileKind } from "@agenteschat/live/spreadsheet";
import type { Doc } from "yjs";
import { z } from "zod";
import { compose, composeInput } from "./compose";
import { type Actor, actorFor, audit, type FileRole, Problem, roleInput, unique, userKey, uuid } from "./core";
import { notePosition } from "./note-ranges";
import { applyGrid, findSheet, gridConflict, gridInput } from "./sheet-edits";
import {
  addLine,
  editLine,
  formatBlock,
  initial,
  type Line,
  linesOf,
  markdownLine,
  pack,
  removeLine,
  unpack,
} from "./text";
import { gridBook, gridExcerpt, gridPosition, gridUpload, initialBook } from "./workbook";

const title = z.string().trim().min(1).max(150);
const para = z.string().max(10000);
const block = z.string().regex(/^[\da-z_-]{1,40}$/i);
export const newFile = z.object({
  kind: z.enum(["document", "sheet", "base"]).optional(),
  sample: z.boolean().optional(),
  upload: gridUpload.optional(),
  title,
  space: z.string().trim().min(1).max(60).default("我的文档"),
  lines: z.array(para).max(500).default([""]),
});
export const editInput = z.discriminatedUnion("op", [
  gridInput,
  composeInput,
  z.object({ op: z.literal("edit"), id: block, expected: para, text: para }),
  z.object({ op: z.literal("delete"), id: block, expected: para }),
  z.object({ op: z.literal("insert"), after: block.optional(), text: para }),
  z.object({
    op: z.literal("format"),
    id: block,
    version: z.number().int().positive(),
    level: z.number().int().min(0).max(4),
    list: z.enum(["bullet", "ordered"]).optional(),
  }),
  z.object({ op: z.literal("drag"), id: block, version: z.number().int().positive(), to: block }),
  z.object({
    op: z.literal("move"),
    id: block,
    version: z.number().int().positive(),
    delta: z.union([z.literal(1), z.literal(-1)]),
  }),
  z.object({ op: z.literal("rename"), expected: title, title }),
]);
export const shareInput = z.object({ userId: userKey, role: roleInput });
const columns = {
  kind: sql<SuperFileKind>`case when ${t.artifacts.kind} = 'spreadsheet' then case when ${t.liveDocs.preview}->>'kind' = 'base' then 'base' else 'sheet' end else 'document' end`.as(
    "sc_kind",
  ),
  id: t.artifacts.id,
  title: t.artifacts.title,
  owner: t.artifacts.createdById,
  viewers: t.artifacts.shareUserIds,
  editors: t.artifacts.editorUserIds,
  commenters: t.scFiles.commenterIds,
  space: t.scFiles.space,
  version: t.scFiles.version,
  updatedAt: t.artifacts.updatedAt,
};
export type FileMeta = {
  kind: SuperFileKind;
  id: string;
  title: string;
  owner: string;
  viewers: string[];
  editors: string[];
  commenters: string[];
  space: string;
  version: number;
  updatedAt: Date;
};
export function role(file: FileMeta, userId: string): FileRole {
  if (file.owner === userId) return "edit";
  if (!file.viewers.includes(userId)) return "none";
  return file.editors.includes(userId) ? "edit" : file.commenters.includes(userId) ? "comment" : "read";
}
export function audience(file: FileMeta) {
  return unique([file.owner, ...file.viewers]);
}
export function summary(f: FileMeta, userId: string) {
  const { id, title, owner, space, version, updatedAt } = f;
  return { kind: f.kind, id, title, owner, space, version, updatedAt, role: role(f, userId) };
}
const join = and(eq(t.scFiles.orgId, t.artifacts.orgId), eq(t.scFiles.fileId, t.artifacts.id));
export async function filesFor(db: Executor, a: Actor, match?: { title?: string; id?: string }) {
  const list = await db
    .select(columns)
    .from(t.scFiles)
    .innerJoin(t.artifacts, join)
    .innerJoin(t.liveDocs, and(eq(t.liveDocs.orgId, t.scFiles.orgId), eq(t.liveDocs.artifactId, t.scFiles.fileId)))
    .where(
      and(
        eq(t.scFiles.orgId, a.orgId),
        isNull(t.artifacts.deletedAt),
        match?.id ? eq(t.scFiles.fileId, match.id) : undefined,
        match?.title ? eq(t.artifacts.title, match.title) : undefined,
        or(eq(t.artifacts.createdById, a.userId), arrayContains(t.artifacts.shareUserIds, [a.userId])),
      ),
    )
    .orderBy(desc(t.artifacts.updatedAt), t.artifacts.id);
  return list.map((f) => summary(f, a.userId));
}
export async function fullFile(db: Executor, a: Actor, id: string, lock = false) {
  const q = db
    .select({ ...columns, order: t.scFiles.blockOrder, state: t.liveDocs.state, seq: t.liveDocs.headSeq })
    .from(t.scFiles)
    .innerJoin(t.artifacts, join)
    .innerJoin(t.liveDocs, and(eq(t.liveDocs.orgId, t.scFiles.orgId), eq(t.liveDocs.artifactId, t.scFiles.fileId)))
    .where(and(eq(t.scFiles.orgId, a.orgId), eq(t.scFiles.fileId, id), isNull(t.artifacts.deletedAt)));
  const [row] = await (lock ? q.for("update") : q);
  if (!row || role(row, a.userId) === "none") throw new Problem(403, "无法访问此文档，请联系文档所有者", "denied");
  return row;
}
export type FileRow = Awaited<ReturnType<typeof fullFile>>;
export function allow(file: FileMeta, userId: string, wants: "comment" | "edit") {
  const access = role(file, userId);
  if (access === "edit" || (wants === "comment" && access === "comment")) return;
  throw new Problem(403, wants === "edit" ? "没有文档编辑权限" : "没有文档评论权限", "denied");
}
export async function createFile(db: Executor, a: Actor, input: z.infer<typeof newFile>, custom?: Line[]) {
  const kind = input.kind ?? "document";
  if (input.upload && kind !== "sheet") throw new Problem(400, "文件只能导入电子表格");
  const book = kind === "document" ? undefined : await initialBook(kind, input.sample, input.upload);
  const lines = book ? [] : (custom ?? (input.lines.length ? input.lines : [""]).map((text) => markdownLine(text)));
  const id = uuid(),
    orgId = a.orgId;
  await db.insert(t.artifacts).values({
    orgId,
    id,
    kind: book ? "spreadsheet" : "document",
    title: input.title,
    excerpt:
      book?.excerpt ??
      lines
        .map((l) => l.text)
        .join("\n")
        .slice(0, 500),
    share: "people",
    editorsLimited: true,
    conversationEdits: false,
    agentBase: "none",
    createdByType: "person",
    createdById: a.userId,
    updatedByType: "person",
    updatedById: a.userId,
  });
  await db.insert(t.liveDocs).values({
    orgId,
    artifactId: id,
    kind: book ? "spreadsheet" : "document",
    preview: book ? { kind } : undefined,
    ...(book ? { state: book.state, stateBytes: book.stateBytes } : initial(lines)),
    editedAt: new Date(),
    editedByType: "person",
    editedById: a.userId,
  });
  await db.insert(t.scFiles).values({ orgId, fileId: id, space: input.space, blockOrder: lines.map((l) => l.id) });
  await audit(db, a, "file.create", "document", id);
  return id;
}
export async function share(tx: Executor, a: Actor, id: string, params: z.infer<typeof shareInput>) {
  const { userId, role: next } = params;
  const file = await fullFile(tx, a, id, true);
  if (file.owner !== a.userId) throw new Problem(403, "只有文档所有者可以管理权限");
  if (userId === file.owner) throw new Problem(400, "不能更改文档所有者的权限");
  if (next !== "none") await actorFor(tx, userId, a.orgId);
  function grant(ids: string[], include: boolean) {
    return include ? unique([...ids, userId]) : ids.filter((key) => key !== userId);
  }
  await tx
    .update(t.artifacts)
    .set({ shareUserIds: grant(file.viewers, next !== "none"), editorUserIds: grant(file.editors, next === "edit") })
    .where(and(eq(t.artifacts.orgId, a.orgId), eq(t.artifacts.id, id)));
  await tx
    .update(t.scFiles)
    .set({ commenterIds: grant(file.commenters, next === "comment") })
    .where(and(eq(t.scFiles.orgId, a.orgId), eq(t.scFiles.fileId, id)));
  await audit(tx, a, "file.share", "document", id, { userId, role: next });
  return unique([...audience(file), userId]);
}

type Change = {
  block: string;
  before: string | null;
  after: string | null;
  agentId?: string;
  requestId?: string;
  externalName?: string;
};
export async function save(tx: Executor, a: Actor, f: FileRow, doc: Doc, change: Change) {
  const ver = f.version + 1,
    now = new Date(),
    seq = f.seq + 1;
  const by = change.agentId ? "agent" : "person",
    who = change.agentId ?? a.userId;
  const excerpt =
    f.kind !== "document"
      ? gridExcerpt(gridBook(doc))
      : linesOf(doc, f.order)
          .map((l) => l.text)
          .join("\n")
          .slice(0, 500);
  await tx
    .update(t.liveDocs)
    .set({
      ...pack(doc),
      headSeq: seq,
      compactedSeq: seq,
      editedByType: by,
      editedById: who,
      editedAt: now,
      updatedAt: now,
    })
    .where(and(eq(t.liveDocs.orgId, a.orgId), eq(t.liveDocs.artifactId, f.id)));
  await tx
    .update(t.artifacts)
    .set({ title: f.title, excerpt, currentVersion: ver, updatedByType: by, updatedById: who, updatedAt: now })
    .where(and(eq(t.artifacts.orgId, a.orgId), eq(t.artifacts.id, f.id)));
  await tx
    .update(t.scFiles)
    .set({ blockOrder: f.order, version: ver })
    .where(and(eq(t.scFiles.orgId, a.orgId), eq(t.scFiles.fileId, f.id)));
  await tx.insert(t.scChanges).values({ orgId: a.orgId, fileId: f.id, userId: a.userId, ...change, version: ver });
  await audit(tx, a, "file.edit", "document", f.id, {
    agentId: change.agentId,
    externalName: change.externalName,
    requestId: change.requestId,
    version: ver,
    block: change.block,
  });
  return ver;
}
function conflict(): never {
  throw new Problem(409, "段落已被其他人修改，请对照最新内容再保存", "conflict");
}
export async function editFile(db: Database, a: Actor, id: string, input: z.infer<typeof editInput>) {
  return db.transaction(async (tx) => {
    const f = await fullFile(tx, a, id, true);
    allow(f, a.userId, "edit");
    const doc = unpack(f.state);
    try {
      let change: Change;
      if (input.op === "grid") {
        if (f.kind === "document") throw new Problem(400, "请在表格中进行此操作");
        if (f.version !== input.version) {
          // An edit on a different cell can arrive while the user is typing.
          const op = input.change;
          if (
            op.type !== "write" ||
            op.create ||
            op.chart ||
            op.edits.length !== 1 ||
            input.expected === undefined ||
            !input.block ||
            input.version > f.version
          )
            gridConflict();
          const edit = op.edits[0];
          if (edit?.values.length !== 1 || edit.values[0]?.length !== 1) gridConflict();
          const book = gridBook(doc);
          const cell = gridTarget(book, input.block);
          if (
            !cell ||
            cell.sheet.name !== op.sheet ||
            cell.cell !== edit.cell ||
            (findSheet(book, op.sheet).cells[edit.cell]?.input ?? "") !== input.expected
          )
            gridConflict();
        }
        change = applyGrid(doc, f.kind, f.version, input.change).change;
        return { id, block: change.block, version: await save(tx, a, f, doc, change), users: audience(f) };
      }
      if (f.kind !== "document" && input.op !== "rename") throw new Problem(400, "请使用表格操作");
      const lines = f.kind === "document" ? linesOf(doc, f.order) : [];
      if (input.op === "compose") {
        const batch = await compose(tx, a.orgId, f, doc, lines, input);
        const version = batch ? await save(tx, a, f, doc, batch) : f.version;
        return { id, block: batch?.block ?? f.order[0], version, users: audience(f) };
      }
      if (input.op === "rename") {
        if (f.title !== input.expected) conflict();
        change = { block: "$title", before: f.title, after: input.title };
        f.title = input.title;
      } else if (input.op === "insert") {
        if (f.order.length >= 500) throw new Problem(413, "一篇文档最多包含 500 段");
        const index = input.after ? f.order.indexOf(input.after) : f.order.length - 1;
        if (index < 0) conflict();
        const block = addLine(doc, input.text);
        f.order.splice(index + 1, 0, block);
        change = { block, before: null, after: markdownLine(input.text, block).text };
      } else {
        const i = f.order.indexOf(input.id);
        const line = lines[i];
        if (!line) conflict();
        if (input.op === "format") {
          if (input.version !== f.version) conflict();
          if (input.level > (i === 0 ? 0 : (lines[i - 1]?.level ?? 0) + 1))
            throw new Problem(400, "请先设置上一级段落");
          formatBlock(doc, line.id, input.level, input.list);
          const kind = (list?: string, level = 0) =>
            `${list === "bullet" ? "项目符号" : list === "ordered" ? "编号" : "正文"} · 缩进 ${level}`;
          change = {
            block: `$format:${line.id}`,
            before: kind(line.list, line.level),
            after: kind(input.list, input.level),
          };
        } else if (input.op === "move" || input.op === "drag") {
          if (input.version !== f.version) conflict();
          let end = i + 1;
          while (end < lines.length && (lines[end]?.level ?? 0) > (line.level ?? 0)) end++;
          let j = input.op === "drag" ? f.order.indexOf(input.to) : input.delta === 1 ? end : i - 1;
          if (j < 0 || j >= lines.length || (j >= i && j < end)) throw new Problem(400, "无法移动到该位置");
          if (j < i) while (j > 0 && (lines[j]?.level ?? 0) > (line.level ?? 0)) j--;
          else {
            j++;
            while (j < lines.length && (lines[j]?.level ?? 0) > (line.level ?? 0)) j++;
            j -= end - i;
          }
          const group = f.order.splice(i, end - i);
          f.order.splice(j, 0, ...group);
          change = { block: `$move:${line.id}`, before: `第 ${i + 1} 段`, after: `第 ${j + 1} 段` };
        } else {
          if (input.expected !== line.text) conflict();
          if (input.op === "delete") {
            if (f.order.length <= 1) throw new Problem(400, "请保留至少一个段落");
            removeLine(doc, line.id);
            f.order.splice(i, 1);
          } else editLine(doc, line.id, input.text);
          change = { block: line.id, before: line.text, after: input.op === "delete" ? null : input.text };
        }
      }
      const version = change.before === change.after ? f.version : await save(tx, a, f, doc, change);
      return { id, block: change.block, version, users: audience(f) };
    } finally {
      doc.destroy();
    }
  });
}
export async function viewFile(db: Database, a: Actor, id: string) {
  return db.transaction(async (tx) => {
    const f = await fullFile(tx, a, id);
    const doc = unpack(f.state);
    try {
      const notes = await tx
        .select()
        .from(t.scComments)
        .where(and(eq(t.scComments.orgId, a.orgId), eq(t.scComments.fileId, id)))
        .orderBy(t.scComments.createdAt, t.scComments.id);
      const changes = await tx
        .select()
        .from(t.scChanges)
        .where(and(eq(t.scChanges.orgId, a.orgId), eq(t.scChanges.fileId, id)))
        .orderBy(desc(t.scChanges.version))
        .limit(50);
      const ids = unique([...notes, ...changes].flatMap((row) => (row.agentId ? [row.agentId] : [])));
      const kinds = new Map(
        ids.length
          ? (
              await tx
                .select({ id: t.scAssistants.agentId, kind: t.scAssistants.kind })
                .from(t.scAssistants)
                .where(and(eq(t.scAssistants.orgId, a.orgId), inArray(t.scAssistants.agentId, ids)))
            ).map((x) => [x.id, x.kind])
          : [],
      );
      const book = f.kind !== "document" ? gridBook(doc) : undefined;
      const [published] = book
        ? []
        : await tx
            .select({ file: t.scPublicDocuments.fileId })
            .from(t.scPublicDocuments)
            .where(
              and(
                eq(t.scPublicDocuments.orgId, a.orgId),
                eq(t.scPublicDocuments.fileId, id),
                eq(t.scPublicDocuments.userId, f.owner),
              ),
            );
      const access = f.owner === a.userId ? f.viewers.map((userId) => ({ userId, role: role(f, userId) })) : undefined;
      return {
        ...summary(f, a.userId),
        publicRead: published ? true : undefined,
        book,
        lines: book ? [] : linesOf(doc, f.order),
        access,
        comments: notes.map(({ orgId, anchor, ...note }) => ({
          ...note,
          kind: note.agentId ? kinds.get(note.agentId) : undefined,
          ...(book ? { position: gridPosition(book, anchor), quote: anchor?.text } : notePosition(doc, anchor)),
        })),
        changes: changes.map(({ orgId, ...row }) => ({
          ...row,
          kind: row.agentId ? kinds.get(row.agentId) : undefined,
        })),
      };
    } finally {
      doc.destroy();
    }
  });
}
