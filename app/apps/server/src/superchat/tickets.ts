import { and, type Database, type Executor, eq, schema as t } from "@agenteschat/db";
import { z } from "zod";
import { toolFor } from "./accounts";
import { type Actor, actorFor, audit, memberOf, Problem, type RequestRow, requireValue } from "./core";
import { filesFor } from "./documents";
import { offlineMessage } from "./messages";
import type { Online } from "./rooms";

export const taskInput = z.object({
  op: z.enum(["approve", "decline", "choose", "stop", "retry", "recheck", "revert"]),
  revision: z.number().int().positive(),
  choice: z.string().max(180).optional(),
});
export type Decision = z.infer<typeof taskInput>;
export type Status = t.ScStatus;
export const working: Status[] = ["running", "writing", "notifying"];
export const waiting: Status[] = ["which", "person", "block", "pending"];
export const retriable: Status[] = ["failedComment", "failedNotify"];
export function key(orgId: string, id: string) {
  return and(eq(t.scRequests.orgId, orgId), eq(t.scRequests.id, id));
}
export async function find(tx: Executor, orgId: string, id: string, lock = false) {
  const q = tx.select().from(t.scRequests).where(key(orgId, id));
  const [r] = await (lock ? q.for("update") : q);
  return requireValue(r, "找不到此请求");
}
export async function own(tx: Executor, a: Actor, id: string) {
  const r = await find(tx, a.orgId, id, true);
  if (r.userId !== a.userId) throw new Problem(403, "只有发起人可以处理这次请求");
  await memberOf(tx, a, r.channelId, true);
  return r;
}
export async function update(
  tx: Executor,
  r: RequestRow,
  status: Status,
  patch: Partial<Pick<RequestRow, "fileId" | "plan" | "mode" | "identity" | "problem">> = {},
) {
  const [next] = await tx
    .update(t.scRequests)
    .set({ problem: "", ...patch, status, updatedAt: new Date(), revision: r.revision + 1 })
    .where(and(key(r.orgId, r.id), eq(t.scRequests.revision, r.revision)))
    .returning();
  if (!next) throw new Problem(409, "请求已在其他设备处理，请刷新");
  await audit(tx, r, `request.${status}`, "request", r.id, {
    revision: next.revision,
    agentId: r.agentId,
    previous: r.status,
  });
  return next;
}
export async function authorized(tx: Executor, r: RequestRow, online: Online, access: "read" | "edit" = "edit") {
  const a = await actorFor(tx, r.userId, r.orgId, true);
  if (a.mustChange) throw new Problem(403, "需要先修改初始密码", "denied");
  await memberOf(tx, a, r.channelId, true);
  const { item, settings } = await toolFor(tx, a, r.agentId, true);
  if (r.fileId && settings.documentIds && !settings.documentIds.includes(r.fileId))
    throw new Problem(403, "这份文档不在助手的授权范围内，请检查助手设置", "denied");
  if (access === "edit" && settings.readOnly) throw new Problem(403, "助手当前只读，不能代为修改文档", "denied");
  if (access === "edit" && !r.plan.edited && r.plan.sources?.some((id) => id !== r.fileId)) {
    const visible = new Set((await filesFor(tx, a)).map((f) => f.id));
    if (r.plan.sources.some((id) => !visible.has(id) || (settings.documentIds && !settings.documentIds.includes(id))))
      throw new Problem(403, "参考文件的授权已变化，请重新发起", "denied");
  }
  if (!online(item)) throw new Problem(503, offlineMessage, "offline");
  return { a, item, settings };
}
export function problem(e: unknown, r: RequestRow): { status: Status; problem: string } {
  if (e instanceof Problem) {
    if (e.code === "conflict") return { status: r.plan.edited ? "stopped" : "conflict", problem: e.message };
    if (e.code === "offline" && !r.plan.edited) return { status: "offline", problem: offlineMessage };
    if (e.code === "nothing") return { status: "nothing", problem: e.message };
    if (e.status === 401 || e.status === 404) return { status: "blocked", problem: "当前账号或会话不可用，已停止处理" };
    if (e.status === 403) return { status: "blocked", problem: e.message };
  }
  if (r.status === "notifying")
    return { status: "failedNotify", problem: "正文和评论已保存，通知送达情况待核实。可检查后补发。" };
  if (r.status === "writing") return { status: "failedComment", problem: "正文已保存，评论尚未确认。可检查后补发。" };
  return {
    status: "stopped",
    problem: e instanceof Problem ? e.message : "处理异常，已停止本次请求。请核对记录后重新发送。",
  };
}
export async function fail(db: Database, r: RequestRow, e: unknown) {
  return db.transaction(async (tx) => {
    const latest = await find(tx, r.orgId, r.id, true);
    if (latest.revision !== r.revision) return latest;
    const { status, problem: msg } = problem(e, latest);
    return update(tx, latest, status, { problem: msg });
  });
}
export function ask(r: RequestRow, action: Decision): Status {
  if (action.op === "approve" && r.status === "pending") return "running";
  if (action.op === "decline" && waiting.includes(r.status)) return "declined";
  if (
    action.op === "stop" &&
    (waiting.includes(r.status) ||
      working.includes(r.status) ||
      r.status === "planning" ||
      retriable.includes(r.status))
  )
    return "stopped";
  if (action.op === "retry" && retriable.includes(r.status))
    return r.status === "failedNotify" ? "notifying" : "writing";
  if (action.op === "recheck" && !r.plan.edited && ["conflict", "blocked", "nothing"].includes(r.status))
    return "planning";
  if (
    action.op === "choose" &&
    ["which", "person", "block"].includes(r.status) &&
    action.choice &&
    r.plan.choices?.some((v) => v.id === action.choice)
  )
    return "planning";
  throw new Problem(409, "当前状态不能执行此操作，请刷新");
}
