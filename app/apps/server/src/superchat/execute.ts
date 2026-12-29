import { and, type Database, eq, schema as t } from "@agenteschat/db";
import { alert, commentFor } from "./comments";
import { type Actor, type AgentCursor, actorFor, Problem, type RequestRow, requireValue, uuid } from "./core";
import { allow, audience, fullFile, save } from "./documents";
import { applyPatch, invert, writePatch } from "./patch";
import { verifyPerson } from "./preview";
import type { Online } from "./rooms";
import { describeGrid, gridConflict } from "./sheet-edits";
import { locate, replace, unpack } from "./text";
import { authorized, find, own, update, working } from "./tickets";
import { gridAnchor, gridBook, gridPosition } from "./workbook";

type Event = { r: RequestRow; cursor?: AgentCursor; users?: string[]; recipient?: string; notified?: boolean };
export async function step(db: Database, previous: RequestRow, online: Online): Promise<Event> {
  return db.transaction(async (tx) => {
    const r = await find(tx, previous.orgId, previous.id, true);
    if (!working.includes(r.status) || r.revision !== previous.revision) return { r };
    const { a, settings, item } = await authorized(tx, r, online);
    const { orgId, userId, agentId, id: requestId } = r;
    const plan = r.plan;
    const fileId = requireValue(r.fileId);
    const file = await fullFile(tx, a, fileId, true);
    allow(file, a.userId, "edit");
    if (file.title !== plan.title) throw new Problem(409, "文档已改名，请重新核对", "conflict");
    await verifyPerson(tx, a, file, plan);
    const users = audience(file);
    const grid = plan.grid;
    if (!!grid !== (file.kind !== "document")) throw new Problem(409, "文件类型已改变", "conflict");
    const commitGrid = grid && r.status === "running";
    if (commitGrid && file.version !== grid.base) gridConflict();
    const doc = unpack(commitGrid ? requireValue(plan.gridState?.next) : file.state);
    try {
      if (r.status === "running") {
        if (settings.identity !== r.identity || (r.mode === "auto" && settings.mode === "ask")) {
          return {
            r: await update(tx, r, "pending", {
              mode: "ask",
              identity: settings.identity,
              problem: "助手设置已更改，请重新核对并批准",
            }),
          };
        }
        const single = () => {
          const before = requireValue(plan.line);
          const result = replace(doc, before, requireValue(plan.before), requireValue(plan.replacement));
          return { ...result, change: { block: result.anchor.block, before, after: result.after } };
        };
        const cells = () => {
          const diff = requireValue(grid);
          const anchor = gridAnchor(gridBook(doc), diff.sheet, diff.cell);
          if (anchor.block !== plan.block) gridConflict();
          return { anchor, offset: 0, change: { ...describeGrid(diff), block: anchor.block } };
        };
        const result = grid ? cells() : plan.patch ? applyPatch(doc, file, plan.patch, plan) : single();
        const version = await save(tx, a, file, doc, {
          ...result.change,
          agentId,
          requestId,
        });
        const next = await update(tx, r, plan.note ? "writing" : "done", {
          plan: { ...plan, gridState: grid ? { prior: file.state } : undefined, after: result.anchor, edited: true },
        });
        return {
          r: next,
          users,
          cursor: {
            kind: item.kind,
            block: result.anchor.block,
            version,
            offset: result.offset,
            length: result.anchor.text.length,
          },
        };
      }
      if (
        !plan.edited ||
        !plan.after ||
        (grid ? gridPosition(gridBook(doc), plan.after)?.text !== plan.after.text : !locate(doc, plan.after))
      )
        throw new Problem(409, "修改位置已变化，已停止补发，请查看原文", "conflict");
      const previousNote = await commentFor(tx, orgId, fileId, requestId);
      if (r.status === "writing") {
        if (!previousNote) {
          const body = (plan.name ? `@${plan.name} ` : "") + requireValue(plan.note);
          await tx.insert(t.scComments).values({
            id: uuid(),
            orgId,
            fileId,
            requestId,
            userId,
            agentId,
            identity: r.identity,
            body,
            recipientId: plan.personId,
            anchor: plan.after,
          });
        }
        const next = await update(tx, r, plan.personId ? "notifying" : "done", { plan: { ...plan, commented: true } });
        return { r: next, users };
      }
      const note = requireValue(previousNote, "未找到已保存的评论");
      const recipient = requireValue(plan.personId);
      if (!note.recipientId || note.recipientId !== recipient || note.fileId !== fileId)
        throw new Problem(409, "评论接收人已变化", "conflict");
      await alert(tx, note);
      // An alert may already be durable even when the worker hasn't received its acknowledgement.
      return { r, users, notified: true, recipient };
    } finally {
      doc.destroy();
    }
  });
}
export async function acknowledge(db: Database, r: RequestRow) {
  return db.transaction(async (tx) => {
    const latest = await find(tx, r.orgId, r.id, true);
    if (latest.revision !== r.revision || latest.status !== "notifying") return latest;
    const note = await commentFor(tx, r.orgId, requireValue(r.fileId), r.id);
    const [sent] = await tx
      .select({ id: t.notifications.id })
      .from(t.notifications)
      .where(
        and(
          eq(t.notifications.orgId, r.orgId),
          eq(t.notifications.userId, requireValue(r.plan.personId)),
          eq(t.notifications.id, requireValue(note).id),
        ),
      );
    if (!sent) throw new Problem(503, "通知状态尚未确认");
    return update(tx, r, "done", { plan: { ...r.plan, notified: true } });
  });
}

// A deliberate human edit, never a new inference or a retraction of notifications.
export async function revert(db: Database, a: Actor, id: string, revision: number) {
  return db.transaction(async (tx) => {
    const r = await own(tx, a, id);
    const actor = await actorFor(tx, a.userId, a.orgId, true);
    if (actor.mustChange) throw new Problem(403, "请先修改初始密码");
    const patch = r.plan.patch ?? r.plan.grid;
    if (!patch || r.revision !== revision || r.status !== "done" || !r.plan.edited || r.plan.revertedVersion)
      throw new Problem(409, "当前操作已变化，无法重复撤销");
    const f = await fullFile(tx, a, requireValue(r.fileId), true);
    allow(f, a.userId, "edit");
    if (f.version !== patch.base + 1) throw new Problem(409, "已有后续编辑，为保留同事的改动，不能直接撤销");
    const doc = unpack(r.plan.grid ? requireValue(r.plan.gridState?.prior) : f.state);
    try {
      const change = r.plan.grid
        ? { block: "$grid", before: r.plan.grid.summary, after: `恢复至 v${r.plan.grid.base} 的表格内容` }
        : writePatch(doc, f, invert(requireValue(r.plan.patch), f.version));
      const version = await save(tx, a, f, doc, change);
      const next = await update(tx, r, "done", { plan: { ...r.plan, gridState: undefined, revertedVersion: version } });
      return { r: next, users: audience(f) };
    } finally {
      doc.destroy();
    }
  });
}
