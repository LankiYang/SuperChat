import { type Database, inArray, schema as t } from "@agenteschat/db";
import { previewPatch, runAgent } from "./agent";
import { type Actor, none, Problem, type Publish, type RequestRow, requireValue, type Tool } from "./core";
import { acknowledge, revert, step } from "./execute";
import { type Intent, localIntent, type Propose, sanitize } from "./planner";
import { prepare, preview } from "./preview";
import type { Online } from "./rooms";
import { ask, authorized, type Decision, fail, find, own, update, working } from "./tickets";

type Fault = (point: "beforeComment" | "beforeNotify" | "afterNotify", r: RequestRow) => void;
type Options = {
  online: Online;
  propose?: Propose;
  useModel?: boolean;
  selectOfficial?: (actor: Actor, tool: Tool) => Promise<Propose | undefined>;
  publish?: Publish;
  fault?: Fault;
  onError?: (e: unknown) => void;
};
function reusing(plan: t.ScPlan): Intent | undefined {
  const { needle, replacement, label, recipient, note } = plan;
  return needle && replacement ? { needle, replacement, label, recipient, note } : undefined;
}
export function workflow(db: Database, options: Options) {
  const { online, publish = none, propose, fault } = options;
  const pending = new Map<string, AbortController>();
  const tasks = new Set<Promise<unknown>>();
  const dispatch = (row: RequestRow) => publish({ scope: "room", orgId: row.orgId, room: row.channelId });
  async function plan(r: RequestRow) {
    let current = r;
    try {
      const start = await db.transaction(async (tx) => {
        const row = await find(tx, current.orgId, current.id, true);
        if (row.status !== "planning" || row.revision !== current.revision) return { row };
        if (row.plan.patch || row.plan.grid) return { row: await previewPatch(tx, row, row.plan, online) };
        return { row, ...(await authorized(tx, row, online, "read")) };
      });
      if (!("a" in start)) return start.row;
      const active =
        start.item.kind === "official" && options.selectOfficial
          ? await options.selectOfficial(start.a, start.item)
          : start.item.kind !== "official" || options.useModel
            ? propose
            : undefined;
      if (active?.turn && !reusing(current.plan)) {
        if (pending.has(current.id)) return current;
        const controller = new AbortController();
        pending.set(current.id, controller);
        const timer = setTimeout(() => controller.abort(), start.item.kind === "official" ? 180000 : 300000);
        try {
          return await runAgent({
            db,
            r: current,
            a: start.a,
            item: start.item,
            turn: active.turn,
            online,
            signal: controller.signal,
            onChange: (row) => {
              current = row;
              dispatch(row);
            },
          });
        } finally {
          clearTimeout(timer);
          pending.delete(current.id);
        }
      }
      const ctx = await prepare(db, current, online);
      current = ctx.r;
      if (!("prompt" in ctx)) return current;
      const { a, item, prompt } = ctx;
      let proposal = reusing(current.plan);
      let usage = current.plan.usage;
      let forceAsk = false;
      // A choice can resume an earlier suggestion after the admin switched models.
      // Recheck it against the literal instruction even if the new mode is local.
      let verify = !!proposal;
      if (!proposal) {
        const local = item.kind === "official" && !options.useModel;
        const provider = active;
        if (local && !provider) {
          proposal = localIntent(
            current.source,
            ctx.snapshot.map((l) => l.text),
          );
        } else {
          if (!provider) throw new Problem(503, "助手未连接", "offline");
          verify = true;
          const controller = new AbortController();
          pending.set(current.id, controller);
          const timer = setTimeout(() => controller.abort(), 90000);
          try {
            const raw = await provider(a, item, prompt, controller.signal, (stats) => {
              usage = stats;
            });
            if (controller.signal.aborted) throw new Problem(503, "助手响应超时，已停止处理");
            proposal = sanitize(raw, current.source);
          } finally {
            clearTimeout(timer);
            pending.delete(current.id);
          }
        }
      }
      if (verify) {
        // If a model proposes something beyond the literal instruction, require a human review.
        try {
          const direct = localIntent(
            current.source,
            ctx.snapshot.map((l) => l.text),
          );
          forceAsk =
            direct.needle !== proposal.needle ||
            direct.replacement !== proposal.replacement ||
            direct.label !== proposal.label ||
            direct.note !== proposal.note;
        } catch {
          forceAsk = true;
        }
      }
      return await preview(db, ctx, proposal, online, forceAsk, usage);
    } catch (e) {
      if (!(e instanceof Problem)) options.onError?.(e);
      return fail(db, current, e);
    }
  }
  async function advance(initial: RequestRow) {
    let current = initial;
    if (current.status === "planning") {
      current = await plan(current);
      dispatch(current);
    }
    for (let count = 0; working.includes(current.status) && count < 5; count++) {
      try {
        if (current.status === "writing") fault?.("beforeComment", current);
        if (current.status === "notifying") fault?.("beforeNotify", current);
        const result = await step(db, current, online);
        current = result.r;
        if (current.fileId && result.users)
          publish({
            orgId: current.orgId,
            scope: "file",
            file: current.fileId,
            users: result.users,
            cursor: result.cursor,
          });
        if (result.notified && result.recipient) {
          publish({ orgId: current.orgId, scope: "notify", users: [result.recipient] });
          fault?.("afterNotify", current);
          current = await acknowledge(db, current);
        }
      } catch (e) {
        if (!(e instanceof Problem)) options.onError?.(e);
        current = await fail(db, current, e);
      }
      dispatch(current);
    }
    return current;
  }
  async function act(a: Actor, id: string, action: Decision) {
    if (action.op === "revert") {
      const { r, users } = await revert(db, a, id, action.revision);
      dispatch(r);
      publish({ scope: "file", orgId: r.orgId, file: requireValue(r.fileId), users });
      return { r, duplicate: false };
    }
    const change = await db.transaction(async (tx) => {
      const r = await own(tx, a, id);
      if (
        r.revision !== action.revision &&
        !(action.op === "stop" && r.status === "planning" && r.revision > action.revision)
      ) {
        if (action.op === "approve" && (working.includes(r.status) || r.status === "done"))
          return { r, duplicate: true };
        throw new Problem(409, "请求已变化，请核对最新内容");
      }
      const status = ask(r, action);
      let fileId = r.fileId,
        plan = r.plan;
      let mode = r.mode;
      if (action.op === "choose") {
        plan = { ...plan, choices: undefined };
        if (r.status === "which") {
          fileId = requireValue(action.choice, "请选择文档", 409);
          plan = {};
        }
        if (r.status === "person") plan.personId = action.choice;
        if (r.status === "block") plan.headline = action.choice;
      } else if (action.op === "recheck") {
        plan = {};
        mode = "ask";
      }
      const next = await update(tx, r, status, { plan, fileId, mode });
      return { r: next, duplicate: false };
    });
    if (action.op === "stop") pending.get(id)?.abort();
    dispatch(change.r);
    return change;
  }
  async function decide(a: Actor, id: string, action: Decision) {
    const { r, duplicate } = await act(a, id, action);
    return duplicate ? r : advance(r);
  }
  async function start(a: Actor, id: string) {
    const r = await db.transaction((tx) => own(tx, a, id));
    return r.status === "planning" ? advance(r) : r;
  }
  function background(work: Promise<unknown>) {
    tasks.add(work);
    void work.catch((err) => options.onError?.(err)).finally(() => tasks.delete(work));
  }
  async function recover() {
    const open = await db
      .select()
      .from(t.scRequests)
      .where(inArray(t.scRequests.status, ["planning", ...working]));
    for (const row of open) {
      // Never dispatch an interrupted model call again, even if the device reconnects later.
      if (row.status === "planning" || row.status === "running") {
        await db.transaction(async (tx) => {
          const locked = await find(tx, row.orgId, row.id, true);
          if (row.revision === locked.revision)
            dispatch(await update(tx, locked, "stopped", { problem: "服务重启中断本次操作，未写入。请重新发送。" }));
        });
      } else await advance(row);
    }
  }
  async function close() {
    for (const controller of pending.values()) controller.abort();
    await Promise.allSettled([...tasks]);
  }
  return { start, advance, act, decide, recover, close, background };
}
